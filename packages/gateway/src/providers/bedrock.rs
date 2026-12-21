use std::collections::HashMap;

use async_trait::async_trait;
use aws_config::{BehaviorVersion, Region};
use aws_credential_types::{Credentials as AwsCredentials, Token as AwsToken};
use aws_sdk_bedrockruntime::Client as BedrockClient;
use aws_sdk_bedrockruntime::error::ProvideErrorMetadata;
use aws_sdk_bedrockruntime::operation::RequestId;
use aws_sdk_bedrockruntime::types::{
    CachePointBlock, CachePointType, ContentBlock, ContentBlockDelta, ContentBlockStart,
    ConversationRole, ConverseStreamOutput, DocumentBlock, DocumentFormat, DocumentSource,
    ImageBlock, ImageFormat, ImageSource, InferenceConfiguration, Message as BrMessage,
    ReasoningContentBlockDelta, StopReason, SystemContentBlock, Tool, ToolConfiguration,
    ToolInputSchema, ToolResultBlock, ToolResultContentBlock, ToolSpecification, ToolUseBlock,
};
use aws_smithy_runtime_api::client::auth::http::HTTP_BEARER_AUTH_SCHEME_ID;
use aws_smithy_types::{Blob, Document, Number as SmithyNumber};
use futures::stream::{BoxStream, StreamExt};
use secrecy::ExposeSecret;
use serde::Deserialize;
use serde::de::DeserializeOwned;
use tokio::sync::mpsc;
use tokio_stream::wrappers::ReceiverStream;
use tracing::warn;

use super::upstream_error::{UpstreamError, reported_failure};
use super::{
    Attachment, AttachmentKind, ChatEvent, ChatProvider, ChatRequest, Credential, Embedding,
    EmbeddingsRequest, EmbeddingsResponse, MessageRole, ProviderError, ToolDefinition,
    UpstreamFault,
};

#[path = "bedrock_embeddings.rs"]
mod embeddings;
#[path = "bedrock_models.rs"]
mod models;

use self::embeddings::*;
use self::models::*;

pub struct BedrockProvider;

impl BedrockProvider {
    pub fn new() -> Self {
        Self
    }
}

impl Default for BedrockProvider {
    fn default() -> Self {
        Self::new()
    }
}

#[async_trait]
impl ChatProvider for BedrockProvider {
    fn supports_client_tool_batches(&self) -> bool {
        true
    }

    async fn chat_stream(
        &self,
        creds: &Credential,
        req: ChatRequest,
    ) -> Result<BoxStream<'static, Result<ChatEvent, ProviderError>>, ProviderError> {
        let auth = parse_bedrock_auth(creds.expose().expose_secret())?;

        let region = creds
            .base_url
            .as_deref()
            .ok_or(ProviderError::NotConfigured(
                "bedrock requires base_url set to AWS region",
            ))?
            .to_string();

        if !is_valid_aws_region(&region) {
            return Err(ProviderError::NotConfigured(
                "bedrock base_url must be an AWS region (e.g. us-east-1)",
            ));
        }

        let resolved_model = resolve_bedrock_model_id(&region, &req.model);

        let config = bedrock_sdk_config(auth, region).await?;

        let client = BedrockClient::new(&config);

        let (system, messages) = split_messages(&req)?;

        let supports_cache = bedrock_supports_prompt_cache(&req.model);

        let mut builder = client
            .converse_stream()
            .model_id(&resolved_model)
            .set_messages(Some(with_message_cache_points(messages, supports_cache)));

        if !system.is_empty() {
            let mut system_blocks: Vec<SystemContentBlock> =
                system.into_iter().map(SystemContentBlock::Text).collect();
            if supports_cache && let Some(cp) = cache_point_block() {
                system_blocks.push(SystemContentBlock::CachePoint(cp));
            }
            builder = builder.set_system(Some(system_blocks));
        }

        if let Some(tool_config) = build_tool_config(req.tools.as_deref()) {
            builder = builder.tool_config(tool_config);
        }

        if let Some(inference_config) = build_inference_config(&req) {
            builder = builder.inference_config(inference_config);
        }

        let response = builder.send().await.map_err(|e| {
            let fault = service_fault(&e);
            warn!(
                operation = "converse_stream",
                model = %req.model,
                resolved_model = %resolved_model,
                request_id = e.request_id().unwrap_or_default(),
                aws_error_code = fault
                    .as_ref()
                    .and_then(UpstreamError::code)
                    .unwrap_or_default(),
                "bedrock upstream request failed"
            );
            map_sdk_send_error(&e, fault.as_ref(), "converse_stream")
        })?;

        let mut stream = response.stream;

        let (tx, rx) = mpsc::channel::<Result<ChatEvent, ProviderError>>(16);

        tokio::spawn(async move {
            let mut state = StreamState::default();
            loop {
                match stream.recv().await {
                    Ok(Some(event)) => {
                        for ev in state.handle(event) {
                            if tx.send(ev).await.is_err() {
                                return;
                            }
                        }
                    }
                    Ok(None) => {
                        for ev in state.finish_on_stream_end() {
                            let _ = tx.send(ev).await;
                        }
                        return;
                    }
                    Err(e) => {
                        let reported = UpstreamError::from_service(e.code(), e.message());
                        let _ = tx.send(Err(reported_failure("bedrock", &reported))).await;
                        return;
                    }
                }
            }
        });

        Ok(ReceiverStream::new(rx).boxed())
    }

    async fn embeddings(
        &self,
        creds: &Credential,
        req: EmbeddingsRequest,
    ) -> Result<EmbeddingsResponse, ProviderError> {
        let auth = parse_bedrock_auth(creds.expose().expose_secret())?;

        let region = creds
            .base_url
            .as_deref()
            .ok_or(ProviderError::NotConfigured(
                "bedrock requires base_url set to AWS region",
            ))?
            .to_string();

        if !is_valid_aws_region(&region) {
            return Err(ProviderError::NotConfigured(
                "bedrock base_url must be an AWS region (e.g. us-east-1)",
            ));
        }

        let family = BedrockEmbedFamily::classify(&req.model).ok_or_else(|| {
            ProviderError::BadRequest(format!(
                "embeddings not supported for bedrock model {}",
                req.model
            ))
        })?;

        if family == BedrockEmbedFamily::Titan && titan_inputs_over_cap(req.input.len()) {
            return Err(ProviderError::BadRequest(format!(
                "titan embeddings accept at most {MAX_TITAN_EMBED_INPUTS} inputs per request \
                 (got {}); split the batch",
                req.input.len()
            )));
        }

        let resolved_model = resolve_bedrock_model_id(&region, &req.model);

        let config = bedrock_sdk_config(auth, region).await?;

        let client = BedrockClient::new(&config);

        match family {
            BedrockEmbedFamily::Titan => {
                let mut embeddings = Vec::with_capacity(req.input.len());
                let mut prompt_tokens = 0u32;
                for (index, text) in req.input.iter().enumerate() {
                    let body = build_titan_embed_body(text, req.dimensions);
                    let reply: TitanEmbedReply =
                        invoke_embed(&client, &resolved_model, &body).await?;
                    let (vector, tokens) = parse_titan_embed_response(reply);
                    prompt_tokens = prompt_tokens.saturating_add(tokens);
                    embeddings.push(Embedding { index, vector });
                }
                Ok(EmbeddingsResponse {
                    embeddings,
                    prompt_tokens,
                })
            }
            BedrockEmbedFamily::Cohere => {
                let body = build_cohere_embed_body(&req.input);
                let reply: CohereEmbedReply = invoke_embed(&client, &resolved_model, &body).await?;
                Ok(parse_cohere_embed_response(reply))
            }
        }
    }
}

fn reached_provider(error: &(dyn std::error::Error + 'static)) -> bool {
    let mut source = Some(error);
    while let Some(cause) = source {
        if cause.is::<hyper::Error>() {
            return true;
        }
        source = cause.source();
    }
    false
}

fn map_sdk_send_error<E, R>(
    error: &aws_smithy_runtime_api::client::result::SdkError<E, R>,
    fault: Option<&UpstreamError>,
    operation: &str,
) -> ProviderError {
    use aws_smithy_runtime_api::client::result::SdkError;
    match error {
        SdkError::ConstructionFailure(_) => {
            warn!(operation, "bedrock request could not be built");
            ProviderError::Upstream(UpstreamFault::RequestNotBuilt)
        }
        SdkError::DispatchFailure(failure) => match failure.as_connector_error() {
            Some(connector) if connector.is_timeout() => ProviderError::Timeout,
            Some(connector) if reached_provider(connector) => ProviderError::Interrupted,
            _ => ProviderError::Unavailable,
        },
        SdkError::TimeoutError(_) => ProviderError::Timeout,
        SdkError::ResponseError(_) => ProviderError::Interrupted,
        _ => reported_failure("bedrock", fault.unwrap_or(&UpstreamError::default())),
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
    completion_tokens: u32,
    cache_read_tokens: u32,
    cache_write_tokens: u32,
    usage_sent: bool,
    finish_reason: Option<String>,
    tool_blocks: HashMap<i32, ToolAccum>,
    indexes: std::collections::HashSet<i32>,
    limits: crate::client_tools::Limits,
}

impl StreamState {
    fn handle(&mut self, event: ConverseStreamOutput) -> Vec<Result<ChatEvent, ProviderError>> {
        match event {
            ConverseStreamOutput::ContentBlockStart(start) => {
                if let Some(ContentBlockStart::ToolUse(tu)) = start.start() {
                    if start.content_block_index() < 0
                        || !self.indexes.insert(start.content_block_index())
                        || !self.limits.begin()
                        || !self.limits.charge(tu.tool_use_id().len() + tu.name().len())
                        || tu.tool_use_id().len() > 256
                        || tu.name().len() > 128
                        || self.finish_reason.is_some()
                    {
                        return vec![Err(crate::client_tools::invalid_call())];
                    }
                    self.tool_blocks.insert(
                        start.content_block_index(),
                        ToolAccum {
                            id: tu.tool_use_id().to_string(),
                            name: tu.name().to_string(),
                            json: String::new(),
                        },
                    );
                }
                Vec::new()
            }
            ConverseStreamOutput::ContentBlockDelta(d) => {
                let idx = d.content_block_index();
                match d.delta {
                    Some(ContentBlockDelta::Text(t)) if !t.is_empty() => {
                        vec![Ok(ChatEvent::Delta(t))]
                    }
                    Some(ContentBlockDelta::ToolUse(tu)) => {
                        let Some(acc) = self.tool_blocks.get_mut(&idx) else {
                            return vec![Err(crate::client_tools::invalid_call())];
                        };
                        if !self.limits.charge(tu.input().len())
                            || acc.json.len() + tu.input().len()
                                > crate::client_tools::MAX_ARGUMENTS
                        {
                            return vec![Err(crate::client_tools::invalid_call())];
                        }
                        acc.json.push_str(tu.input());
                        Vec::new()
                    }
                    Some(ContentBlockDelta::ReasoningContent(rc)) => match rc {
                        ReasoningContentBlockDelta::Text(thinking) if !thinking.is_empty() => {
                            vec![Ok(ChatEvent::Reasoning { thinking })]
                        }
                        _ => Vec::new(),
                    },
                    _ => Vec::new(),
                }
            }
            ConverseStreamOutput::ContentBlockStop(stop) => {
                match self.tool_blocks.remove(&stop.content_block_index()) {
                    Some(acc) => vec![Ok(ChatEvent::ToolCall {
                        id: acc.id,
                        name: acc.name,
                        arguments: if acc.json.is_empty() {
                            "{}".into()
                        } else {
                            acc.json
                        },
                    })],
                    None => Vec::new(),
                }
            }
            ConverseStreamOutput::Metadata(m) => {
                if let Some(usage) = m.usage {
                    self.prompt_tokens = usage.input_tokens.max(0) as u32;
                    self.completion_tokens = usage.output_tokens.max(0) as u32;
                    self.cache_read_tokens =
                        usage.cache_read_input_tokens.unwrap_or(0).max(0) as u32;
                    self.cache_write_tokens =
                        usage.cache_write_input_tokens.unwrap_or(0).max(0) as u32;
                    self.usage_sent = true;
                    vec![Ok(self.usage_event())]
                } else {
                    Vec::new()
                }
            }
            ConverseStreamOutput::MessageStop(stop) => {
                if self.finish_reason.is_some() || !self.tool_blocks.is_empty() {
                    return vec![Err(crate::client_tools::invalid_call())];
                }
                self.finish_reason = Some(map_stop_reason(stop.stop_reason()));
                Vec::new()
            }
            _ => Vec::new(),
        }
    }

    fn finish_on_stream_end(&mut self) -> Vec<Result<ChatEvent, ProviderError>> {
        if self.limits.started()
            && (self.finish_reason.as_deref() != Some("tool_calls") || !self.tool_blocks.is_empty())
        {
            return vec![Err(crate::client_tools::invalid_call())];
        }
        let mut out = Vec::new();
        if !self.usage_sent {
            out.push(Ok(self.usage_event()));
        }
        out.push(Ok(ChatEvent::Done {
            finish_reason: self.finish_reason.clone().unwrap_or_else(|| "stop".into()),
        }));
        out
    }

    fn usage_event(&self) -> ChatEvent {
        let some_if_nonzero = |n: u32| (n != 0).then_some(n);
        ChatEvent::Usage {
            prompt_tokens: self.prompt_tokens + self.cache_read_tokens,
            completion_tokens: self.completion_tokens,
            reasoning_tokens: None,
            cache_read_tokens: some_if_nonzero(self.cache_read_tokens),
            cache_write_tokens: some_if_nonzero(self.cache_write_tokens),
        }
    }
}

fn map_stop_reason(reason: &StopReason) -> String {
    match reason {
        StopReason::ToolUse => "tool_calls",
        StopReason::MaxTokens => "length",
        StopReason::GuardrailIntervened | StopReason::ContentFiltered => "content_filter",
        _ => "stop",
    }
    .to_string()
}

pub(crate) fn build_inference_config(req: &ChatRequest) -> Option<InferenceConfiguration> {
    let stop_sequences = req
        .stop
        .as_ref()
        .map(gateway_core::request_options::StopSequences::sequences)
        .filter(|sequences| !sequences.is_empty());
    if req.temperature.is_none()
        && req.max_tokens.is_none()
        && req.top_p.is_none()
        && stop_sequences.is_none()
    {
        return None;
    }
    let max_tokens = req.max_tokens.map(|m| i32::try_from(m).unwrap_or(i32::MAX));
    Some(
        InferenceConfiguration::builder()
            .set_temperature(req.temperature)
            .set_max_tokens(max_tokens)
            .set_top_p(req.top_p)
            .set_stop_sequences(stop_sequences)
            .build(),
    )
}

fn bedrock_supports_prompt_cache(model: &str) -> bool {
    model.contains("anthropic.") || model.contains("claude")
}

fn cache_point_block() -> Option<CachePointBlock> {
    CachePointBlock::builder()
        .r#type(CachePointType::Default)
        .build()
        .ok()
}

fn with_message_cache_points(mut messages: Vec<BrMessage>, supports_cache: bool) -> Vec<BrMessage> {
    if !supports_cache {
        return messages;
    }
    let n = messages.len();
    for msg in messages.iter_mut().skip(n.saturating_sub(2)) {
        if let Some(cp) = cache_point_block() {
            let mut blocks: Vec<ContentBlock> = msg.content().to_vec();
            blocks.push(ContentBlock::CachePoint(cp));
            if let Ok(rebuilt) = BrMessage::builder()
                .role(msg.role().clone())
                .set_content(Some(blocks))
                .build()
            {
                *msg = rebuilt;
            }
        }
    }
    messages
}

fn build_tool_config(tools: Option<&[ToolDefinition]>) -> Option<ToolConfiguration> {
    let tools = tools?;
    if tools.is_empty() {
        return None;
    }

    let specs: Vec<Tool> = tools
        .iter()
        .filter_map(|t| {
            let mut spec = ToolSpecification::builder()
                .name(&t.function.name)
                .input_schema(ToolInputSchema::Json(json_to_document(
                    &t.function.parameters,
                )));
            if let Some(desc) = &t.function.description {
                spec = spec.description(desc);
            }
            spec.build().ok().map(Tool::ToolSpec)
        })
        .collect();

    if specs.is_empty() {
        return None;
    }

    ToolConfiguration::builder()
        .set_tools(Some(specs))
        .build()
        .ok()
}

fn json_to_document(value: &serde_json::Value) -> Document {
    match value {
        serde_json::Value::Null => Document::Null,
        serde_json::Value::Bool(b) => Document::Bool(*b),
        serde_json::Value::Number(n) => {
            if let Some(u) = n.as_u64() {
                Document::Number(SmithyNumber::PosInt(u))
            } else if let Some(i) = n.as_i64() {
                Document::Number(SmithyNumber::NegInt(i))
            } else {
                Document::Number(SmithyNumber::Float(n.as_f64().unwrap_or(0.0)))
            }
        }
        serde_json::Value::String(s) => Document::String(s.clone()),
        serde_json::Value::Array(arr) => {
            Document::Array(arr.iter().map(json_to_document).collect())
        }
        serde_json::Value::Object(map) => Document::Object(
            map.iter()
                .map(|(k, v)| (k.clone(), json_to_document(v)))
                .collect(),
        ),
    }
}

fn split_messages(req: &ChatRequest) -> Result<(Vec<String>, Vec<BrMessage>), ProviderError> {
    let mut system = Vec::new();
    let mut non_system_idx: Vec<usize> = Vec::new();
    for (i, m) in req.messages.iter().enumerate() {
        match m.role {
            MessageRole::System => system.push(m.content.clone()),
            _ => non_system_idx.push(i),
        }
    }

    let mut messages = Vec::new();
    for src_idx in non_system_idx {
        let m = &req.messages[src_idx];

        let blocks: Vec<ContentBlock> = match m.role {
            MessageRole::Tool => {
                let tool_use_id = m.tool_call_id.clone().unwrap_or_default();
                match ToolResultBlock::builder()
                    .tool_use_id(tool_use_id)
                    .content(ToolResultContentBlock::Text(m.content.clone()))
                    .build()
                {
                    Ok(tr) => vec![ContentBlock::ToolResult(tr)],
                    Err(_) => continue,
                }
            }
            MessageRole::Assistant if m.tool_calls.as_ref().is_some_and(|c| !c.is_empty()) => {
                let mut blocks: Vec<ContentBlock> = Vec::new();
                if !m.content.is_empty() {
                    blocks.push(ContentBlock::Text(m.content.clone()));
                }
                if let Some(calls) = &m.tool_calls {
                    for call in calls {
                        let input_value = serde_json::Value::Object(super::tool_call_input(
                            &call.function.arguments,
                        )?);
                        if let Ok(tu) = ToolUseBlock::builder()
                            .tool_use_id(&call.id)
                            .name(&call.function.name)
                            .input(json_to_document(&input_value))
                            .build()
                        {
                            blocks.push(ContentBlock::ToolUse(tu));
                        }
                    }
                }
                blocks
            }
            _ => {
                let mut blocks: Vec<ContentBlock> = Vec::new();
                if !m.content.is_empty() {
                    blocks.push(ContentBlock::Text(m.content.clone()));
                }
                for att in &m.attachments {
                    if let Some(b) = bedrock_attachment_block(att) {
                        blocks.push(b);
                    }
                }
                if blocks.is_empty() {
                    blocks.push(ContentBlock::Text(m.content.clone()));
                }
                blocks
            }
        };

        if blocks.is_empty() {
            continue;
        }

        let role = if m.role == MessageRole::Assistant {
            ConversationRole::Assistant
        } else {
            ConversationRole::User
        };

        let mut builder = BrMessage::builder().role(role);
        for b in blocks {
            builder = builder.content(b);
        }
        if let Ok(msg) = builder.build() {
            messages.push(msg);
        }
    }
    Ok((system, messages))
}

fn bedrock_attachment_block(att: &Attachment) -> Option<ContentBlock> {
    match att.kind {
        AttachmentKind::Image => {
            let fmt = image_format_from_mime(&att.mime_type)?;
            let source = ImageSource::Bytes(Blob::new(att.data.clone()));
            let image = ImageBlock::builder()
                .format(fmt)
                .source(source)
                .build()
                .ok()?;
            Some(ContentBlock::Image(image))
        }
        AttachmentKind::Pdf => {
            let source = DocumentSource::Bytes(Blob::new(att.data.clone()));
            let name = sanitize_doc_name(&att.filename);
            let doc = DocumentBlock::builder()
                .format(DocumentFormat::Pdf)
                .name(name)
                .source(source)
                .build()
                .ok()?;
            Some(ContentBlock::Document(doc))
        }
    }
}

fn image_format_from_mime(mime: &str) -> Option<ImageFormat> {
    match mime.to_ascii_lowercase().as_str() {
        "image/png" => Some(ImageFormat::Png),
        "image/jpeg" | "image/jpg" => Some(ImageFormat::Jpeg),
        "image/gif" => Some(ImageFormat::Gif),
        "image/webp" => Some(ImageFormat::Webp),
        _ => None,
    }
}

fn sanitize_doc_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if cleaned.is_empty() {
        "document".into()
    } else {
        cleaned
    }
}

#[derive(Deserialize)]
struct AwsCredentialJson {
    access_key_id: String,
    secret_access_key: String,
    #[serde(default)]
    session_token: Option<String>,
}

enum BedrockAuth {
    SigV4(AwsCredentialJson),
    ApiKey(String),
}

fn parse_bedrock_auth(secret: &str) -> Result<BedrockAuth, ProviderError> {
    let trimmed = secret.trim();
    if trimmed.starts_with('{') {
        return serde_json::from_str::<AwsCredentialJson>(trimmed)
            .map(BedrockAuth::SigV4)
            .map_err(|_| {
                ProviderError::NotConfigured(
                    "bedrock JSON credential must contain access_key_id/secret_access_key",
                )
            });
    }
    if trimmed.is_empty() {
        return Err(ProviderError::NotConfigured("bedrock credential is empty"));
    }
    Ok(BedrockAuth::ApiKey(trimmed.to_string()))
}

fn service_fault<E: ProvideErrorMetadata, R>(
    err: &aws_smithy_runtime_api::client::result::SdkError<E, R>,
) -> Option<UpstreamError> {
    err.as_service_error()
        .map(|service| UpstreamError::from_service(service.code(), service.message()))
}

async fn bedrock_sdk_config(
    auth: BedrockAuth,
    region: String,
) -> Result<aws_config::SdkConfig, ProviderError> {
    let http_client = crate::outbound::current()
        .aws_http_client()
        .map_err(|error| {
            tracing::error!(%error, "bedrock could not use the outbound proxy and trust settings");
            ProviderError::Unavailable
        })?;
    let loader = aws_config::defaults(BehaviorVersion::latest())
        .region(Region::new(region))
        .http_client(http_client);
    match auth {
        BedrockAuth::SigV4(parsed) => {
            let aws_creds = AwsCredentials::new(
                parsed.access_key_id,
                parsed.secret_access_key,
                parsed.session_token,
                None,
                "ellmgate-gateway",
            );
            Ok(loader.credentials_provider(aws_creds).load().await)
        }
        BedrockAuth::ApiKey(token) => Ok(loader
            .token_provider(AwsToken::new(token, None))
            .auth_scheme_preference([HTTP_BEARER_AUTH_SCHEME_ID])
            .load()
            .await),
    }
}

#[cfg(test)]
#[path = "bedrock_billing_tests.rs"]
mod billing_tests;

#[cfg(test)]
#[path = "bedrock_tests.rs"]
mod tests;
