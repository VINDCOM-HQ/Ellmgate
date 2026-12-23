use async_trait::async_trait;
use futures::StreamExt as _;
use futures::stream::BoxStream;
use secrecy::ExposeSecret;

use serde::Deserialize;

use super::common::{
    EgressPolicy, http_client, json_body, log_openai_rate_limit_headers, map_send_error,
    parse_openai_rate_limit_snapshot, spawn_openai_stream, validate_base_url,
};
use super::responses::{
    build_responses_body_tuned, requires_responses_api, spawn_responses_stream,
};
use super::upstream_error::{ErrorDialect, rejection};
use super::{
    ChatEvent, ChatProvider, ChatRequest, Credential, Embedding, EmbeddingsRequest,
    EmbeddingsResponse, ProviderError, ProviderExtras, ReasoningEffort,
};

pub use super::openai_endpoints::OpenAiEndpoint;
use super::openai_endpoints::{OPENAI, OutputLimit, api_root};

const PROVIDER_BASE_URL_REQUIRED: &str = "provider base_url required";

fn is_openai_direct_host(base: &str) -> bool {
    let Ok(parsed) = url::Url::parse(base) else {
        return false;
    };
    let Some(host) = parsed.host_str() else {
        return false;
    };
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    host == "openai.com" || host == "api.openai.com" || host.ends_with(".openai.com")
}

fn uses_responses_api(endpoint: &OpenAiEndpoint, base: &str, req: &ChatRequest) -> bool {
    is_openai_direct_host(base) || (*endpoint == OPENAI && requires_responses_api(req))
}

pub struct OpenAiProvider {
    http: reqwest::Client,
    endpoint: OpenAiEndpoint,
}

impl OpenAiProvider {
    pub fn new() -> Result<Self, reqwest::Error> {
        Self::for_endpoint(OPENAI)
    }

    pub fn for_endpoint(endpoint: OpenAiEndpoint) -> Result<Self, reqwest::Error> {
        Ok(Self {
            http: http_client()?,
            endpoint,
        })
    }

    pub(super) fn with_http(&self, http: reqwest::Client) -> Self {
        Self {
            http,
            endpoint: self.endpoint,
        }
    }

    pub(super) async fn resolve_root(&self, creds: &Credential) -> Result<String, ProviderError> {
        let root = api_root(creds.base_url.as_deref(), &self.endpoint)
            .ok_or(ProviderError::NotConfigured(PROVIDER_BASE_URL_REQUIRED))?;
        validate_base_url(
            &root,
            &EgressPolicy::for_adapter(self.endpoint.vendor_suffixes),
        )
        .await?;
        Ok(root)
    }
}

#[async_trait]
impl ChatProvider for OpenAiProvider {
    fn supports_client_tool_batches(&self) -> bool {
        true
    }

    fn supports_reasoning_history(&self) -> bool {
        self.endpoint.reasoning_history_field.is_some()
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
        let base = self.resolve_root(creds).await?;

        let use_responses = uses_responses_api(&self.endpoint, &base, &req);
        if req
            .messages
            .iter()
            .any(|message| message.reasoning.is_some())
            && (use_responses || !self.supports_reasoning_history())
        {
            return Err(ProviderError::BadRequest(
                "reasoning history is unsupported for this provider protocol".into(),
            ));
        }
        let (url, body) = if use_responses {
            (
                format!("{base}/responses"),
                build_responses_body_tuned(&req, &req.model, &extras),
            )
        } else {
            (
                format!("{base}/chat/completions"),
                build_endpoint_body(&req, &req.model, &extras, &self.endpoint),
            )
        };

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
        let rate_limit = parse_openai_rate_limit_snapshot(response.headers());
        log_openai_rate_limit_headers(response.headers(), "openai");
        if !status.is_success() {
            return Err(rejection("openai", ErrorDialect::OpenAi, response).await);
        }

        let inner = if use_responses {
            spawn_responses_stream(response, "openai")?
        } else {
            spawn_openai_stream(response, "openai")?
        };

        if rate_limit.remaining_tokens.is_none() && rate_limit.limit_tokens.is_none() {
            return Ok(inner);
        }
        let rate_limit_event = futures::stream::once(async move {
            Ok(ChatEvent::RateLimit {
                remaining_tokens: rate_limit.remaining_tokens,
                limit_tokens: rate_limit.limit_tokens,
                reset_tokens_ms: rate_limit.reset_tokens_ms,
            })
        });
        Ok(rate_limit_event.chain(inner).boxed())
    }

    async fn embeddings(
        &self,
        creds: &Credential,
        req: EmbeddingsRequest,
    ) -> Result<EmbeddingsResponse, ProviderError> {
        let base = self.resolve_root(creds).await?;
        let url = format!("{base}/embeddings");

        let body = build_embeddings_body(&req, &req.model);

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
            return Err(rejection("openai", ErrorDialect::OpenAi, response).await);
        }

        let reply: OpenAiEmbeddingsReply = json_body(response).await?;
        Ok(parse_embeddings_response(reply))
    }
}

pub(crate) fn build_embeddings_body(
    req: &EmbeddingsRequest,
    include_model_as: &str,
) -> serde_json::Value {
    serde_json::to_value(super::openai_body::embeddings_body(req, include_model_as))
        .unwrap_or(serde_json::Value::Null)
}

#[derive(Debug, Deserialize)]
pub(crate) struct OpenAiEmbeddingsReply {
    data: Vec<OpenAiEmbeddingRow>,
    #[serde(default)]
    usage: Option<OpenAiEmbeddingsUsage>,
}

#[derive(Debug, Deserialize)]
struct OpenAiEmbeddingRow {
    embedding: Vec<f32>,
    #[serde(default)]
    index: Option<usize>,
}

#[derive(Debug, Deserialize)]
struct OpenAiEmbeddingsUsage {
    #[serde(default)]
    prompt_tokens: u32,
}

pub(crate) fn parse_embeddings_response(reply: OpenAiEmbeddingsReply) -> EmbeddingsResponse {
    let embeddings = reply
        .data
        .into_iter()
        .enumerate()
        .map(|(fallback_index, row)| Embedding {
            index: row.index.unwrap_or(fallback_index),
            vector: row.embedding,
        })
        .collect();
    EmbeddingsResponse {
        embeddings,
        prompt_tokens: reply.usage.map_or(0, |usage| usage.prompt_tokens),
    }
}

#[cfg(test)]
fn build_body(req: &ChatRequest) -> serde_json::Value {
    build_body_with_attachments(req, &req.model)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ModelFamily {
    Classic,
    SelfHostedReasoning,
    OpenAiReasoning,
}

fn gpt_generation(id: &str) -> Option<u32> {
    let start = id.find("gpt-")?.checked_add(4)?;
    let digits: String = id
        .get(start..)?
        .chars()
        .take_while(char::is_ascii_digit)
        .collect();
    digits.parse().ok()
}

fn is_openai_reasoning_model(model: &str) -> bool {
    let id = model.to_ascii_lowercase();
    if id.contains("gpt-5-chat") {
        return false;
    }
    if gpt_generation(&id).is_some_and(|generation| generation >= 5) {
        return true;
    }
    if id == "o1-mini" || id.starts_with("o1-mini-") {
        return false;
    }
    is_o_series(&id)
}

fn model_family(model: &str) -> ModelFamily {
    if is_openai_reasoning_model(model) {
        return ModelFamily::OpenAiReasoning;
    }
    const SELF_HOSTED_REASONING: [&str; 6] = [
        "gpt-oss",
        "deepseek-r1",
        "qwen3",
        "qwq",
        "magistral",
        "-thinking",
    ];
    let id = model.to_ascii_lowercase();
    if SELF_HOSTED_REASONING.iter().any(|m| id.contains(m)) {
        ModelFamily::SelfHostedReasoning
    } else {
        ModelFamily::Classic
    }
}

fn is_reasoning_model(model: &str) -> bool {
    model_family(model) != ModelFamily::Classic
}

#[derive(Clone, Copy, Debug)]
struct SamplingSupport {
    temperature: bool,
    top_p: bool,
    penalties_and_stop: bool,
    completion_limit: bool,
}

impl SamplingSupport {
    fn for_turn(req: &ChatRequest, endpoint: &OpenAiEndpoint) -> Self {
        let family = model_family(&req.model);
        let effort_none = matches!(req.reasoning_effort, Some(ReasoningEffort::None));
        let openai_reasoning = family == ModelFamily::OpenAiReasoning;
        Self {
            temperature: family == ModelFamily::Classic || (openai_reasoning && effort_none),
            top_p: !openai_reasoning || effort_none,
            penalties_and_stop: !openai_reasoning,
            completion_limit: family != ModelFamily::Classic
                || endpoint.output_limit == OutputLimit::MaxCompletionTokens,
        }
    }
}

pub(crate) fn is_o_series(id: &str) -> bool {
    for family in ["o1", "o3", "o4"] {
        if id == family || id.starts_with(&format!("{family}-")) {
            return true;
        }
    }
    false
}

pub(crate) fn build_body_with_attachments(
    req: &ChatRequest,
    include_model_as: &str,
) -> serde_json::Value {
    build_body_tuned(req, include_model_as, &ProviderExtras::default())
}

pub(crate) fn build_body_tuned(
    req: &ChatRequest,
    include_model_as: &str,
    extras: &ProviderExtras,
) -> serde_json::Value {
    const GENERIC: OpenAiEndpoint = OpenAiEndpoint {
        reasoning_history_field: None,
        default_api_root: None,
        vendor_suffixes: &[],
        output_limit: OutputLimit::MaxTokens,
    };
    build_endpoint_body(req, include_model_as, extras, &GENERIC)
}

pub(crate) fn build_endpoint_body(
    req: &ChatRequest,
    include_model_as: &str,
    extras: &ProviderExtras,
    endpoint: &OpenAiEndpoint,
) -> serde_json::Value {
    use super::openai_body::{OpenAiChatBody, StreamOptions, chat_message, chat_tools};
    let reasoning = req
        .reasoning_model
        .unwrap_or_else(|| is_reasoning_model(&req.model));
    let support = SamplingSupport::for_turn(req, endpoint);
    let body = OpenAiChatBody {
        model: (!include_model_as.is_empty()).then_some(include_model_as),
        messages: req
            .messages
            .iter()
            .map(|m| chat_message(m, !m.attachments.is_empty(), &m.attachments))
            .collect(),
        stream: true,
        stream_options: StreamOptions {
            include_usage: true,
        },
        temperature: req.temperature.filter(|_| support.temperature),
        top_p: req.top_p.filter(|_| support.top_p),
        max_tokens: req.max_tokens.filter(|_| !support.completion_limit),
        max_completion_tokens: req.max_tokens.filter(|_| support.completion_limit),
        store: req.store.unwrap_or(false),
        reasoning_effort: req
            .reasoning_effort
            .filter(|_| reasoning)
            .map(|effort| effort.as_str()),
        response_format: req.response_format.as_ref(),
        stop: req.stop.as_ref().filter(|_| support.penalties_and_stop),
        presence_penalty: req.presence_penalty.filter(|_| support.penalties_and_stop),
        frequency_penalty: req.frequency_penalty.filter(|_| support.penalties_and_stop),
        seed: req.seed,
        tools: chat_tools(req),
        tool_choice: req.tool_choice.as_ref(),
        service_tier: extras.service_tier.map(|tier| tier.as_str()),
        safe_prompt: extras.safe_prompt,
    };
    let mut body = serde_json::to_value(body).unwrap_or(serde_json::Value::Null);
    if let Some(field) = endpoint.reasoning_history_field
        && let Some(messages) = body
            .get_mut("messages")
            .and_then(serde_json::Value::as_array_mut)
    {
        for (wire, source) in messages.iter_mut().zip(&req.messages) {
            if source.role == super::MessageRole::Assistant
                && let Some(reasoning) = source.reasoning.as_ref()
            {
                wire[field] = serde_json::Value::String(reasoning.as_str().to_owned());
            }
        }
    }
    body
}

#[cfg(test)]
#[path = "openai_billing_tests.rs"]
mod billing_tests;

#[cfg(test)]
#[path = "openai_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "openai_sampling_tests.rs"]
mod sampling_tests;

#[cfg(test)]
#[path = "openai_reasoning_http_tests.rs"]
mod reasoning_http_tests;
