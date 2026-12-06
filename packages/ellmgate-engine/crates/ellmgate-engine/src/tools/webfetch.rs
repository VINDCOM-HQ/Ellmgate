use std::time::Duration;

use ellmgate_gateway_api::web::{FetchFormat, WebFetchRequest, WebFetchResponse};
use serde_json::{Value, json};

use super::web_gateway::{WebService, block_on, call};
use super::web_policy::{
    PolicyOutcome, assess_url_with, extract_hostname, is_private_url, policy_denial_with,
};
use super::{ToolContext, ToolResult};
use crate::gateway::Endpoint;
use crate::web_category_packs::{ResolvedPacks, resolve};

pub const DESCRIPTION: &str = include_str!("../../assets/tools/webfetch.txt");

pub const PARAMETERS: &str = r##"{"type":"object","properties":{"url":{"type":"string","description":"The URL to fetch content from"},"format":{"type":"string","enum":["text","markdown","html"],"default":"markdown","description":"The format to return the content in (text, markdown, or html). Defaults to markdown."},"timeout":{"type":"number","description":"Optional timeout in seconds (max 120)"}},"required":["url"],"additionalProperties":false}"##;

const DEFAULT_TIMEOUT_SECONDS: u64 = 30;
const MAX_TIMEOUT_SECONDS: u64 = 120;
const GATEWAY_MARGIN: Duration = Duration::from_secs(20);
const TRUNCATED_NOTICE: &str =
    "[The page was truncated by the gateway; only the first part is shown.]";

pub fn parameters() -> Value {
    serde_json::from_str(PARAMETERS).unwrap_or_else(|_| json!({ "type": "object" }))
}

fn timeout_seconds(args: &Value) -> anyhow::Result<Option<u64>> {
    match args.get("timeout").filter(|value| !value.is_null()) {
        None => Ok(None),
        Some(value) => value
            .as_f64()
            .filter(|seconds| seconds.is_finite())
            .map(|seconds| Some((seconds.ceil().max(1.0) as u64).min(MAX_TIMEOUT_SECONDS)))
            .ok_or_else(|| anyhow::anyhow!("timeout must be a number of seconds")),
    }
}

pub(crate) fn precheck(url: &str, policy: Option<&Value>) -> anyhow::Result<()> {
    precheck_with(url, policy, &|| resolve(policy))
}

pub(crate) fn precheck_with(
    url: &str,
    policy: Option<&Value>,
    packs: &dyn Fn() -> ResolvedPacks,
) -> anyhow::Result<()> {
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return Err(anyhow::anyhow!("URL must start with http:// or https://"));
    }
    if is_private_url(url) {
        return Err(anyhow::anyhow!(
            "Fetching private, local, or internal network addresses is not allowed"
        ));
    }
    if let PolicyOutcome::Deny(denial) = assess_url_with(url, policy, &packs()) {
        let host = extract_hostname(url).unwrap_or_else(|| url.to_string());
        return Err(crate::tool_refusal::policy_denied(policy_denial_with(
            &host,
            Some(&denial),
        )));
    }
    Ok(())
}

fn fetch_format(args: &Value) -> anyhow::Result<Option<FetchFormat>> {
    args.get("format")
        .filter(|value| !value.is_null())
        .map(|value| {
            serde_json::from_value::<FetchFormat>(value.clone())
                .map_err(|_| anyhow::anyhow!("format must be text, markdown, or html"))
        })
        .transpose()
}

pub(crate) fn fetch_body(args: &Value) -> anyhow::Result<WebFetchRequest> {
    let url = args
        .get("url")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|url| !url.is_empty())
        .ok_or_else(|| anyhow::anyhow!("url is required"))?;
    Ok(WebFetchRequest {
        url: url.to_string(),
        format: fetch_format(args)?,
        timeout_seconds: timeout_seconds(args)?,
        max_chars: None,
    })
}

pub(crate) fn fetch_result(response: WebFetchResponse) -> ToolResult {
    let output = if response.truncated {
        format!("{}\n\n{TRUNCATED_NOTICE}", response.content)
    } else {
        response.content
    };
    ToolResult {
        title: format!("{} ({})", response.url, response.content_type),
        output,
        metadata: None,
    }
}

pub(crate) fn execute_with(
    args: &Value,
    policy: Option<&Value>,
    resolve: &dyn Fn() -> Option<Endpoint>,
) -> anyhow::Result<ToolResult> {
    let body = fetch_body(args)?;
    precheck(&body.url, policy)?;
    let seconds = body.timeout_seconds.unwrap_or(DEFAULT_TIMEOUT_SECONDS);
    let timeout = Duration::from_secs(seconds) + GATEWAY_MARGIN;
    let response: WebFetchResponse = block_on(call(resolve, WebService::Fetch, &body, timeout))?;
    Ok(fetch_result(response))
}

pub fn execute(args: &Value, ctx: &ToolContext) -> anyhow::Result<ToolResult> {
    let policy = super::web_policy::web_policy_value(&ctx.directory);
    execute_with(args, policy.as_ref(), &crate::gateway::endpoint)
}
