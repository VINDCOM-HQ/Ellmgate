use async_trait::async_trait;
use futures::stream::BoxStream;
use secrecy::ExposeSecret;
use serde::Deserialize;
use serde_json::{Map, Value, json};

use gateway_core::request_options::{ResponseFormat, ToolChoice, ToolChoiceMode};

use super::common::{
    CONNECT_TIMEOUT, EgressPolicy, POOL_IDLE, REQUEST_TIMEOUT, http_client, json_body,
    map_send_error, validate_base_url,
};
use super::openai::OpenAiProvider;
use super::openai_endpoints::OLLAMA;
use super::upstream_error::{ErrorDialect, rejection};
use super::{
    AttachmentKind, ChatEvent, ChatMessage, ChatProvider, ChatRequest, Credential, Embedding,
    EmbeddingsRequest, EmbeddingsResponse, MessageRole, OllamaTransport, ProviderError,
    ProviderExtras, ReasoningEffort, tool_call_input,
};

#[path = "ollama_stream.rs"]
mod stream;
use stream::stream_native;

pub(super) struct OllamaProvider {
    compatible: OpenAiProvider,
    http: reqwest::Client,
}

impl OllamaProvider {
    pub(super) fn new(compatible: OpenAiProvider) -> Result<Self, reqwest::Error> {
        Ok(Self {
            compatible,
            http: http_client()?,
        })
    }

    fn http(&self, creds: &Credential) -> Result<reqwest::Client, ProviderError> {
        let Some(pem) = &creds.ollama.ca_pem else {
            return Ok(self.http.clone());
        };
        ollama_https_root(creds)?;
        let roots = crate::outbound::ExtraRoots::parse_scoped_ca(pem)
            .map_err(|_| ProviderError::NotConfigured("invalid Ollama private CA bundle"))?;
        crate::outbound::current()
            .client_builder_with_roots(&roots)
            .https_only(true)
            .timeout(REQUEST_TIMEOUT)
            .connect_timeout(CONNECT_TIMEOUT)
            .pool_idle_timeout(POOL_IDLE)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|_| ProviderError::NotConfigured("invalid Ollama private CA client"))
    }

    async fn native_request(
        &self,
        creds: &Credential,
        method: &str,
        body: Value,
    ) -> Result<reqwest::Response, ProviderError> {
        let root = ollama_https_root(creds)?;
        validate_base_url(&root, &EgressPolicy::for_adapter(&[])).await?;
        if creds.expose().expose_secret().trim().is_empty() {
            return Err(ProviderError::NotConfigured("Ollama bearer token required"));
        }
        let response = self
            .http(creds)?
            .post(format!("{root}/api/{method}"))
            .bearer_auth(creds.expose().expose_secret())
            .headers(crate::trace_context::outbound_headers())
            .json(&body)
            .send()
            .await
            .map_err(map_send_error)?;
        if !response.status().is_success() {
            return Err(rejection("ollama", ErrorDialect::Ollama, response).await);
        }
        Ok(response)
    }
}

pub(crate) async fn check_connection(creds: &Credential, model: &str) -> Result<(), ProviderError> {
    let compatible = OpenAiProvider::for_endpoint(OLLAMA).map_err(map_send_error)?;
    let adapter = OllamaProvider::new(compatible).map_err(map_send_error)?;
    if creds.ollama.transport == OllamaTransport::Native {
        let response = adapter
            .native_request(creds, "show", json!({ "model": model }))
            .await?;
        return verify_metadata(response, None).await;
    }
    let root = adapter.compatible.resolve_root(creds).await?;
    let mut url = url::Url::parse(&root)
        .map_err(|_| ProviderError::NotConfigured("invalid Ollama base URL"))?;
    url.path_segments_mut()
        .map_err(|_| ProviderError::NotConfigured("invalid Ollama model path"))?
        .pop_if_empty()
        .push("models")
        .push(model);
    let response = adapter
        .http(creds)?
        .get(url)
        .bearer_auth(creds.expose().expose_secret())
        .send()
        .await
        .map_err(map_send_error)?;
    if !response.status().is_success() {
        return Err(rejection("ollama", ErrorDialect::OpenAi, response).await);
    }
    verify_metadata(response, Some(model)).await
}

async fn verify_metadata(
    mut response: reqwest::Response,
    compatibility_model: Option<&str>,
) -> Result<(), ProviderError> {
    const MAX_METADATA_BYTES: usize = 512 * 1024;
    let invalid = || ProviderError::Upstream(super::UpstreamFault::UnreadableReply);
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(map_send_error)? {
        if body.len().saturating_add(chunk.len()) > MAX_METADATA_BYTES {
            return Err(invalid());
        }
        body.extend_from_slice(&chunk);
    }
    let model: Value = serde_json::from_slice(&body).map_err(|_| invalid())?;
    let valid = match compatibility_model {
        Some(expected) => model["id"].as_str() == Some(expected),
        None => model["details"].is_object() || model["model_info"].is_object(),
    };
    if valid { Ok(()) } else { Err(invalid()) }
}

fn ollama_https_root(creds: &Credential) -> Result<String, ProviderError> {
    let base = creds
        .base_url
        .as_deref()
        .ok_or(ProviderError::NotConfigured("Ollama base URL required"))?;
    let parsed = url::Url::parse(base)
        .map_err(|_| ProviderError::NotConfigured("invalid Ollama base URL"))?;
    if parsed.scheme() != "https"
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
    {
        return Err(ProviderError::NotConfigured(
            "Ollama requires an HTTPS base URL without credentials, a query, or a fragment",
        ));
    }
    let base = parsed.as_str().trim_end_matches('/');
    Ok(base.strip_suffix("/v1").unwrap_or(base).to_owned())
}

#[async_trait]
impl ChatProvider for OllamaProvider {
    fn supports_client_tool_batches(&self) -> bool {
        self.compatible.supports_client_tool_batches()
    }

    fn supports_reasoning_history(&self) -> bool {
        self.compatible.supports_reasoning_history()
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
        if creds.ollama.transport == OllamaTransport::Native {
            let body = native_body(&req, &extras, creds.ollama.context_tokens)?;
            let response = self.native_request(creds, "chat", body).await?;
            return Ok(stream_native(response));
        }
        if creds.ollama.ca_pem.is_some() {
            return self
                .compatible
                .with_http(self.http(creds)?)
                .chat_stream_tuned(creds, req, extras)
                .await;
        }
        self.compatible.chat_stream_tuned(creds, req, extras).await
    }

    async fn embeddings(
        &self,
        creds: &Credential,
        req: EmbeddingsRequest,
    ) -> Result<EmbeddingsResponse, ProviderError> {
        if creds.ollama.transport == OllamaTransport::Native {
            let mut body = json!({ "model": req.model, "input": req.input, "truncate": false });
            if let Some(dimensions) = req.dimensions {
                body["dimensions"] = json!(dimensions);
            }
            if let Some(context) = validated_context(creds.ollama.context_tokens)? {
                body["options"] = json!({ "num_ctx": context });
            }
            let response = self.native_request(creds, "embed", body).await?;
            let output: NativeEmbeddings = json_body(response).await?;
            return Ok(EmbeddingsResponse {
                embeddings: output
                    .embeddings
                    .into_iter()
                    .enumerate()
                    .map(|(index, vector)| Embedding { index, vector })
                    .collect(),
                prompt_tokens: output.prompt_eval_count,
            });
        }
        if creds.ollama.ca_pem.is_some() {
            return self
                .compatible
                .with_http(self.http(creds)?)
                .embeddings(creds, req)
                .await;
        }
        self.compatible.embeddings(creds, req).await
    }
}

#[derive(Deserialize)]
struct NativeEmbeddings {
    embeddings: Vec<Vec<f32>>,
    #[serde(default)]
    prompt_eval_count: u32,
}

fn validated_context(context: Option<u32>) -> Result<Option<u32>, ProviderError> {
    if context.is_some_and(|value| !(1..=262144).contains(&value)) {
        return Err(ProviderError::NotConfigured(
            "invalid Ollama context window",
        ));
    }
    Ok(context)
}

fn native_body(
    request: &ChatRequest,
    extras: &ProviderExtras,
    context: Option<u32>,
) -> Result<Value, ProviderError> {
    let mut tool_names = std::collections::HashMap::new();
    let messages = request
        .messages
        .iter()
        .map(|message| native_message(message, &mut tool_names))
        .collect::<Result<Vec<_>, _>>()?;
    let mut body = json!({
        "model": request.model,
        "messages": messages,
        "stream": true,
        "truncate": false,
        "shift": false,
    });
    match &request.tool_choice {
        Some(ToolChoice::Mode(ToolChoiceMode::Required) | ToolChoice::Function(_)) => {
            return Err(ProviderError::BadRequest(
                "native Ollama does not support forced tool choice".into(),
            ));
        }
        Some(ToolChoice::Mode(ToolChoiceMode::None)) => {}
        _ => {
            if let Some(tools) = &request.tools {
                body["tools"] = json!(tools);
            }
        }
    }
    if let Some(effort) = request.reasoning_effort {
        body["think"] = json!(effort != ReasoningEffort::None);
    }
    match &request.response_format {
        Some(ResponseFormat::JsonObject {}) => body["format"] = json!("json"),
        Some(ResponseFormat::JsonSchema { json_schema }) => {
            let schema = json_schema.schema.as_ref().ok_or_else(|| {
                ProviderError::BadRequest("native Ollama requires a JSON schema".into())
            })?;
            body["format"] = json!(schema);
        }
        _ => {}
    }
    let options = [
        (
            "num_ctx",
            validated_context(context)?.map(|value| json!(value)),
        ),
        ("num_predict", request.max_tokens.map(|value| json!(value))),
        ("temperature", request.temperature.map(|value| json!(value))),
        ("top_p", request.top_p.map(|value| json!(value))),
        ("top_k", extras.top_k.map(|value| json!(value))),
        (
            "stop",
            request.stop.as_ref().map(|value| json!(value.sequences())),
        ),
        (
            "presence_penalty",
            request.presence_penalty.map(|value| json!(value)),
        ),
        (
            "frequency_penalty",
            request.frequency_penalty.map(|value| json!(value)),
        ),
        ("seed", request.seed.map(|value| json!(value))),
    ]
    .into_iter()
    .filter_map(|(name, value)| value.map(|value| (name.to_owned(), value)))
    .collect::<Map<_, _>>();
    if !options.is_empty() {
        body["options"] = Value::Object(options);
    }
    Ok(body)
}

fn native_message(
    message: &ChatMessage,
    tool_names: &mut std::collections::HashMap<String, String>,
) -> Result<Value, ProviderError> {
    let mut value = json!({ "role": message.role, "content": message.content });
    if let Some(thinking) = &message.reasoning {
        value["thinking"] = json!(thinking.as_str());
    }
    if let Some(calls) = &message.tool_calls {
        let calls = calls
            .iter()
            .map(|call| {
                let arguments = tool_call_input(&call.function.arguments)?;
                tool_names.insert(call.id.clone(), call.function.name.clone());
                Ok(json!({ "function": { "name": call.function.name, "arguments": arguments } }))
            })
            .collect::<Result<Vec<_>, ProviderError>>()?;
        value["tool_calls"] = json!(calls);
    }
    if message.role == MessageRole::Tool {
        let tool_name = message
            .tool_call_id
            .as_ref()
            .and_then(|id| tool_names.get(id))
            .ok_or_else(|| {
                ProviderError::BadRequest("Ollama tool result is missing its tool call".into())
            })?;
        value["tool_name"] = json!(tool_name);
    }
    if !message.attachments.is_empty() {
        use base64::Engine;
        let images = message
            .attachments
            .iter()
            .map(|attachment| {
                if !matches!(attachment.kind, AttachmentKind::Image) {
                    return Err(ProviderError::BadRequest(
                        "native Ollama only accepts image attachments".into(),
                    ));
                }
                Ok(base64::engine::general_purpose::STANDARD.encode(&attachment.data))
            })
            .collect::<Result<Vec<_>, ProviderError>>()?;
        value["images"] = json!(images);
    }
    Ok(value)
}

#[cfg(test)]
#[path = "ollama_tests.rs"]
mod tests;
