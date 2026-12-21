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
    EmbeddingsResponse, MessageRole, ProviderError, ProviderExtras, UpstreamFault,
};

const DEFAULT_BASE_URL: &str = "https://generativelanguage.googleapis.com";

const VENDOR_SUFFIXES: &[&str] = &[".googleapis.com"];

pub struct GoogleGeminiProvider {
    http: reqwest::Client,
}

impl GoogleGeminiProvider {
    pub fn new() -> Result<Self, reqwest::Error> {
        Ok(Self {
            http: http_client()?,
        })
    }
}

#[async_trait]
impl ChatProvider for GoogleGeminiProvider {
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
        let url = format!(
            "{base}/v1beta/models/{model}:streamGenerateContent?alt=sse",
            model = req.model,
        );

        let body = build_gemini_body_tuned(&req, &extras)?;

        let response = self
            .http
            .post(&url)
            .header("x-goog-api-key", creds.expose().expose_secret())
            .header("accept", "text/event-stream")
            .json(&body)
            .headers(crate::trace_context::outbound_headers())
            .send()
            .await
            .map_err(map_send_error)?;

        let status = response.status();
        if !status.is_success() {
            return Err(rejection("gemini", ErrorDialect::Google, response).await);
        }

        let mut state = StreamState::default();
        let mapped = upstream_events(response)?
            .flat_map(move |frame| {
                let emit: Vec<Result<ChatEvent, ProviderError>> = match frame {
                    Err(e) => {
                        warn!(error = %e, "gemini sse frame error");
                        vec![Err(e)]
                    }
                    Ok(frame) => {
                        let data = frame.data.trim();
                        if data.is_empty() {
                            vec![]
                        } else {
                            match serde_json::from_str::<GeminiChunk>(data) {
                                Ok(chunk) if chunk.unambiguous(data) => state.collect(chunk),
                                Ok(_) => vec![Err(crate::client_tools::invalid_call())],
                                Err(_) => {
                                    debug!("gemini chunk could not be parsed");
                                    vec![Err(ProviderError::Upstream(
                                        UpstreamFault::UnreadableReply,
                                    ))]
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
        let url = format!(
            "{base}/v1beta/models/{model}:batchEmbedContents",
            model = req.model,
        );

        let body = build_embeddings_body(&req);

        let response = self
            .http
            .post(&url)
            .header("x-goog-api-key", creds.expose().expose_secret())
            .json(&body)
            .send()
            .await
            .map_err(map_send_error)?;

        let status = response.status();
        if !status.is_success() {
            return Err(rejection("gemini", ErrorDialect::Google, response).await);
        }

        let reply: GeminiEmbeddingsReply = json_body(response).await?;
        Ok(parse_embeddings_response(reply))
    }
}

fn build_embeddings_body(req: &EmbeddingsRequest) -> serde_json::Value {
    let model_path = format!("models/{}", req.model);
    serde_json::to_value(super::google_body::embed_batch(req, &model_path))
        .unwrap_or(serde_json::Value::Null)
}

#[derive(Debug, Deserialize)]
struct GeminiEmbeddingsReply {
    embeddings: Vec<GeminiEmbedding>,
}

#[derive(Debug, Deserialize)]
struct GeminiEmbedding {
    values: Vec<f32>,
}

fn parse_embeddings_response(reply: GeminiEmbeddingsReply) -> EmbeddingsResponse {
    EmbeddingsResponse {
        embeddings: reply
            .embeddings
            .into_iter()
            .enumerate()
            .map(|(index, row)| Embedding {
                index,
                vector: row.values,
            })
            .collect(),
        prompt_tokens: 0,
    }
}

#[derive(Default)]
pub(super) struct StreamState {
    last_prompt: u32,
    last_completion: u32,
    last_thoughts: u32,
    last_cached: u32,
    last_tool_use_prompt: u32,
    done_emitted: bool,
    saw_tool_call: bool,
    limits: crate::client_tools::Limits,
}

impl StreamState {
    fn usage_event(&self) -> ChatEvent {
        ChatEvent::Usage {
            prompt_tokens: self.last_prompt.saturating_add(self.last_tool_use_prompt),
            completion_tokens: self.last_completion.saturating_add(self.last_thoughts),
            reasoning_tokens: (self.last_thoughts > 0).then_some(self.last_thoughts),
            cache_read_tokens: (self.last_cached > 0).then_some(self.last_cached),
            cache_write_tokens: None,
        }
    }

    pub(super) fn collect(&mut self, chunk: GeminiChunk) -> Vec<Result<ChatEvent, ProviderError>> {
        let mut events: Vec<Result<ChatEvent, ProviderError>> = Vec::new();

        if let Some(meta) = chunk.usage_metadata.as_ref() {
            self.last_prompt = meta.prompt_token_count.unwrap_or(self.last_prompt);
            self.last_completion = meta.candidates_token_count.unwrap_or(self.last_completion);
            self.last_thoughts = meta.thoughts_token_count.unwrap_or(self.last_thoughts);
            self.last_cached = meta.cached_content_token_count.unwrap_or(self.last_cached);
            self.last_tool_use_prompt = meta
                .tool_use_prompt_token_count
                .unwrap_or(self.last_tool_use_prompt);
        }

        if chunk.candidates.as_ref().is_some_and(|c| c.len() > 1) {
            return vec![Err(crate::client_tools::invalid_call())];
        }
        let Some(candidate) = chunk.candidates.as_ref().and_then(|c| c.first()) else {
            return events;
        };

        if let Some(parts) = candidate.content.as_ref().and_then(|c| c.parts.as_ref()) {
            for part in parts {
                if let Some(fc) = part.function_call.as_ref() {
                    let id = fc
                        .id
                        .clone()
                        .unwrap_or_else(|| format!("call_{}", uuid::Uuid::new_v4().simple()));
                    let arguments = match fc.args.as_ref() {
                        Some(v) => serde_json::to_string(v).unwrap_or_else(|_| "{}".to_string()),
                        None => "{}".to_string(),
                    };
                    if !self.limits.begin()
                        || id.len() > 256
                        || fc.name.len() > 128
                        || arguments.len() > crate::client_tools::MAX_ARGUMENTS
                        || !self
                            .limits
                            .charge(id.len() + fc.name.len() + arguments.len())
                    {
                        return vec![Err(crate::client_tools::invalid_call())];
                    }
                    self.saw_tool_call = true;
                    events.push(Ok(ChatEvent::ToolCall {
                        id,
                        name: fc.name.clone(),
                        arguments,
                    }));
                    continue;
                }

                if let Some(text) = part.text.as_deref()
                    && !text.is_empty()
                {
                    if part.thought.unwrap_or(false) {
                        events.push(Ok(ChatEvent::Reasoning {
                            thinking: text.to_string(),
                        }));
                    } else {
                        events.push(Ok(ChatEvent::Delta(text.to_string())));
                    }
                }
            }
        }

        if let Some(reason) = candidate.finish_reason.as_ref()
            && !self.done_emitted
        {
            if self.saw_tool_call && reason != "STOP" {
                return vec![Err(crate::client_tools::invalid_call())];
            }
            let finish_reason = if self.saw_tool_call {
                "tool_calls".to_string()
            } else {
                map_finish_reason(reason)
            };
            events.push(Ok(self.usage_event()));
            events.push(Ok(ChatEvent::Done { finish_reason }));
            self.done_emitted = true;
        }

        events
    }
}

fn map_finish_reason(reason: &str) -> String {
    match reason {
        "MAX_TOKENS" => "length",
        "SAFETY"
        | "RECITATION"
        | "LANGUAGE"
        | "ESCALATION"
        | "PUP_LIMITED_DISABLED"
        | "BLOCKLIST"
        | "PROHIBITED_CONTENT"
        | "SPII"
        | "IMAGE_SAFETY"
        | "IMAGE_PROHIBITED_CONTENT"
        | "IMAGE_RECITATION" => "content_filter",
        _ => "stop",
    }
    .to_string()
}

fn is_thinking_model(model: &str) -> bool {
    model.contains("gemini-2.5") || model.contains("gemini-3")
}

fn is_budget_thinking_model(model: &str) -> bool {
    model.contains("gemini-2.5")
}

#[cfg(test)]
pub(super) fn build_gemini_body(req: &ChatRequest) -> Result<serde_json::Value, ProviderError> {
    build_body(req)
}

#[cfg(test)]
fn build_body(req: &ChatRequest) -> Result<serde_json::Value, ProviderError> {
    build_gemini_body_tuned(req, &ProviderExtras::default())
}

fn stop_sequences(req: &ChatRequest) -> Option<Vec<String>> {
    req.stop
        .as_ref()
        .map(gateway_core::request_options::StopSequences::sequences)
        .filter(|sequences| !sequences.is_empty())
}

pub(crate) fn build_gemini_body_tuned(
    req: &ChatRequest,
    extras: &ProviderExtras,
) -> Result<serde_json::Value, ProviderError> {
    use super::google_body::{
        GeminiBody, GenerationConfig, ThinkingConfig, content, system_instruction, tools,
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
    let id_to_name: std::collections::HashMap<&str, &str> = non_system
        .iter()
        .flat_map(|m| m.tool_calls.as_deref().unwrap_or_default())
        .map(|call| (call.id.as_str(), call.function.name.as_str()))
        .collect();
    let contents = non_system
        .iter()
        .map(|m| content(m, &id_to_name, !m.attachments.is_empty(), &m.attachments))
        .collect::<Result<Vec<_>, _>>()?;
    let thinking_config = is_thinking_model(&req.model).then(|| ThinkingConfig {
        include_thoughts: true,
        thinking_budget: req
            .thinking_budget
            .filter(|_| is_budget_thinking_model(&req.model)),
    });
    let body = GeminiBody {
        contents,
        system_instruction: (!system.is_empty()).then(|| {
            system_instruction(system.join(
                "

",
            ))
        }),
        tools: tools(req),
        generation_config: GenerationConfig {
            temperature: req.temperature,
            max_output_tokens: req.max_tokens,
            top_p: req.top_p,
            top_k: extras.top_k,
            stop_sequences: stop_sequences(req),
            seed: req.seed,
            response_mime_type: req
                .response_format
                .as_ref()
                .filter(|format| format.wants_json())
                .map(|_| "application/json"),
            thinking_config,
        },
        safety_settings: extras.safety_settings.clone(),
    };
    serde_json::to_value(body).map_err(|error| ProviderError::Parse(error.into()))
}

#[derive(Deserialize)]
pub(super) struct GeminiChunk {
    #[serde(default)]
    candidates: Option<Vec<Candidate>>,
    #[serde(default, rename = "usageMetadata")]
    usage_metadata: Option<UsageMetadata>,
}

impl GeminiChunk {
    pub(super) fn unambiguous(&self, data: &str) -> bool {
        !self
            .candidates
            .iter()
            .flatten()
            .filter_map(|c| c.content.as_ref())
            .flat_map(|c| c.parts.iter().flatten())
            .any(|p| p.function_call.is_some())
            || crate::client_tools::unambiguous(data)
    }
}

#[derive(Deserialize)]
struct Candidate {
    #[serde(default)]
    content: Option<Content>,
    #[serde(default, rename = "finishReason")]
    finish_reason: Option<String>,
}

#[derive(Deserialize)]
struct Content {
    #[serde(default)]
    parts: Option<Vec<Part>>,
}

#[derive(Deserialize)]
struct Part {
    #[serde(default)]
    text: Option<String>,
    #[serde(default)]
    thought: Option<bool>,
    #[serde(default, rename = "functionCall")]
    function_call: Option<FunctionCall>,
}

#[derive(Deserialize)]
struct FunctionCall {
    #[serde(default)]
    id: Option<String>,
    name: String,
    #[serde(default)]
    args: Option<serde_json::Value>,
}

#[derive(Deserialize)]
struct UsageMetadata {
    #[serde(default, rename = "promptTokenCount")]
    prompt_token_count: Option<u32>,
    #[serde(default, rename = "candidatesTokenCount")]
    candidates_token_count: Option<u32>,
    #[serde(default, rename = "thoughtsTokenCount")]
    thoughts_token_count: Option<u32>,
    #[serde(default, rename = "cachedContentTokenCount")]
    cached_content_token_count: Option<u32>,
    #[serde(default, rename = "toolUsePromptTokenCount")]
    tool_use_prompt_token_count: Option<u32>,
}

#[cfg(test)]
#[path = "google_billing_tests.rs"]
mod billing_tests;

#[cfg(test)]
#[path = "google_tests.rs"]
mod tests;
