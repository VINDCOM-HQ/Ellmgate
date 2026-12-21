use std::collections::BTreeMap;

use async_trait::async_trait;
use futures::stream::{BoxStream, StreamExt};
use secrecy::ExposeSecret;
use serde::Deserialize;
use tracing::{debug, warn};

use super::common::{EgressPolicy, http_client, json_body, map_send_error, validate_base_url};
use super::upstream_error::{ErrorDialect, rejection};
use super::upstream_sse::upstream_events;
use super::{
    ChatEvent, ChatProvider, ChatRequest, Credential, Embedding, EmbeddingsRequest,
    EmbeddingsResponse, ProviderError, ProviderExtras,
};

const DEFAULT_BASE_URL: &str = "https://api.cohere.com";

const VENDOR_SUFFIXES: &[&str] = &[".cohere.com", ".cohere.ai"];

pub struct CohereProvider {
    http: reqwest::Client,
}

impl CohereProvider {
    pub fn new() -> Result<Self, reqwest::Error> {
        Ok(Self {
            http: http_client()?,
        })
    }
}

#[async_trait]
impl ChatProvider for CohereProvider {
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
        if req.has_attachments() {
            return Err(ProviderError::BadRequest(
                "Cohere does not support file attachments (text only)".into(),
            ));
        }
        let base = creds
            .base_url
            .as_deref()
            .unwrap_or(DEFAULT_BASE_URL)
            .trim_end_matches('/');
        validate_base_url(base, &EgressPolicy::for_adapter(VENDOR_SUFFIXES)).await?;
        let url = format!("{base}/v2/chat");

        let body = build_body_tuned(&req, &extras);

        let response = self
            .http
            .post(&url)
            .bearer_auth(creds.expose().expose_secret())
            .header("accept", "text/event-stream")
            .json(&body)
            .headers(crate::trace_context::outbound_headers())
            .send()
            .await
            .map_err(map_send_error)?;

        let status = response.status();
        if !status.is_success() {
            return Err(rejection("cohere", ErrorDialect::Cohere, response).await);
        }

        let mut state = StreamState::default();
        let mapped = upstream_events(response)?
            .flat_map(move |frame| {
                let emit: Vec<Result<ChatEvent, ProviderError>> = match frame {
                    Err(e) => {
                        warn!(error = %e, "cohere sse frame error");
                        vec![Err(e)]
                    }
                    Ok(frame) => {
                        let data = frame.data.trim();
                        if data.is_empty() {
                            vec![]
                        } else {
                            match serde_json::from_str::<CohereEvent>(data) {
                                Ok(ev) => state.collect(ev),
                                Err(_) => {
                                    debug!("cohere event could not be parsed");
                                    vec![Err(crate::client_tools::invalid_call())]
                                }
                            }
                        }
                    }
                };
                futures::stream::iter(emit)
            })
            .boxed();

        Ok(mapped)
    }

    async fn embeddings(
        &self,
        creds: &Credential,
        req: EmbeddingsRequest,
    ) -> Result<EmbeddingsResponse, ProviderError> {
        let base = creds
            .base_url
            .as_deref()
            .unwrap_or(DEFAULT_BASE_URL)
            .trim_end_matches('/');
        validate_base_url(base, &EgressPolicy::for_adapter(VENDOR_SUFFIXES)).await?;
        let url = format!("{base}/v2/embed");

        let body = build_embeddings_body(&req);

        let response = self
            .http
            .post(&url)
            .bearer_auth(creds.expose().expose_secret())
            .json(&body)
            .send()
            .await
            .map_err(map_send_error)?;

        let status = response.status();
        if !status.is_success() {
            return Err(rejection("cohere", ErrorDialect::Cohere, response).await);
        }

        let reply: CohereEmbeddingsReply = json_body(response).await?;
        Ok(parse_embeddings_response(reply))
    }
}

fn build_embeddings_body(req: &EmbeddingsRequest) -> serde_json::Value {
    serde_json::to_value(super::cohere_body::embeddings_body(req))
        .unwrap_or(serde_json::Value::Null)
}

#[derive(Debug, Deserialize)]
struct CohereEmbeddingsReply {
    embeddings: CohereEmbeddingTypes,
    #[serde(default)]
    meta: Option<CohereEmbeddingsMeta>,
}

#[derive(Debug, Deserialize)]
struct CohereEmbeddingTypes {
    float: Vec<Vec<f32>>,
}

#[derive(Debug, Deserialize)]
struct CohereEmbeddingsMeta {
    #[serde(default)]
    billed_units: Option<CohereBilledUnits>,
}

#[derive(Debug, Deserialize)]
struct CohereBilledUnits {
    #[serde(default)]
    input_tokens: Option<f64>,
}

fn parse_embeddings_response(reply: CohereEmbeddingsReply) -> EmbeddingsResponse {
    let prompt_tokens = reply
        .meta
        .and_then(|meta| meta.billed_units)
        .and_then(|units| units.input_tokens)
        .map_or(0, |tokens| tokens as u32);
    EmbeddingsResponse {
        embeddings: reply
            .embeddings
            .float
            .into_iter()
            .enumerate()
            .map(|(index, vector)| Embedding { index, vector })
            .collect(),
        prompt_tokens,
    }
}

#[derive(Default)]
struct ToolAccum {
    id: String,
    name: String,
    arguments: String,
}

#[derive(Default)]
struct StreamState {
    tool_calls: BTreeMap<u64, ToolAccum>,
    limits: crate::client_tools::Limits,
    indexes: std::collections::HashSet<u64>,
    saw_tool_call: bool,
    done_emitted: bool,
}

impl StreamState {
    fn collect(&mut self, ev: CohereEvent) -> Vec<Result<ChatEvent, ProviderError>> {
        match ev.event_type.as_str() {
            "content-delta" => {
                let text = ev
                    .delta
                    .and_then(|d| d.message)
                    .and_then(|m| m.content)
                    .and_then(|c| c.text)
                    .unwrap_or_default();
                if text.is_empty() {
                    vec![]
                } else {
                    vec![Ok(ChatEvent::Delta(text))]
                }
            }
            "tool-plan-delta" => {
                let plan = ev
                    .delta
                    .and_then(|d| d.message)
                    .and_then(|m| m.tool_plan)
                    .unwrap_or_default();
                if plan.is_empty() {
                    vec![]
                } else {
                    vec![Ok(ChatEvent::Reasoning { thinking: plan })]
                }
            }
            "tool-call-start" | "tool-call-delta" => {
                let Some(idx) = ev.index else {
                    return vec![Err(crate::client_tools::invalid_call())];
                };
                let Some(frag) = ev
                    .delta
                    .and_then(|d| d.message)
                    .and_then(|m| m.tool_calls)
                    .filter(|calls| calls.len() == 1)
                    .and_then(|calls| calls.into_iter().next())
                else {
                    return vec![Err(crate::client_tools::invalid_call())];
                };
                if ev.event_type == "tool-call-start" {
                    if !self.limits.begin() || !self.indexes.insert(idx) {
                        return vec![Err(crate::client_tools::invalid_call())];
                    }
                    self.tool_calls.insert(idx, ToolAccum::default());
                }
                let Some(acc) = self.tool_calls.get_mut(&idx) else {
                    return vec![Err(crate::client_tools::invalid_call())];
                };
                let Some(f) = frag.function else {
                    return vec![Err(crate::client_tools::invalid_call())];
                };
                let id = frag.id.unwrap_or_default();
                let name = f.name.unwrap_or_default();
                let args = f.arguments.unwrap_or_default();
                if !self.limits.charge(id.len() + name.len() + args.len())
                    || id.len() > 256
                    || name.len() > 128
                    || acc.arguments.len() + args.len() > crate::client_tools::MAX_ARGUMENTS
                    || (!id.is_empty() && !acc.id.is_empty() && id != acc.id)
                    || (!name.is_empty() && !acc.name.is_empty() && name != acc.name)
                {
                    return vec![Err(crate::client_tools::invalid_call())];
                }
                if !id.is_empty() {
                    acc.id = id;
                }
                if !name.is_empty() {
                    acc.name = name;
                }
                acc.arguments.push_str(&args);
                vec![]
            }
            "tool-call-end" => {
                let Some(idx) = ev.index else { return vec![] };
                match self.tool_calls.remove(&idx) {
                    Some(acc) => {
                        self.saw_tool_call = true;
                        vec![Ok(ChatEvent::ToolCall {
                            id: acc.id,
                            name: acc.name,
                            arguments: if acc.arguments.is_empty() {
                                "{}".into()
                            } else {
                                acc.arguments
                            },
                        })]
                    }
                    None => vec![],
                }
            }
            "message-end" => {
                if self.done_emitted {
                    return vec![];
                }
                self.done_emitted = true;
                let mut events: Vec<Result<ChatEvent, ProviderError>> = Vec::new();

                let delta = ev.delta;
                if let Some(billed) = delta
                    .as_ref()
                    .and_then(|d| d.usage.as_ref())
                    .and_then(|u| u.billed_units.as_ref())
                {
                    events.push(Ok(ChatEvent::Usage {
                        prompt_tokens: billed.input_tokens.unwrap_or(0),
                        completion_tokens: billed.output_tokens.unwrap_or(0),
                        reasoning_tokens: None,
                        cache_read_tokens: None,
                        cache_write_tokens: None,
                    }));
                }

                let reason = delta.and_then(|d| {
                    d.finish_reason
                        .or_else(|| d.message.and_then(|m| m.finish_reason))
                });
                if !self.tool_calls.is_empty()
                    || (self.saw_tool_call
                        && !reason.as_deref().is_some_and(|r| {
                            r.eq_ignore_ascii_case("complete")
                                || r.eq_ignore_ascii_case("tool_call")
                        }))
                {
                    return vec![Err(crate::client_tools::invalid_call())];
                }
                let finish_reason = if self.saw_tool_call {
                    "tool_calls".to_string()
                } else {
                    map_finish_reason(reason.as_deref())
                };
                events.push(Ok(ChatEvent::Done { finish_reason }));
                events
            }
            _ => vec![],
        }
    }
}

fn map_finish_reason(reason: Option<&str>) -> String {
    match reason {
        Some("tool_call") => "tool_calls",
        Some("max_tokens") => "length",
        _ => "stop",
    }
    .to_string()
}

#[cfg(test)]
fn build_body(req: &ChatRequest) -> serde_json::Value {
    build_body_tuned(req, &ProviderExtras::default())
}

fn build_body_tuned(req: &ChatRequest, extras: &ProviderExtras) -> serde_json::Value {
    serde_json::to_value(super::cohere_body::chat_body_tuned(req, extras))
        .unwrap_or(serde_json::Value::Null)
}

#[derive(Deserialize)]
struct CohereEvent {
    #[serde(rename = "type")]
    event_type: String,
    #[serde(default)]
    index: Option<u64>,
    #[serde(default)]
    delta: Option<Delta>,
}

#[derive(Deserialize)]
struct Delta {
    finish_reason: Option<String>,
    #[serde(default)]
    message: Option<DeltaMessage>,
    #[serde(default)]
    usage: Option<Usage>,
}

#[derive(Deserialize)]
struct DeltaMessage {
    #[serde(default)]
    content: Option<DeltaContent>,
    #[serde(default)]
    tool_plan: Option<String>,
    #[serde(default)]
    tool_calls: Option<Vec<ToolCallFragment>>,
    #[serde(default)]
    finish_reason: Option<String>,
}

#[derive(Deserialize)]
struct DeltaContent {
    #[serde(default)]
    text: Option<String>,
}

#[derive(Deserialize)]
struct ToolCallFragment {
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    function: Option<ToolCallFn>,
}

#[derive(Deserialize)]
struct ToolCallFn {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    arguments: Option<String>,
}

#[derive(Deserialize)]
struct Usage {
    #[serde(default)]
    billed_units: Option<BilledUnits>,
}

#[derive(Deserialize)]
struct BilledUnits {
    #[serde(default)]
    input_tokens: Option<u32>,
    #[serde(default)]
    output_tokens: Option<u32>,
}

#[cfg(test)]
#[path = "cohere_billing_tests.rs"]
mod billing_tests;

#[cfg(test)]
#[path = "cohere_tests.rs"]
mod tests;
