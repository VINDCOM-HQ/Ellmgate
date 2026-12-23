use std::time::{Duration, SystemTime};

use reqwest::StatusCode;
use serde::Deserialize;
use tracing::{info, warn};

use super::{ProviderError, UpstreamFault};
use crate::http_body_limit::read_body_capped;

pub const MAX_ERROR_BODY_BYTES: usize = 64 * 1024;

const MAX_IDENTIFIER_CHARS: usize = 64;

const OVERFLOW_CODES: [&str; 2] = ["context_length_exceeded", "context_window_exceeded"];

const OVERFLOW_PHRASES: [&str; 6] = [
    "context_length_exceeded",
    "prompt is too long",
    "maximum context length",
    "exceeds the context window",
    "input is too long",
    "exceeds the maximum number of tokens",
];

const AMBIGUOUS_OVERFLOW_PHRASE: &str = "too many tokens";

const RETRY_HINT_MARKER: &str = "try again in ";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ErrorDialect {
    OpenAi,
    Ollama,
    Anthropic,
    Google,
    Cohere,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
pub struct OpenAiErrorDetail {
    #[serde(default)]
    message: Option<String>,
    #[serde(default, rename = "type")]
    kind: Option<String>,
    #[serde(default)]
    param: Option<String>,
    #[serde(default)]
    code: Option<ProviderErrorCode>,
}

impl OpenAiErrorDetail {
    #[must_use]
    pub fn without_kind(self) -> Self {
        Self { kind: None, ..self }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(untagged)]
enum ProviderErrorCode {
    Text(String),
    Number(i64),
}

impl ProviderErrorCode {
    fn into_text(self) -> String {
        match self {
            Self::Text(text) => text,
            Self::Number(number) => number.to_string(),
        }
    }
}

#[derive(Debug, Deserialize)]
struct OpenAiErrorReply {
    error: OpenAiErrorDetail,
}

#[derive(Debug, Default, Deserialize)]
struct AnthropicErrorDetail {
    #[serde(default, rename = "type")]
    kind: Option<String>,
    #[serde(default)]
    message: Option<String>,
}

#[derive(Debug, Deserialize)]
struct AnthropicErrorReply {
    error: AnthropicErrorDetail,
}

#[derive(Debug, Default, Deserialize)]
struct GoogleErrorDetail {
    #[serde(default)]
    message: Option<String>,
    #[serde(default)]
    status: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GoogleErrorEnvelope {
    error: GoogleErrorDetail,
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum GoogleErrorReply {
    Many(Vec<GoogleErrorEnvelope>),
    One(GoogleErrorEnvelope),
}

#[derive(Debug, Deserialize)]
struct CohereErrorReply {
    #[serde(default)]
    message: Option<String>,
}

#[derive(Debug, Deserialize)]
struct OllamaErrorReply {
    error: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct UpstreamError {
    code: Option<String>,
    kind: Option<String>,
    param: Option<String>,
    message: Option<String>,
}

fn identifier(raw: Option<String>) -> Option<String> {
    let raw = raw?;
    let trimmed = raw.trim();
    let usable = !trimmed.is_empty()
        && trimmed.chars().count() <= MAX_IDENTIFIER_CHARS
        && trimmed
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || "_-.:/[]".contains(ch));
    usable.then(|| trimmed.to_string())
}

impl From<OpenAiErrorDetail> for UpstreamError {
    fn from(detail: OpenAiErrorDetail) -> Self {
        Self::new(
            detail.code.map(ProviderErrorCode::into_text),
            detail.kind,
            detail.param,
            detail.message,
        )
    }
}

impl UpstreamError {
    fn new(
        code: Option<String>,
        kind: Option<String>,
        param: Option<String>,
        message: Option<String>,
    ) -> Self {
        Self {
            code: identifier(code),
            kind: identifier(kind),
            param: identifier(param),
            message,
        }
    }

    #[must_use]
    pub fn from_service(code: Option<&str>, message: Option<&str>) -> Self {
        Self::new(
            code.map(str::to_string),
            None,
            None,
            message.map(str::to_string),
        )
    }

    #[must_use]
    pub fn parse(dialect: ErrorDialect, body: &[u8]) -> Self {
        match dialect {
            ErrorDialect::OpenAi => serde_json::from_slice::<OpenAiErrorReply>(body)
                .map(|reply| Self::from(reply.error))
                .unwrap_or_default(),
            ErrorDialect::Ollama => serde_json::from_slice::<OllamaErrorReply>(body)
                .map(|reply| Self::new(None, None, None, Some(reply.error)))
                .unwrap_or_default(),
            ErrorDialect::Anthropic => serde_json::from_slice::<AnthropicErrorReply>(body)
                .map(|reply| Self::new(None, reply.error.kind, None, reply.error.message))
                .unwrap_or_default(),
            ErrorDialect::Google => match serde_json::from_slice::<GoogleErrorReply>(body) {
                Ok(GoogleErrorReply::One(envelope)) => Self::from_google(envelope.error),
                Ok(GoogleErrorReply::Many(envelopes)) => envelopes
                    .into_iter()
                    .next()
                    .map(|envelope| Self::from_google(envelope.error))
                    .unwrap_or_default(),
                Err(_) => Self::default(),
            },
            ErrorDialect::Cohere => serde_json::from_slice::<CohereErrorReply>(body)
                .map(|reply| Self::new(None, None, None, reply.message))
                .unwrap_or_default(),
        }
    }

    fn from_google(detail: GoogleErrorDetail) -> Self {
        Self::new(detail.status, None, None, detail.message)
    }

    #[must_use]
    pub fn code(&self) -> Option<&str> {
        self.code.as_deref()
    }

    #[must_use]
    pub fn kind(&self) -> Option<&str> {
        self.kind.as_deref()
    }

    #[must_use]
    pub fn param(&self) -> Option<&str> {
        self.param.as_deref()
    }

    #[must_use]
    pub fn signals_context_overflow(&self) -> bool {
        let code = self
            .code
            .as_deref()
            .unwrap_or_default()
            .to_ascii_lowercase();
        if OVERFLOW_CODES.contains(&code.as_str()) {
            return true;
        }
        self.message
            .as_deref()
            .is_some_and(|message| phrase_signals_overflow(&code, message))
    }

    #[must_use]
    pub fn suggested_retry(&self) -> Option<Duration> {
        let message = self.message.as_deref()?;
        let start = message.find(RETRY_HINT_MARKER)? + RETRY_HINT_MARKER.len();
        let rest = &message[start..];
        let digits_end = rest.find(|c: char| !c.is_ascii_digit() && c != '.')?;
        let number: f64 = rest[..digits_end].parse().ok()?;
        let unit = &rest[digits_end..];
        let seconds = if unit.starts_with("ms") {
            number / 1000.0
        } else if unit.starts_with('s') {
            number
        } else {
            return None;
        };
        Duration::try_from_secs_f64(seconds)
            .ok()
            .map(|wait| wait.min(crate::retry_after::MAX_RETRY_AFTER))
    }

    fn log(&self, provider: &'static str, status: Option<StatusCode>, what: &'static str) {
        warn!(
            provider,
            correlation_id = crate::request_correlation::current_request_id().unwrap_or_default(),
            status = status.map(|status| status.as_u16()),
            error_code = self.code().unwrap_or_default(),
            error_type = self.kind().unwrap_or_default(),
            error_param = self.param().unwrap_or_default(),
            "{what}"
        );
    }
}

fn signals_throttling(code: &str, message: &str) -> bool {
    let throttle_marker = |text: &str| text.contains("throttl") || text.contains("please wait");
    throttle_marker(code)
        || throttle_marker(message)
        || message
            .split(|ch: char| !ch.is_ascii_alphanumeric())
            .any(|word| word == "rate")
}

fn phrase_signals_overflow(code: &str, message: &str) -> bool {
    let message = message.to_ascii_lowercase();
    if OVERFLOW_PHRASES
        .iter()
        .any(|phrase| message.contains(phrase))
    {
        return true;
    }
    if message.contains(AMBIGUOUS_OVERFLOW_PHRASE) && !signals_throttling(code, &message) {
        return true;
    }
    message.contains("input token count") && message.contains("exceeds the maximum")
}

#[must_use]
pub fn reported_failure(provider: &'static str, error: &UpstreamError) -> ProviderError {
    if error.signals_context_overflow() {
        info!(
            provider,
            "upstream provider reported a context window overflow"
        );
        return ProviderError::ContextWindowExceeded;
    }
    error.log(provider, None, "upstream provider reported a failure");
    ProviderError::Upstream(UpstreamFault::ReportedFailure)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UpstreamRejection {
    status: StatusCode,
    retry_after: Option<Duration>,
    error: UpstreamError,
}

impl UpstreamRejection {
    #[must_use]
    pub fn new(status: StatusCode, retry_after: Option<Duration>, error: UpstreamError) -> Self {
        Self {
            status,
            retry_after,
            error,
        }
    }

    pub async fn read(dialect: ErrorDialect, response: reqwest::Response) -> Self {
        let status = response.status();
        let retry_after = crate::retry_after::from_headers(response.headers(), SystemTime::now());
        let error = read_body_capped(response, MAX_ERROR_BODY_BYTES)
            .await
            .map(|body| UpstreamError::parse(dialect, &body))
            .unwrap_or_default();
        Self::new(status, retry_after, error)
    }

    #[must_use]
    pub fn status(&self) -> StatusCode {
        self.status
    }

    #[must_use]
    pub fn code(&self) -> Option<&str> {
        self.error.code()
    }

    #[must_use]
    pub fn into_provider_error(self, provider: &'static str) -> ProviderError {
        let overflow = matches!(
            self.status,
            StatusCode::BAD_REQUEST | StatusCode::PAYLOAD_TOO_LARGE
        ) && self.error.signals_context_overflow();
        if overflow {
            info!(
                provider,
                status = self.status.as_u16(),
                "upstream provider reported a context window overflow"
            );
            return ProviderError::ContextWindowExceeded;
        }
        self.error.log(
            provider,
            Some(self.status),
            "upstream provider refused the request",
        );
        match self.status {
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => ProviderError::Unauthorized,
            StatusCode::TOO_MANY_REQUESTS => ProviderError::RateLimited(self.retry_after),
            StatusCode::BAD_REQUEST
            | StatusCode::PAYLOAD_TOO_LARGE
            | StatusCode::UNSUPPORTED_MEDIA_TYPE
            | StatusCode::UNPROCESSABLE_ENTITY => ProviderError::Rejected,
            status if status.is_server_error() => ProviderError::Unavailable,
            status => ProviderError::Upstream(UpstreamFault::UnexpectedStatus(status.as_u16())),
        }
    }
}

pub async fn rejection(
    provider: &'static str,
    dialect: ErrorDialect,
    response: reqwest::Response,
) -> ProviderError {
    UpstreamRejection::read(dialect, response)
        .await
        .into_provider_error(provider)
}

#[cfg(test)]
#[path = "upstream_error_tests.rs"]
mod tests;
