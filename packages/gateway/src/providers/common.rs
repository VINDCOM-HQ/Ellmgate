use std::collections::BTreeMap;
use std::net::IpAddr;
use std::time::Duration;

use futures::stream::{BoxStream, StreamExt};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use tokio::sync::mpsc;
use tokio_stream::wrappers::ReceiverStream;
use tracing::{debug, warn};

use ellmgate_declarative::blocked_ip;

use super::upstream_sse::upstream_events;
use super::{ChatEvent, ProviderError, UpstreamFault};

pub const REQUEST_TIMEOUT: Duration = Duration::from_secs(300);
pub const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
pub const POOL_IDLE: Duration = Duration::from_secs(90);

pub const ALLOWED_HOSTS_ENV: &str = "GATEWAY_ALLOWED_PROVIDER_HOSTS";

pub const ALLOW_PRIVATE_ENV: &str = "GATEWAY_ALLOW_PRIVATE_PROVIDER_HOSTS";

pub const ALLOW_HTTP_ENV: &str = "GATEWAY_ALLOW_HTTP_PROVIDER_HOSTS";

pub fn http_client() -> Result<reqwest::Client, reqwest::Error> {
    http_client_for(crate::outbound::current())
}

pub fn http_client_for(
    network: &crate::outbound::OutboundNetwork,
) -> Result<reqwest::Client, reqwest::Error> {
    network
        .client_builder()
        .timeout(REQUEST_TIMEOUT)
        .connect_timeout(CONNECT_TIMEOUT)
        .pool_idle_timeout(POOL_IDLE)
        .redirect(reqwest::redirect::Policy::none())
        .build()
}

#[derive(Debug, Clone)]
pub struct EgressPolicy {
    vendor_suffixes: Vec<String>,
    allowed_hosts: Vec<String>,
    allow_private: bool,
    allow_http: bool,
}

impl EgressPolicy {
    pub fn for_adapter(vendor_suffixes: &[&str]) -> Self {
        Self {
            vendor_suffixes: vendor_suffixes
                .iter()
                .map(|s| s.trim().to_ascii_lowercase())
                .filter(|s| !s.is_empty())
                .collect(),
            allowed_hosts: parse_allowed_hosts(std::env::var(ALLOWED_HOSTS_ENV).ok().as_deref()),
            allow_private: matches!(
                std::env::var(ALLOW_PRIVATE_ENV).ok().as_deref(),
                Some("true" | "1" | "yes" | "on")
            ),
            allow_http: matches!(
                std::env::var(ALLOW_HTTP_ENV).ok().as_deref(),
                Some("true" | "1" | "yes" | "on")
            ),
        }
    }

    pub fn new(vendor_suffixes: &[&str], allowed_hosts: &[&str], allow_private: bool) -> Self {
        Self::with_http(vendor_suffixes, allowed_hosts, allow_private, false)
    }

    pub fn with_http(
        vendor_suffixes: &[&str],
        allowed_hosts: &[&str],
        allow_private: bool,
        allow_http: bool,
    ) -> Self {
        Self {
            vendor_suffixes: vendor_suffixes
                .iter()
                .map(|s| s.trim().to_ascii_lowercase())
                .filter(|s| !s.is_empty())
                .collect(),
            allowed_hosts: allowed_hosts
                .iter()
                .map(|s| s.trim().to_ascii_lowercase())
                .filter(|s| !s.is_empty())
                .collect(),
            allow_private,
            allow_http,
        }
    }

    fn host_allowed(&self, host: &str) -> bool {
        if self.allowed_hosts.iter().any(|h| h == host) {
            return true;
        }
        self.vendor_suffixes
            .iter()
            .any(|suffix| match suffix.strip_prefix('.') {
                Some(bare) => host == bare || host.ends_with(suffix),
                None => host == suffix,
            })
    }

    #[cfg(test)]
    pub(crate) fn host_allowed_for_test(&self, host: &str) -> bool {
        self.host_allowed(host)
    }
}

fn parse_allowed_hosts(raw: Option<&str>) -> Vec<String> {
    raw.unwrap_or_default()
        .split([',', ' ', '\t', '\n', '\r'])
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect()
}

const METADATA_HOSTS: &[&str] = &["metadata.google.internal", "metadata.goog"];

pub async fn validate_base_url(base: &str, policy: &EgressPolicy) -> Result<(), ProviderError> {
    validate_base_url_with(base, policy, crate::outbound::current()).await
}

pub async fn validate_base_url_with(
    base: &str,
    policy: &EgressPolicy,
    network: &crate::outbound::OutboundNetwork,
) -> Result<(), ProviderError> {
    let parsed = url::Url::parse(base)
        .map_err(|_| ProviderError::NotConfigured("invalid provider base_url"))?;

    let is_http = parsed.scheme() == "http";
    if parsed.scheme() != "https"
        && !(is_http && policy.allow_http && gateway_core::transport_policy::development())
    {
        return Err(ProviderError::NotConfigured(
            "provider base_url must use https",
        ));
    }

    let host = parsed
        .host_str()
        .map(|h| h.trim_end_matches('.').to_ascii_lowercase())
        .filter(|h| !h.is_empty())
        .ok_or(ProviderError::NotConfigured(
            "provider base_url missing host",
        ))?;

    if METADATA_HOSTS.iter().any(|m| host == *m) {
        return Err(ProviderError::NotConfigured(
            "provider base_url host not permitted",
        ));
    }

    if !policy.host_allowed(&host) {
        return Err(ProviderError::NotConfigured(
            "provider base_url host not permitted",
        ));
    }

    let port = parsed.port_or_known_default().unwrap_or(443);
    let bare_host = host.trim_start_matches('[').trim_end_matches(']');
    let proxied_https = !is_http && network.route_host(bare_host) == crate::outbound::Route::Proxy;
    let resolved: Vec<IpAddr> = match bare_host.parse::<IpAddr>() {
        Ok(ip) => vec![ip],
        Err(_) => match tokio::net::lookup_host((bare_host, port)).await {
            Ok(found) => found.map(|sa| sa.ip()).collect(),
            Err(_) if proxied_https => Vec::new(),
            Err(_) => {
                return Err(ProviderError::NotConfigured(
                    "provider base_url host not resolvable",
                ));
            }
        },
    };

    if resolved.is_empty() && !proxied_https {
        return Err(ProviderError::NotConfigured(
            "provider base_url host not resolvable",
        ));
    }

    for ip in &resolved {
        if is_metadata_ip(ip) {
            return Err(ProviderError::NotConfigured(
                "provider base_url host not permitted",
            ));
        }
        if !policy.allow_private && blocked_ip(*ip) {
            return Err(ProviderError::NotConfigured(
                "provider base_url host not permitted",
            ));
        }
        if is_http && !blocked_ip(*ip) {
            return Err(ProviderError::NotConfigured(
                "provider base_url host not permitted",
            ));
        }
    }

    Ok(())
}

pub(crate) fn is_metadata_hostname(host: &str) -> bool {
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    METADATA_HOSTS.iter().any(|m| host == *m)
}

pub(crate) fn is_metadata_ip(ip: &IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.octets() == [169, 254, 169, 254],
        IpAddr::V6(v6) => {
            v6.segments() == [0xfd00, 0x0ec2, 0, 0, 0, 0, 0, 0x254]
                || v6
                    .to_ipv4_mapped()
                    .is_some_and(|m| m.octets() == [169, 254, 169, 254])
        }
    }
}

fn describe_error_chain(err: &dyn std::error::Error) -> String {
    let mut parts = vec![err.to_string()];
    let mut source = err.source();
    while let Some(cause) = source {
        parts.push(cause.to_string());
        source = cause.source();
    }
    parts.join(": ")
}

fn caused_by_json(error: &(dyn std::error::Error + 'static)) -> bool {
    let mut source = Some(error);
    while let Some(cause) = source {
        if cause.is::<serde_json::Error>() {
            return true;
        }
        source = cause.source();
    }
    false
}

pub fn map_body_error(e: reqwest::Error) -> ProviderError {
    if caused_by_json(&e) {
        return ProviderError::Parse(anyhow::anyhow!(
            "provider response body could not be parsed"
        ));
    }
    if e.is_timeout() {
        return ProviderError::Timeout;
    }
    ProviderError::Interrupted
}

pub async fn json_body<T: DeserializeOwned>(
    response: reqwest::Response,
) -> Result<T, ProviderError> {
    response.json().await.map_err(map_body_error)
}

pub fn map_send_error(e: reqwest::Error) -> ProviderError {
    if e.is_connect() {
        return ProviderError::Unavailable;
    }
    if e.is_timeout() {
        return ProviderError::Timeout;
    }
    let without_url = e.without_url();
    let detail = describe_error_chain(&without_url);
    if without_url.is_builder() {
        tracing::warn!(detail, "provider request could not be built");
        return ProviderError::Upstream(UpstreamFault::RequestNotBuilt);
    }
    tracing::warn!(
        detail,
        "provider send failed after the request may have reached it"
    );
    ProviderError::Interrupted
}

#[cfg(test)]
#[path = "send_error_tests.rs"]
mod send_error_tests;

#[cfg(test)]
#[path = "egress_proxy_tests.rs"]
mod egress_proxy_tests;

#[cfg(test)]
#[path = "common_error_chain_tests.rs"]
mod error_chain_tests;

pub struct RateLimitSnapshot {
    pub remaining_tokens: Option<u64>,
    pub limit_tokens: Option<u64>,
    pub reset_tokens_ms: Option<u64>,
}

fn parse_duration_suffix(value: &str) -> Option<std::time::Duration> {
    let value = value.trim();
    if let Some(digits) = value.strip_suffix("ms") {
        return Some(std::time::Duration::from_secs_f64(
            digits.parse::<f64>().ok()? / 1000.0,
        ));
    }
    if let Some(digits) = value.strip_suffix('s') {
        return Some(std::time::Duration::from_secs_f64(digits.parse().ok()?));
    }
    None
}

pub fn parse_openai_rate_limit_snapshot(headers: &reqwest::header::HeaderMap) -> RateLimitSnapshot {
    let header = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
    RateLimitSnapshot {
        remaining_tokens: header("x-ratelimit-remaining-tokens").and_then(|v| v.parse().ok()),
        limit_tokens: header("x-ratelimit-limit-tokens").and_then(|v| v.parse().ok()),
        reset_tokens_ms: header("x-ratelimit-reset-tokens")
            .and_then(parse_duration_suffix)
            .map(|d| d.as_millis() as u64),
    }
}

pub fn log_openai_rate_limit_headers(headers: &reqwest::header::HeaderMap, provider: &str) {
    let header = |name: &str| {
        headers
            .get(name)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
    };
    let limit_requests = header("x-ratelimit-limit-requests");
    let remaining_requests = header("x-ratelimit-remaining-requests");
    let limit_tokens = header("x-ratelimit-limit-tokens");
    let remaining_tokens = header("x-ratelimit-remaining-tokens");
    if limit_requests.is_empty() && limit_tokens.is_empty() {
        return;
    }
    tracing::debug!(
        provider,
        limit_requests,
        remaining_requests,
        limit_tokens,
        remaining_tokens,
        reset_requests = header("x-ratelimit-reset-requests"),
        reset_tokens = header("x-ratelimit-reset-tokens"),
        "provider rate-limit headers"
    );
}

pub fn spawn_openai_stream(
    response: reqwest::Response,
    tag: &'static str,
) -> Result<BoxStream<'static, Result<ChatEvent, ProviderError>>, ProviderError> {
    let mut upstream = upstream_events(response)?;
    let (tx, rx) = mpsc::channel::<Result<ChatEvent, ProviderError>>(16);
    tokio::spawn(async move {
        let mut state = OpenAiStreamState::default();
        let mut terminated = false;
        while let Some(frame) = upstream.next().await {
            let frame = match frame {
                Ok(f) => f,
                Err(e) => {
                    warn!(error = %e, provider = tag, "openai-compat sse frame error");
                    let _ = tx.send(Err(e)).await;
                    return;
                }
            };
            let data = frame.data.trim();
            if data.is_empty() {
                continue;
            }
            if data == "[DONE]" {
                terminated = true;
                break;
            }
            for evt in state.handle(data, tag) {
                let failed = evt.is_err();
                if tx.send(evt).await.is_err() || failed {
                    return;
                }
            }
        }
        if !terminated && state.limits.started() {
            let _ = tx.send(Err(crate::client_tools::invalid_call())).await;
            return;
        }
        for evt in state.finalize() {
            if tx.send(evt).await.is_err() {
                return;
            }
        }
    });
    Ok(ReceiverStream::new(rx).boxed())
}

#[derive(Default)]
struct OpenAiToolAccum {
    id: String,
    name: String,
    arguments: String,
}

#[derive(Default)]
pub struct OpenAiStreamState {
    tool_calls: BTreeMap<u64, OpenAiToolAccum>,
    limits: crate::client_tools::Limits,
    finish_reason: Option<String>,
    flushed: bool,
}

impl OpenAiStreamState {
    pub fn handle(
        &mut self,
        data: &str,
        tag: &'static str,
    ) -> Vec<Result<ChatEvent, ProviderError>> {
        let chunk: OpenAiChunk = match serde_json::from_str(data) {
            Ok(c) => c,
            Err(_) => {
                debug!(provider = tag, "openai-compat chunk could not be parsed");
                return vec![Err(ProviderError::Upstream(UpstreamFault::UnreadableReply))];
            }
        };

        let mut events = Vec::new();
        if let Some(usage) = chunk.usage {
            let cache_read_tokens = usage
                .prompt_tokens_details
                .as_ref()
                .and_then(|d| d.cached_tokens);
            let reasoning_tokens = usage
                .completion_tokens_details
                .as_ref()
                .and_then(|d| d.reasoning_tokens);
            events.push(Ok(ChatEvent::Usage {
                prompt_tokens: usage.prompt_tokens,
                completion_tokens: usage.completion_tokens,
                reasoning_tokens,
                cache_read_tokens,
                cache_write_tokens: None,
            }));
        }
        if chunk.choices.len() > 1 {
            return vec![Err(crate::client_tools::invalid_call())];
        }
        let Some(choice) = chunk.choices.into_iter().next() else {
            return events;
        };
        if choice.index != 0 || self.flushed {
            return vec![Err(crate::client_tools::invalid_call())];
        }

        if let Some(delta) = choice.delta {
            if let Some(r) = delta.reasoning.or(delta.reasoning_content)
                && !r.is_empty()
            {
                events.push(Ok(ChatEvent::Reasoning { thinking: r }));
            }
            if let Some(content) = delta.content
                && !content.is_empty()
            {
                events.push(Ok(ChatEvent::Delta(content)));
            }
            for frag in delta.tool_calls.into_iter().flatten() {
                let name_len = frag
                    .function
                    .as_ref()
                    .and_then(|f| f.name.as_ref())
                    .map_or(0, String::len);
                let args_len = frag
                    .function
                    .as_ref()
                    .and_then(|f| f.arguments.as_ref())
                    .map_or(0, String::len);
                let id_len = frag.id.as_ref().map_or(0, String::len);
                let existing = self.tool_calls.get(&frag.index);
                if frag.index >= crate::client_tools::MAX_CALLS as u64
                    || frag.kind.as_deref().is_some_and(|kind| kind != "function")
                    || (existing.is_none() && !self.limits.begin())
                    || !self.limits.charge(id_len + name_len + args_len)
                    || id_len > 256
                    || existing.is_some_and(|acc| {
                        frag.id
                            .as_ref()
                            .is_some_and(|id| !acc.id.is_empty() && id != &acc.id)
                    })
                    || existing.map_or(0, |acc| acc.name.len()) + name_len > 128
                    || existing.map_or(0, |acc| acc.arguments.len()) + args_len
                        > crate::client_tools::MAX_ARGUMENTS
                {
                    return vec![Err(crate::client_tools::invalid_call())];
                }
                let index = frag.index as u32;
                if let Some(id) = frag.id.clone() {
                    events.push(Ok(ChatEvent::ToolCallDelta {
                        index,
                        id: Some(id),
                        name: None,
                        arguments_delta: None,
                    }));
                }
                if let Some(f) = &frag.function {
                    if let Some(name) = f.name.clone() {
                        events.push(Ok(ChatEvent::ToolCallDelta {
                            index,
                            id: None,
                            name: Some(name),
                            arguments_delta: None,
                        }));
                    }
                    if let Some(args) = &f.arguments
                        && !args.is_empty()
                    {
                        events.push(Ok(ChatEvent::ToolCallDelta {
                            index,
                            id: None,
                            name: None,
                            arguments_delta: Some(args.clone()),
                        }));
                    }
                }
                let acc = self.tool_calls.entry(frag.index).or_default();
                if let Some(id) = frag.id
                    && acc.id.is_empty()
                {
                    acc.id = id;
                }
                if let Some(f) = frag.function {
                    if let Some(name) = f.name {
                        acc.name.push_str(&name);
                    }
                    if let Some(args) = f.arguments {
                        acc.arguments.push_str(&args);
                    }
                }
            }
        }

        if let Some(reason) = choice.finish_reason {
            if !self.tool_calls.is_empty()
                && (reason != "tool_calls"
                    || self.tool_calls.values().any(|call| {
                        call.id.is_empty() || call.name.is_empty() || call.arguments.is_empty()
                    })
                    || self
                        .tool_calls
                        .keys()
                        .copied()
                        .ne(0..self.tool_calls.len() as u64))
            {
                return vec![Err(crate::client_tools::invalid_call())];
            }
            self.finish_reason = Some(map_finish_reason(&reason));
            events.extend(self.flush_tool_calls());
        }

        events
    }

    fn flush_tool_calls(&mut self) -> Vec<Result<ChatEvent, ProviderError>> {
        if self.flushed {
            return Vec::new();
        }
        self.flushed = true;
        std::mem::take(&mut self.tool_calls)
            .into_values()
            .map(|acc| {
                Ok(ChatEvent::ToolCall {
                    id: acc.id,
                    name: acc.name,
                    arguments: acc.arguments,
                })
            })
            .collect()
    }

    pub fn finalize(&mut self) -> Vec<Result<ChatEvent, ProviderError>> {
        if !self.tool_calls.is_empty() {
            return vec![Err(crate::client_tools::invalid_call())];
        }
        vec![Ok(ChatEvent::Done {
            finish_reason: self.finish_reason.take().unwrap_or_else(|| "stop".into()),
        })]
    }
}

pub fn map_finish_reason(reason: &str) -> String {
    match reason {
        "tool_calls" | "function_call" => "tool_calls",
        "length" => "length",
        "content_filter" => "content_filter",
        _ => "stop",
    }
    .to_string()
}

#[derive(Debug, Deserialize)]
struct OpenAiChunk {
    #[serde(default)]
    choices: Vec<OpenAiChoice>,
    #[serde(default)]
    usage: Option<OpenAiUsage>,
}

#[derive(Debug, Deserialize)]
struct OpenAiChoice {
    #[serde(default)]
    index: u64,
    #[serde(default)]
    delta: Option<OpenAiDelta>,
    #[serde(default)]
    finish_reason: Option<String>,
}

#[derive(Debug, Deserialize)]
struct OpenAiDelta {
    #[serde(default)]
    content: Option<String>,
    #[serde(default)]
    reasoning: Option<String>,
    #[serde(default)]
    reasoning_content: Option<String>,
    #[serde(default)]
    tool_calls: Option<Vec<OpenAiToolCallFragment>>,
}

#[derive(Debug, Deserialize)]
struct OpenAiToolCallFragment {
    #[serde(rename = "type")]
    kind: Option<String>,
    index: u64,
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    function: Option<OpenAiToolCallFn>,
}

#[derive(Debug, Deserialize)]
struct OpenAiToolCallFn {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    arguments: Option<String>,
}

#[derive(Debug, Deserialize)]
struct OpenAiUsage {
    prompt_tokens: u32,
    completion_tokens: u32,
    #[serde(default)]
    prompt_tokens_details: Option<OpenAiPromptTokensDetails>,
    #[serde(default)]
    completion_tokens_details: Option<OpenAiCompletionTokensDetails>,
}

#[derive(Debug, Deserialize)]
struct OpenAiPromptTokensDetails {
    #[serde(default)]
    cached_tokens: Option<u32>,
}

#[derive(Debug, Deserialize)]
struct OpenAiCompletionTokensDetails {
    #[serde(default)]
    reasoning_tokens: Option<u32>,
}

#[cfg(test)]
#[path = "common_openai_stream_tests.rs"]
mod openai_stream_tests;

#[cfg(test)]
#[path = "common_egress_tests.rs"]
mod egress_tests;
