use std::collections::HashMap;
use std::sync::Arc;

use async_trait::async_trait;
use futures::stream::BoxStream;
use secrecy::SecretString;
use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum CredentialAuthType {
    #[default]
    ApiKey,
    DeviceCode,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum OllamaTransport {
    #[default]
    OpenaiCompatible,
    Native,
}

#[derive(Clone, Default)]
pub struct OllamaConnection {
    pub transport: OllamaTransport,
    pub context_tokens: Option<u32>,
    pub ca_pem: Option<String>,
}

#[derive(Clone)]
pub struct Credential {
    key: SecretString,
    pub base_url: Option<String>,
    pub api_version: Option<String>,
    pub auth_type: CredentialAuthType,
    pub ollama: OllamaConnection,
}

impl Credential {
    pub fn new(key: SecretString) -> Self {
        Self {
            key,
            base_url: None,
            api_version: None,
            auth_type: CredentialAuthType::default(),
            ollama: OllamaConnection::default(),
        }
    }

    pub fn with_base_url(mut self, url: impl Into<String>) -> Self {
        self.base_url = Some(url.into());
        self
    }

    pub fn with_api_version(mut self, api_version: impl Into<String>) -> Self {
        self.api_version = Some(api_version.into());
        self
    }

    pub fn with_auth_type(mut self, auth_type: CredentialAuthType) -> Self {
        self.auth_type = auth_type;
        self
    }

    pub fn expose(&self) -> &SecretString {
        &self.key
    }
}

impl std::fmt::Debug for Credential {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Credential")
            .field("key", &"[redacted]")
            .field("base_url", &self.base_url)
            .field("auth_type", &self.auth_type)
            .finish()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ReasoningEffort {
    None,
    Minimal,
    Low,
    Medium,
    High,
    XHigh,
}

impl ReasoningEffort {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Minimal => "minimal",
            Self::Low => "low",
            Self::Medium => "medium",
            Self::High => "high",
            Self::XHigh => "xhigh",
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct ChatRequest {
    pub model: String,
    pub messages: Vec<ChatMessage>,
    pub temperature: Option<f32>,
    pub max_tokens: Option<u32>,
    pub top_p: Option<f32>,
    pub tools: Option<Vec<ToolDefinition>>,
    pub tool_choice: Option<crate::request_options::ToolChoice>,
    pub store: Option<bool>,
    pub reasoning_effort: Option<ReasoningEffort>,
    pub reasoning_model: Option<bool>,
    pub thinking_budget: Option<u32>,
    pub response_format: Option<crate::request_options::ResponseFormat>,
    pub stop: Option<crate::request_options::StopSequences>,
    pub presence_penalty: Option<f32>,
    pub frequency_penalty: Option<f32>,
    pub seed: Option<i64>,
}

impl ChatRequest {
    pub fn attachments(&self) -> impl Iterator<Item = &Attachment> {
        self.messages
            .iter()
            .flat_map(|message| message.attachments.iter())
    }

    #[must_use]
    pub fn has_attachments(&self) -> bool {
        self.attachments().next().is_some()
    }
}

#[derive(Clone)]
pub struct Attachment {
    pub filename: String,
    pub mime_type: String,
    pub data: Vec<u8>,
    pub kind: AttachmentKind,
}

impl std::fmt::Debug for Attachment {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Attachment")
            .field("filename", &self.filename)
            .field("mime_type", &self.mime_type)
            .field("bytes", &self.data.len())
            .field("kind", &self.kind)
            .finish()
    }
}

impl Drop for Attachment {
    fn drop(&mut self) {
        use zeroize::Zeroize;
        self.data.zeroize();
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AttachmentKind {
    Image,
    Pdf,
}

impl Attachment {
    pub const INERT_RASTER_MIME: &'static [&'static str] = &[
        "image/png",
        "image/jpeg",
        "image/jpg",
        "image/gif",
        "image/webp",
    ];

    pub fn is_inert_raster_image(mime: &str) -> bool {
        Self::INERT_RASTER_MIME
            .iter()
            .any(|m| mime.eq_ignore_ascii_case(m))
    }

    pub fn classify(mime: &str) -> Option<AttachmentKind> {
        if Self::is_inert_raster_image(mime) {
            return Some(AttachmentKind::Image);
        }
        if mime.eq_ignore_ascii_case("application/pdf") {
            return Some(AttachmentKind::Pdf);
        }
        None
    }
}

pub const MAX_REASONING_HISTORY_BYTES: usize = 1024 * 1024;

#[derive(Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(try_from = "String")]
pub struct ReasoningHistory(String);

impl std::fmt::Debug for ReasoningHistory {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ReasoningHistory")
            .field("bytes", &self.0.len())
            .finish()
    }
}

impl TryFrom<String> for ReasoningHistory {
    type Error = &'static str;
    fn try_from(value: String) -> Result<Self, Self::Error> {
        if value.len() > MAX_REASONING_HISTORY_BYTES {
            return Err("reasoning history exceeds size limit");
        }
        Ok(Self(value))
    }
}

impl ReasoningHistory {
    pub fn as_str(&self) -> &str {
        &self.0
    }
    pub fn append(&mut self, text: &str) -> bool {
        if self.0.len().saturating_add(text.len()) > MAX_REASONING_HISTORY_BYTES {
            return false;
        }
        self.0.push_str(text);
        true
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatMessage {
    #[serde(skip)]
    pub reasoning: Option<ReasoningHistory>,
    pub role: MessageRole,
    pub content: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_calls: Option<Vec<ToolCall>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_call_id: Option<String>,
    #[serde(skip)]
    pub attachments: Vec<Attachment>,
}

impl ChatMessage {
    pub fn text(role: MessageRole, content: String) -> Self {
        Self {
            reasoning: None,
            role,
            content,
            tool_calls: None,
            tool_call_id: None,
            attachments: Vec::new(),
        }
    }

    #[must_use]
    pub fn without_attachments(self) -> Self {
        Self {
            attachments: Vec::new(),
            ..self
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MessageRole {
    System,
    User,
    Assistant,
    Tool,
}

impl MessageRole {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::System => "system",
            Self::User => "user",
            Self::Assistant => "assistant",
            Self::Tool => "tool",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolDefinition {
    #[serde(rename = "type")]
    pub r#type: String,
    pub function: ToolFunction,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolFunction {
    pub name: String,
    #[serde(default)]
    pub description: Option<String>,
    pub parameters: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolCall {
    pub id: String,
    #[serde(rename = "type")]
    pub r#type: String,
    pub function: ToolCallFunction,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ToolCallFunction {
    pub name: String,
    pub arguments: String,
}

#[derive(Debug, Clone)]
pub enum ChatEvent {
    Delta(String),
    Usage {
        prompt_tokens: u32,
        completion_tokens: u32,
        reasoning_tokens: Option<u32>,
        cache_read_tokens: Option<u32>,
        cache_write_tokens: Option<u32>,
    },
    ToolCall {
        id: String,
        name: String,
        arguments: String,
    },
    ToolCallDelta {
        index: u32,
        id: Option<String>,
        name: Option<String>,
        arguments_delta: Option<String>,
    },
    Reasoning {
        thinking: String,
    },
    RateLimit {
        remaining_tokens: Option<u64>,
        limit_tokens: Option<u64>,
        reset_tokens_ms: Option<u64>,
    },
    Done {
        finish_reason: String,
    },
}

#[derive(Debug, Clone)]
pub struct EmbeddingsRequest {
    pub model: String,
    pub input: Vec<String>,
    pub dimensions: Option<u32>,
}

#[derive(Debug, Clone)]
pub struct Embedding {
    pub index: usize,
    pub vector: Vec<f32>,
}

#[derive(Debug, Clone)]
pub struct EmbeddingsResponse {
    pub embeddings: Vec<Embedding>,
    pub prompt_tokens: u32,
}

#[derive(Debug, Error)]
pub enum ProviderError {
    #[error("provider rejected request")]
    BadRequest(String),
    #[error("provider refused the request")]
    Rejected,
    #[error("provider unauthorized")]
    Unauthorized,
    #[error("provider rate limited")]
    RateLimited(Option<std::time::Duration>),
    #[error("network error, please try again later")]
    Unavailable,
    #[error("network error, please try again later")]
    Interrupted,
    #[error("provider timed out")]
    Timeout,
    #[error("{0}")]
    Upstream(UpstreamFault),
    #[error("stream parse error")]
    Parse(#[from] anyhow::Error),
    #[error("{}", crate::error::CONTEXT_OVERFLOW_MESSAGE)]
    ContextWindowExceeded,
    #[error("provider not configured")]
    NotConfigured(&'static str),
}

impl ProviderError {
    #[must_use]
    pub const fn not_configured_reason(&self) -> Option<&'static str> {
        match self {
            Self::NotConfigured(reason) => Some(*reason),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UpstreamFault {
    UnexpectedStatus(u16),
    ReportedFailure,
    UnreadableReply,
    RequestNotBuilt,
    CredentialNotPrepared,
}

impl UpstreamFault {
    #[must_use]
    pub const fn message(self) -> &'static str {
        match self {
            Self::UnexpectedStatus(_) => "provider answered with an unexpected status",
            Self::ReportedFailure => "provider reported a failure",
            Self::UnreadableReply => "provider reply could not be read",
            Self::RequestNotBuilt => "provider request could not be built",
            Self::CredentialNotPrepared => "provider credential could not be prepared",
        }
    }
}

impl std::fmt::Display for UpstreamFault {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.message())
    }
}

pub const TOOL_CALL_ARGUMENTS_INVALID: &str = "tool call arguments must be a JSON object";

pub fn tool_call_input(
    arguments: &str,
) -> Result<serde_json::Map<String, serde_json::Value>, ProviderError> {
    match serde_json::from_str::<serde_json::Value>(arguments) {
        Ok(serde_json::Value::Object(map)) => Ok(map),
        _ => Err(ProviderError::BadRequest(String::from(
            TOOL_CALL_ARGUMENTS_INVALID,
        ))),
    }
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct ProviderExtras {
    pub top_k: Option<u32>,
    pub service_tier: Option<crate::admin::ServiceTier>,
    pub safety_settings: Option<Vec<crate::admin::GoogleSafetySetting>>,
    pub safe_prompt: Option<bool>,
    pub safety_mode: Option<crate::admin::CohereSafetyMode>,
}

impl ProviderExtras {
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self == &Self::default()
    }
}

#[async_trait]
pub trait ChatProvider: Send + Sync + 'static {
    fn supports_client_tool_batches(&self) -> bool {
        false
    }

    fn supports_reasoning_history(&self) -> bool {
        false
    }

    async fn chat_stream(
        &self,
        creds: &Credential,
        req: ChatRequest,
    ) -> Result<BoxStream<'static, Result<ChatEvent, ProviderError>>, ProviderError>;

    async fn chat_stream_tuned(
        &self,
        creds: &Credential,
        req: ChatRequest,
        extras: ProviderExtras,
    ) -> Result<BoxStream<'static, Result<ChatEvent, ProviderError>>, ProviderError> {
        drop(extras);
        self.chat_stream(creds, req).await
    }

    async fn embeddings(
        &self,
        _creds: &Credential,
        _req: EmbeddingsRequest,
    ) -> Result<EmbeddingsResponse, ProviderError> {
        Err(ProviderError::BadRequest(
            "embeddings not supported for this provider".into(),
        ))
    }
}

pub struct ProviderRegistry {
    by_id: HashMap<&'static str, Arc<dyn ChatProvider>>,
}

impl ProviderRegistry {
    pub fn new() -> Self {
        Self {
            by_id: HashMap::new(),
        }
    }

    pub fn insert(&mut self, id: &'static str, provider: Arc<dyn ChatProvider>) {
        self.by_id.insert(id, provider);
    }

    pub fn insert_many(&mut self, ids: &[&'static str], provider: Arc<dyn ChatProvider>) {
        for id in ids {
            self.by_id.insert(*id, provider.clone());
        }
    }

    pub fn get(&self, id: &str) -> Option<Arc<dyn ChatProvider>> {
        self.by_id.get(id).cloned()
    }

    #[must_use]
    pub fn replacing(
        &self,
        id: &str,
        wrap: impl FnOnce(Arc<dyn ChatProvider>) -> Arc<dyn ChatProvider>,
    ) -> Option<Self> {
        let current = self.by_id.get(id)?.clone();
        let wrapped = wrap(current);
        Some(Self {
            by_id: self
                .by_id
                .iter()
                .map(|(key, provider)| {
                    let kept = if *key == id {
                        wrapped.clone()
                    } else {
                        provider.clone()
                    };
                    (*key, kept)
                })
                .collect(),
        })
    }
}

impl Default for ProviderRegistry {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
#[path = "provider_extras_tests.rs"]
mod provider_extras_tests;

#[cfg(test)]
mod tests {
    use super::{Attachment, AttachmentKind, ProviderError, ReasoningEffort, UpstreamFault};

    #[test]
    fn an_upstream_fault_reads_as_fixed_text_without_its_status() {
        let fault = ProviderError::Upstream(UpstreamFault::UnexpectedStatus(418));
        assert_eq!(
            fault.to_string(),
            "provider answered with an unexpected status"
        );
        assert!(!fault.to_string().contains("418"));
        for fault in [
            UpstreamFault::ReportedFailure,
            UpstreamFault::UnreadableReply,
            UpstreamFault::RequestNotBuilt,
            UpstreamFault::CredentialNotPrepared,
        ] {
            assert_eq!(ProviderError::Upstream(fault).to_string(), fault.message());
        }
    }

    #[test]
    fn the_overflow_error_reads_as_the_shared_message() {
        assert_eq!(
            ProviderError::ContextWindowExceeded.to_string(),
            crate::error::CONTEXT_OVERFLOW_MESSAGE
        );
    }

    #[test]
    fn classify_accepts_inert_raster_images() {
        for mime in [
            "image/png",
            "image/jpeg",
            "image/jpg",
            "image/gif",
            "image/webp",
        ] {
            assert_eq!(
                Attachment::classify(mime),
                Some(AttachmentKind::Image),
                "{mime} should classify as an inline image"
            );
        }
    }

    #[test]
    fn classify_accepts_pdf() {
        assert_eq!(
            Attachment::classify("application/pdf"),
            Some(AttachmentKind::Pdf)
        );
    }

    #[test]
    fn classify_rejects_svg_stored_xss_vector() {
        assert_eq!(Attachment::classify("image/svg+xml"), None);
    }

    #[test]
    fn classify_rejects_other_image_subtypes() {
        for mime in [
            "image/avif",
            "image/heic",
            "image/heif",
            "image/x-icon",
            "image/bmp",
            "image/tiff",
        ] {
            assert_eq!(
                Attachment::classify(mime),
                None,
                "{mime} is outside the inert raster allowlist and must be rejected"
            );
        }
    }

    #[test]
    fn classify_rejects_non_image_non_pdf() {
        for mime in [
            "application/octet-stream",
            "application/x-msdownload",
            "text/html",
            "image",
            "",
        ] {
            assert_eq!(Attachment::classify(mime), None, "{mime} must be rejected");
        }
    }

    #[test]
    fn is_inert_raster_image_is_case_insensitive() {
        assert!(Attachment::is_inert_raster_image("IMAGE/PNG"));
        assert!(Attachment::is_inert_raster_image("image/JPEG"));
        assert!(!Attachment::is_inert_raster_image("image/svg+xml"));
        assert!(!Attachment::is_inert_raster_image("application/pdf"));
    }

    #[test]
    fn reasoning_effort_deserializes_full_allowlist() {
        for (wire, expected) in [
            ("none", ReasoningEffort::None),
            ("minimal", ReasoningEffort::Minimal),
            ("low", ReasoningEffort::Low),
            ("medium", ReasoningEffort::Medium),
            ("high", ReasoningEffort::High),
            ("xhigh", ReasoningEffort::XHigh),
        ] {
            let parsed: ReasoningEffort =
                serde_json::from_value(serde_json::json!(wire)).expect(wire);
            assert_eq!(parsed, expected, "{wire}");
            assert_eq!(parsed.as_str(), wire);
        }
    }

    #[test]
    fn reasoning_effort_rejects_values_outside_allowlist() {
        for wire in ["extreme", "x-high", "NONE", "High", ""] {
            assert!(
                serde_json::from_value::<ReasoningEffort>(serde_json::json!(wire)).is_err(),
                "{wire} must be rejected"
            );
        }
    }
}

#[cfg(test)]
mod reasoning_history_tests {
    use super::*;

    #[test]
    fn reasoning_is_bounded_and_never_serialized_or_debug_printed() {
        let text = "private fixture reasoning";
        let mut message = ChatMessage::text(MessageRole::Assistant, "answer".into());
        message.reasoning = Some(ReasoningHistory::try_from(text.to_owned()).unwrap());
        assert!(!serde_json::to_string(&message).unwrap().contains(text));
        assert!(!format!("{message:?}").contains(text));
        assert!(ReasoningHistory::try_from("x".repeat(MAX_REASONING_HISTORY_BYTES + 1)).is_err());
        let mut bounded =
            ReasoningHistory::try_from("x".repeat(MAX_REASONING_HISTORY_BYTES)).unwrap();
        assert!(!bounded.append("x"));
        assert_eq!(bounded.as_str().len(), MAX_REASONING_HISTORY_BYTES);
    }
}
