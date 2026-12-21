use std::collections::HashMap;

use async_trait::async_trait;
use futures::stream::{BoxStream, StreamExt};
use secrecy::ExposeSecret;
use serde::Deserialize;
use tokio::sync::mpsc;
use tokio_stream::wrappers::ReceiverStream;
use tracing::{debug, warn};

use super::common::{EgressPolicy, http_client, map_send_error, validate_base_url};
use super::upstream_error::{ErrorDialect, UpstreamError, rejection, reported_failure};
use super::upstream_sse::upstream_events;
use super::{
    ChatEvent, ChatProvider, ChatRequest, Credential, MessageRole, ProviderError, ProviderExtras,
};

const DEFAULT_BASE_URL: &str = "https://api.anthropic.com";

const VENDOR_SUFFIXES: &[&str] = &[".anthropic.com"];
const API_VERSION: &str = "2023-06-01";
const DEFAULT_MAX_TOKENS: u32 = 4096;
const ANTHROPIC_BETA: &str =
    "fine-grained-tool-streaming-2025-05-14,interleaved-thinking-2025-05-14";

pub struct AnthropicProvider {
    http: reqwest::Client,
}

impl AnthropicProvider {
    pub fn new() -> Result<Self, reqwest::Error> {
        Ok(Self {
            http: http_client()?,
        })
    }
}

fn auth_header(creds: &Credential) -> (&'static str, &str) {
    ("x-api-key", creds.expose().expose_secret())
}

#[async_trait]
impl ChatProvider for AnthropicProvider {
    fn supports_client_tool_batches(&self) -> bool {
        true
    }

    async fn chat_stream(
        &self,
        creds: &Credential,
        req: ChatRequest,
    ) -> Result<BoxStream<'static, Result<ChatEvent, ProviderError>>, ProviderError> {
        self.chat_stream_tuned(creds, req, ProviderExtras::default())
            .await
    }

    async fn chat_stream_tuned(
        &self,
        creds: &Credential,
        req: ChatRequest,
        extras: ProviderExtras,
    ) -> Result<BoxStream<'static, Result<ChatEvent, ProviderError>>, ProviderError> {
        let base = creds
            .base_url
            .as_deref()
            .unwrap_or(DEFAULT_BASE_URL)
            .trim_end_matches('/');
        validate_base_url(base, &EgressPolicy::for_adapter(VENDOR_SUFFIXES)).await?;
        let url = format!("{base}/v1/messages");

        let body = build_body_tuned(&req, &extras)?;

        let (auth_header, auth_value) = auth_header(creds);
        let response = self
            .http
            .post(&url)
            .header("anthropic-version", API_VERSION)
            .header("anthropic-beta", ANTHROPIC_BETA)
            .header("accept", "text/event-stream")
            .header(auth_header, auth_value)
            .json(&body)
            .headers(crate::trace_context::outbound_headers())
            .send()
            .await
            .map_err(map_send_error)?;

        let status = response.status();
        if !status.is_success() {
            return Err(rejection("anthropic", ErrorDialect::Anthropic, response).await);
        }

        let mut upstream = upstream_events(response)?;
        let (tx, rx) = mpsc::channel::<Result<ChatEvent, ProviderError>>(16);
        tokio::spawn(async move {
            let mut state = StreamState::default();
            let mut deadline = None;
            loop {
                let next = if let Some(at) = deadline {
                    match tokio::time::timeout_at(at, upstream.next()).await {
                        Ok(next) => next,
                        Err(_) => {
                            let _ = tx.send(Err(crate::client_tools::invalid_call())).await;
                            return;
                        }
                    }
                } else {
                    upstream.next().await
                };
                let Some(frame) = next else {
                    if state.limits.started() {
                        let _ = tx.send(Err(crate::client_tools::invalid_call())).await;
                    }
                    return;
                };
                let frame = match frame {
                    Ok(f) => f,
                    Err(e) => {
                        warn!(error = %e, "anthropic sse frame error");
                        let _ = tx.send(Err(e)).await;
                        return;
                    }
                };
                let data = frame.data.trim();
                if data.is_empty() {
                    continue;
                }
                if let Some(evt) = state.handle(frame.event.as_str(), data) {
                    let end = matches!(evt, Err(_) | Ok(ChatEvent::Done { .. }));
                    if tx.send(evt).await.is_err() || end {
                        return;
                    }
                }
                if state.limits.started() && deadline.is_none() {
                    deadline =
                        Some(tokio::time::Instant::now() + std::time::Duration::from_secs(120));
                }
            }
        });

        Ok(ReceiverStream::new(rx).boxed())
    }
}

#[derive(Default)]
struct ToolAccum {
    id: String,
    name: String,
    json: String,
}

#[derive(Default)]
struct StreamState {
    prompt_tokens: u32,
    cache_read_tokens: u32,
    cache_write_tokens: u32,
    stop_reason: Option<String>,
    tool_blocks: HashMap<u64, ToolAccum>,
    tool_indexes: std::collections::HashSet<u64>,
    limits: crate::client_tools::Limits,
}

impl StreamState {
    fn handle(&mut self, event: &str, data: &str) -> Option<Result<ChatEvent, ProviderError>> {
        match event {
            "message_start" => {
                if let Ok(v) = serde_json::from_str::<MessageStart>(data) {
                    self.prompt_tokens = v.message.usage.input_tokens;
                    self.cache_read_tokens = v.message.usage.cache_read_input_tokens.unwrap_or(0);
                    self.cache_write_tokens =
                        v.message.usage.cache_creation_input_tokens.unwrap_or(0);
                }
                None
            }
            "content_block_start" => {
                let Ok(v) = serde_json::from_str::<ContentBlockStart>(data) else {
                    return Some(Err(crate::client_tools::invalid_call()));
                };
                if v.content_block.r#type == "tool_use" {
                    let name_len = v.content_block.name.as_ref().map_or(0, String::len);
                    let id_len = v.content_block.id.as_ref().map_or(0, String::len);
                    if !self.limits.begin()
                        || !self.limits.charge(name_len + id_len)
                        || !self.tool_indexes.insert(v.index)
                        || name_len > 128
                        || id_len > 256
                        || !v
                            .content_block
                            .input
                            .as_ref()
                            .is_some_and(|v| v.as_object().is_some_and(|obj| obj.is_empty()))
                    {
                        return Some(Err(crate::client_tools::invalid_call()));
                    }
                    self.tool_blocks.insert(
                        v.index,
                        ToolAccum {
                            id: v.content_block.id.unwrap_or_default(),
                            name: v.content_block.name.unwrap_or_default(),
                            json: String::new(),
                        },
                    );
                }
                None
            }
            "content_block_delta" => {
                let Ok(parsed) = serde_json::from_str::<ContentBlockDelta>(data) else {
                    return Some(Err(crate::client_tools::invalid_call()));
                };
                if self.tool_blocks.contains_key(&parsed.index)
                    && !matches!(&parsed.delta, BlockDelta::InputJson { .. })
                {
                    return Some(Err(crate::client_tools::invalid_call()));
                }
                match parsed.delta {
                    BlockDelta::Text { text } => Some(Ok(ChatEvent::Delta(text))),
                    BlockDelta::Thinking { thinking } => {
                        Some(Ok(ChatEvent::Reasoning { thinking }))
                    }
                    BlockDelta::InputJson { partial_json } => {
                        let Some(acc) = self.tool_blocks.get_mut(&parsed.index) else {
                            return Some(Err(crate::client_tools::invalid_call()));
                        };
                        if !self.limits.charge(partial_json.len())
                            || acc.json.len() + partial_json.len()
                                > crate::client_tools::MAX_ARGUMENTS
                        {
                            return Some(Err(crate::client_tools::invalid_call()));
                        }
                        acc.json.push_str(&partial_json);
                        None
                    }
                    BlockDelta::Other => None,
                }
            }
            "content_block_stop" => {
                let idx = serde_json::from_str::<ContentBlockStop>(data).ok()?.index;
                let acc = self.tool_blocks.remove(&idx)?;
                Some(Ok(ChatEvent::ToolCall {
                    id: acc.id,
                    name: acc.name,
                    arguments: if acc.json.is_empty() {
                        "{}".into()
                    } else {
                        acc.json
                    },
                }))
            }
            "message_delta" => match serde_json::from_str::<MessageDelta>(data) {
                Ok(v) => {
                    if let Some(reason) = v.delta.and_then(|d| d.stop_reason) {
                        self.stop_reason = Some(reason);
                    }
                    let some_if_nonzero = |n: u32| (n != 0).then_some(n);
                    Some(Ok(ChatEvent::Usage {
                        prompt_tokens: self.prompt_tokens + self.cache_read_tokens,
                        completion_tokens: v.usage.output_tokens,
                        reasoning_tokens: None,
                        cache_read_tokens: some_if_nonzero(self.cache_read_tokens),
                        cache_write_tokens: some_if_nonzero(self.cache_write_tokens),
                    }))
                }
                Err(_) => {
                    debug!("anthropic message_delta could not be parsed");
                    None
                }
            },
            "message_stop"
                if !self.tool_blocks.is_empty()
                    || (self.limits.started()
                        && self.stop_reason.as_deref() != Some("tool_use")) =>
            {
                Some(Err(crate::client_tools::invalid_call()))
            }
            "message_stop" => Some(Ok(ChatEvent::Done {
                finish_reason: map_stop_reason(self.stop_reason.as_deref()),
            })),
            "error" => {
                let reported = UpstreamError::parse(ErrorDialect::Anthropic, data.as_bytes());
                Some(Err(reported_failure("anthropic", &reported)))
            }
            _ => None,
        }
    }
}

fn map_stop_reason(reason: Option<&str>) -> String {
    match reason {
        Some("tool_use") => "tool_calls",
        Some("max_tokens") => "length",
        Some("refusal") => "content_filter",
        _ => "stop",
    }
    .to_string()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ThinkingMode {
    Adaptive,
    Enabled,
    Off,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ClaudeFamily {
    Opus,
    Sonnet,
    Haiku,
    Frontier,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct ClaudeGeneration {
    family: ClaudeFamily,
    major: u32,
    minor: u32,
}

const MAX_MINOR_VERSION: u32 = 99;

fn claude_generation(model: &str) -> Option<ClaudeGeneration> {
    let id = model.to_ascii_lowercase();
    let start = id.find("claude-")?.checked_add("claude-".len())?;
    let mut parts = id.get(start..)?.split(['-', '@', '.', ':']);
    let family = match parts.next()? {
        "opus" => ClaudeFamily::Opus,
        "sonnet" => ClaudeFamily::Sonnet,
        "haiku" => ClaudeFamily::Haiku,
        "fable" | "mythos" => ClaudeFamily::Frontier,
        _ => return None,
    };
    let major = parts.next().and_then(|part| part.parse::<u32>().ok());
    if family != ClaudeFamily::Frontier && major.is_none() {
        return None;
    }
    let minor = parts
        .next()
        .and_then(|part| part.parse::<u32>().ok())
        .filter(|minor| *minor <= MAX_MINOR_VERSION)
        .unwrap_or(0);
    Some(ClaudeGeneration {
        family,
        major: major.unwrap_or(0),
        minor,
    })
}

fn thinking_mode(model: &str) -> ThinkingMode {
    let Some(generation) = claude_generation(model) else {
        return ThinkingMode::Off;
    };
    if generation.family == ClaudeFamily::Frontier || generation.major >= 5 {
        return ThinkingMode::Adaptive;
    }
    if generation.major < 4 {
        return ThinkingMode::Off;
    }
    match generation.family {
        ClaudeFamily::Haiku if generation.minor == 5 => ThinkingMode::Enabled,
        ClaudeFamily::Haiku => ThinkingMode::Off,
        _ if generation.minor >= 6 => ThinkingMode::Adaptive,
        _ => ThinkingMode::Enabled,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SamplingSupport {
    Full,
    OneOfTemperatureAndTopP,
    None,
}

fn sampling_support(model: &str) -> SamplingSupport {
    let Some(generation) = claude_generation(model) else {
        return SamplingSupport::Full;
    };
    let retired = generation.family == ClaudeFamily::Frontier
        || generation.major >= 5
        || (generation.family == ClaudeFamily::Opus
            && generation.major == 4
            && generation.minor >= 7);
    if retired {
        SamplingSupport::None
    } else if generation.major >= 4 {
        SamplingSupport::OneOfTemperatureAndTopP
    } else {
        SamplingSupport::Full
    }
}

fn enabled_budget_tokens(max_tokens: u32, requested: Option<u32>) -> Option<u32> {
    if max_tokens <= 1024 {
        return None;
    }
    let desired = match requested {
        Some(b) => b,
        None => (max_tokens / 2).min(16_000),
    };
    let budget = desired.clamp(1024, max_tokens - 1);
    Some(budget)
}

#[cfg(test)]
fn build_body(req: &ChatRequest) -> Result<serde_json::Value, ProviderError> {
    build_body_tuned(req, &ProviderExtras::default())
}

fn stop_sequences(req: &ChatRequest) -> Option<Vec<String>> {
    req.stop
        .as_ref()
        .map(|stop| {
            stop.sequences()
                .into_iter()
                .filter(|sequence| !sequence.trim().is_empty())
                .collect::<Vec<_>>()
        })
        .filter(|sequences| !sequences.is_empty())
}

pub(crate) fn build_body_tuned(
    req: &ChatRequest,
    extras: &ProviderExtras,
) -> Result<serde_json::Value, ProviderError> {
    use super::anthropic_body::{
        AnthropicBody, Thinking, cache_recent, message, system_block, tool_choice, tools,
    };
    let system: Vec<&str> = req
        .messages
        .iter()
        .filter(|m| m.role == MessageRole::System)
        .map(|m| m.content.as_str())
        .collect();
    let non_system: Vec<&super::ChatMessage> = req
        .messages
        .iter()
        .filter(|m| m.role != MessageRole::System)
        .collect();
    let mut messages = non_system
        .iter()
        .map(|m| message(m, !m.attachments.is_empty(), &m.attachments))
        .collect::<Result<Vec<_>, _>>()?;
    cache_recent(&mut messages);

    let max_tokens = req.max_tokens.unwrap_or(DEFAULT_MAX_TOKENS);
    let thinking = match thinking_mode(&req.model) {
        ThinkingMode::Adaptive => Some(Thinking::Adaptive {
            display: "summarized",
        }),
        ThinkingMode::Enabled => enabled_budget_tokens(max_tokens, req.thinking_budget)
            .map(|budget_tokens| Thinking::Enabled { budget_tokens }),
        ThinkingMode::Off => None,
    };
    let support = sampling_support(&req.model);
    let sampling = thinking.is_none() && support != SamplingSupport::None;
    let top_p_allowed = sampling
        && !(support == SamplingSupport::OneOfTemperatureAndTopP && req.temperature.is_some());
    let tools = tools(req);
    let tool_choice = tools
        .as_ref()
        .and_then(|_| tool_choice(req.tool_choice.as_ref()));
    let body = AnthropicBody {
        model: &req.model,
        messages,
        max_tokens,
        stream: true,
        system: (!system.is_empty()).then(|| {
            system_block(system.join(
                "

",
            ))
        }),
        thinking,
        temperature: req.temperature.filter(|_| sampling),
        top_p: req.top_p.filter(|_| top_p_allowed),
        top_k: extras.top_k.filter(|_| sampling),
        stop_sequences: stop_sequences(req),
        tools,
        tool_choice,
    };
    serde_json::to_value(body).map_err(|error| ProviderError::Parse(error.into()))
}

#[derive(Deserialize)]
struct MessageStart {
    message: MessageStartInner,
}

#[derive(Deserialize)]
struct MessageStartInner {
    usage: MessageStartUsage,
}

#[derive(Deserialize)]
struct MessageStartUsage {
    input_tokens: u32,
    #[serde(default)]
    cache_read_input_tokens: Option<u32>,
    #[serde(default)]
    cache_creation_input_tokens: Option<u32>,
}

#[derive(Deserialize)]
struct ContentBlockStart {
    index: u64,
    content_block: ContentBlockInfo,
}

#[derive(Deserialize)]
struct ContentBlockInfo {
    input: Option<serde_json::Value>,
    #[serde(rename = "type")]
    r#type: String,
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    name: Option<String>,
}

#[derive(Deserialize)]
struct ContentBlockDelta {
    index: u64,
    delta: BlockDelta,
}

#[derive(Deserialize)]
#[serde(tag = "type")]
enum BlockDelta {
    #[serde(rename = "text_delta")]
    Text { text: String },
    #[serde(rename = "thinking_delta")]
    Thinking { thinking: String },
    #[serde(rename = "input_json_delta")]
    InputJson {
        #[serde(default)]
        partial_json: String,
    },
    #[serde(other)]
    Other,
}

#[derive(Deserialize)]
struct ContentBlockStop {
    index: u64,
}

#[derive(Deserialize)]
struct MessageDelta {
    usage: MessageDeltaUsage,
    #[serde(default)]
    delta: Option<MessageDeltaInner>,
}

#[derive(Deserialize)]
struct MessageDeltaInner {
    #[serde(default)]
    stop_reason: Option<String>,
}

#[derive(Deserialize)]
struct MessageDeltaUsage {
    output_tokens: u32,
}

#[cfg(test)]
#[path = "anthropic_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "anthropic_sampling_tests.rs"]
mod sampling_tests;
