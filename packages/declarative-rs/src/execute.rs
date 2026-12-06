use crate::host_guard::check_host;
use crate::input::validate_args;
use crate::manifest::{Auth, HttpRequest, Tool, ToolKind};
use crate::request::{RenderedRequest, build_request, make_context};
use crate::response::{RawResponse, UpstreamResponse, map_response};
use crate::retry::{
    RetryOutcome, WaitInput, new_idempotency_key, now_ms, random_jitter_permille, retry_wait_ms,
    with_idempotency_key,
};
use crate::template::{RenderMode, render_string};
use async_trait::async_trait;
use serde_json::{Map, Value};
use std::collections::BTreeMap;
use std::time::Duration;

pub const DEFAULT_TIMEOUT_MS: u64 = 30_000;
pub const HARD_TIMEOUT_MS: u64 = 120_000;
pub const MAX_REQUEST_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_RESPONSE_BYTES: usize = 8 * 1024 * 1024;
pub const MAX_URL_BYTES: usize = 16 * 1024;
pub const MAX_HEADER_BYTES: usize = 16 * 1024;

const SINGLE_STEP_ID: &str = "__single__";

#[async_trait]
pub trait HttpExecutor: Send + Sync {
    async fn send(
        &self,
        request: &RenderedRequest,
        allowed_hosts: &[String],
        timeout: Duration,
    ) -> Result<RawResponse, String>;
}

pub struct Invocation<'a> {
    pub config: &'a BTreeMap<String, Value>,
    pub secrets: &'a Map<String, Value>,
    pub allowed_hosts: &'a [String],
    pub auth: Option<&'a Auth>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExecuteResult {
    pub ok: bool,
    pub output: String,
}

impl ExecuteResult {
    fn failed(output: String) -> Self {
        Self { ok: false, output }
    }
}

pub fn check_limits(request: &RenderedRequest) -> Result<(), String> {
    let oversized = request.url.len() > MAX_URL_BYTES
        || request
            .body
            .as_ref()
            .is_some_and(|body| body.len() > MAX_REQUEST_BYTES)
        || request
            .headers
            .iter()
            .any(|(name, value)| name.len() + value.len() > MAX_HEADER_BYTES);
    if oversized {
        Err(String::from(
            "request exceeds the declarative plugin size limit",
        ))
    } else {
        Ok(())
    }
}

fn with_steps(context: &Value, steps: &Map<String, Value>) -> Value {
    let mut next = context.as_object().cloned().unwrap_or_default();
    next.insert("steps".into(), Value::Object(steps.clone()));
    Value::Object(next)
}

pub async fn execute_tool(
    tool: &Tool,
    args: &Map<String, Value>,
    invocation: &Invocation<'_>,
    executor: &dyn HttpExecutor,
) -> ExecuteResult {
    let validated = validate_args(&tool.input, args);
    if !validated.ok {
        return ExecuteResult::failed(format!(
            "Invalid arguments: {}",
            validated.errors.join("; ")
        ));
    }
    let context = make_context(validated.values, invocation.config, invocation.secrets);
    let steps: Vec<(&str, &HttpRequest)> = match &tool.kind {
        ToolKind::Transform(transform) => {
            return ExecuteResult {
                ok: true,
                output: render_string(&transform.output, &context, RenderMode::Text)
                    .unwrap_or_default(),
            };
        }
        ToolKind::Request(request) => vec![(SINGLE_STEP_ID, request.as_ref())],
        ToolKind::Steps(steps) => steps
            .iter()
            .map(|step| (step.id.as_str(), &step.request))
            .collect(),
    };
    let auth = tool.auth.as_ref().or(invocation.auth);
    let mut step_results = Map::new();
    for (index, (step_id, request)) in steps.iter().enumerate() {
        let step_context = with_steps(&context, &step_results);
        let preview_url =
            render_string(&request.url, &step_context, RenderMode::Url).unwrap_or_default();
        if let Err(reason) = check_host(&preview_url, invocation.allowed_hosts) {
            return ExecuteResult::failed(format!("Request blocked: {reason}"));
        }
        let response = match run_with_retry(
            request,
            &step_context,
            auth,
            invocation.allowed_hosts,
            executor,
        )
        .await
        {
            Ok(response) => response,
            Err(error) => return ExecuteResult::failed(format!("Request failed: {error}")),
        };
        step_results.insert(step_id.to_string(), response.to_value());
        let answered = with_steps(&context, &step_results);
        let ok = response.is_success();
        if !ok || index + 1 == steps.len() {
            return ExecuteResult {
                ok,
                output: map_response(tool.response.as_ref(), &response, &answered),
            };
        }
    }
    ExecuteResult {
        ok: true,
        output: String::new(),
    }
}

async fn send_once(
    executor: &dyn HttpExecutor,
    request: &RenderedRequest,
    allowed_hosts: &[String],
    timeout: Duration,
) -> Result<UpstreamResponse, String> {
    tokio::time::timeout(timeout, executor.send(request, allowed_hosts, timeout))
        .await
        .map_err(|_| String::from("the declarative call timed out"))?
        .map(UpstreamResponse::from_raw)
}

pub async fn run_with_retry(
    request: &HttpRequest,
    context: &Value,
    inherited_auth: Option<&Auth>,
    allowed_hosts: &[String],
    executor: &dyn HttpExecutor,
) -> Result<UpstreamResponse, String> {
    let built = build_request(request, context, inherited_auth).map_err(|error| error.0)?;
    check_limits(&built)?;
    let policy = request.retry.as_ref();
    let rendered = RenderedRequest {
        headers: with_idempotency_key(&built.headers, policy, new_idempotency_key)?,
        ..built
    };
    let timeout = Duration::from_millis(
        request
            .timeout_ms
            .unwrap_or(DEFAULT_TIMEOUT_MS)
            .clamp(1, HARD_TIMEOUT_MS),
    );
    let mut attempt = 1;
    loop {
        let result = send_once(executor, &rendered, allowed_hosts, timeout).await;
        let outcome = match &result {
            Ok(response) => RetryOutcome::Response {
                status: response.status,
                headers: &response.headers,
            },
            Err(_) => RetryOutcome::TransportError,
        };
        let input = WaitInput {
            method: rendered.method,
            policy,
            attempt,
            now_ms: now_ms(),
            jitter_permille: random_jitter_permille(),
        };
        let Some(wait) = retry_wait_ms(&input, &outcome) else {
            return result;
        };
        if wait > 0 {
            tokio::time::sleep(Duration::from_millis(wait)).await;
        }
        attempt += 1;
    }
}

#[cfg(test)]
#[path = "execute_tests.rs"]
mod tests;
