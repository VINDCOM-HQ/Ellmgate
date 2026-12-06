use serde::{Deserialize, Serialize};

use crate::common::JsonObject;

pub const ERROR_CODE_HEADER: &str = "x-ellmgate-error-code";
pub const MAX_ERROR_BODY_BYTES: usize = 64 * 1024;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", try_from = "RawErrorBody")]
pub struct ErrorBody {
    pub code: String,
    pub message: String,
    pub status: u16,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub details: Option<JsonObject>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retry_after_seconds: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RawErrorBody {
    code: String,
    message: String,
    status: u16,
    #[serde(default)]
    details: Option<JsonObject>,
    #[serde(default)]
    retry_after_seconds: Option<u64>,
    #[serde(default)]
    request_id: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InvalidErrorBody {
    Code,
    Message,
    Status,
    RequestId,
}

impl std::fmt::Display for InvalidErrorBody {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self {
            Self::Code => "code must be lower snake_case",
            Self::Message => "message must not be empty",
            Self::Status => "status must be between 400 and 599",
            Self::RequestId => "requestId must not be empty",
        })
    }
}

pub fn is_error_code(code: &str) -> bool {
    let mut characters = code.chars();
    characters
        .next()
        .is_some_and(|first| first.is_ascii_lowercase())
        && characters.all(|character| {
            character.is_ascii_lowercase() || character.is_ascii_digit() || character == '_'
        })
}

pub fn is_error_status(status: u16) -> bool {
    (400..=599).contains(&status)
}

impl TryFrom<RawErrorBody> for ErrorBody {
    type Error = InvalidErrorBody;

    fn try_from(raw: RawErrorBody) -> Result<Self, Self::Error> {
        if !is_error_code(&raw.code) {
            return Err(InvalidErrorBody::Code);
        }
        if raw.message.is_empty() {
            return Err(InvalidErrorBody::Message);
        }
        if !is_error_status(raw.status) {
            return Err(InvalidErrorBody::Status);
        }
        if raw.request_id.as_deref().is_some_and(str::is_empty) {
            return Err(InvalidErrorBody::RequestId);
        }
        Ok(Self {
            code: raw.code,
            message: raw.message,
            status: raw.status,
            details: raw.details,
            retry_after_seconds: raw.retry_after_seconds,
            request_id: raw.request_id,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ErrorResponse {
    pub error: ErrorBody,
}

pub fn generic_code(status: u16) -> &'static str {
    match status {
        401 => "unauthorized",
        403 => "forbidden",
        404 => "not_found",
        405 => "method_not_allowed",
        409 => "conflict",
        412 => "precondition_failed",
        413 => "payload_too_large",
        415 => "unsupported_media_type",
        422 => "unprocessable",
        429 => "rate_limited",
        502 => "upstream_failed",
        503 => "service_unavailable",
        504 => "upstream_timeout",
        500..=599 => "internal_error",
        _ => "invalid_request",
    }
}

pub fn generic_message(status: u16) -> &'static str {
    match status {
        401 => "Authentication is required",
        403 => "This request is not allowed",
        404 => "Not found",
        405 => "This method is not allowed here",
        409 => "The request conflicts with the current state",
        412 => "The resource changed since it was read",
        413 => "The request body is too large",
        415 => "Send a JSON body",
        422 => "The request could not be processed",
        429 => "Too many requests. Try again shortly",
        502 => "An upstream service answered badly",
        503 => "The service is unavailable. Try again shortly",
        504 => "An upstream service did not answer in time",
        500..=599 => "Internal server error",
        _ => "The request is not valid",
    }
}

impl ErrorResponse {
    pub fn new(code: impl Into<String>, message: impl Into<String>, status: u16) -> Self {
        Self {
            error: ErrorBody {
                code: code.into(),
                message: message.into(),
                status,
                details: None,
                retry_after_seconds: None,
                request_id: None,
            },
        }
    }

    pub fn generic(status: u16) -> Self {
        Self::new(generic_code(status), generic_message(status), status)
    }

    pub fn with_details(self, details: JsonObject) -> Self {
        Self {
            error: ErrorBody {
                details: Some(details),
                ..self.error
            },
        }
    }

    pub fn with_retry_after(self, seconds: u64) -> Self {
        Self {
            error: ErrorBody {
                retry_after_seconds: Some(seconds),
                ..self.error
            },
        }
    }

    pub fn with_request_id(self, request_id: impl Into<String>) -> Self {
        let request_id: String = request_id.into();
        Self {
            error: ErrorBody {
                request_id: (!request_id.is_empty()).then_some(request_id),
                ..self.error
            },
        }
    }

    pub fn code(&self) -> &str {
        &self.error.code
    }

    pub fn message(&self) -> &str {
        &self.error.message
    }

    pub fn status(&self) -> u16 {
        self.error.status
    }

    pub fn decode(bytes: &[u8]) -> Option<Self> {
        if bytes.len() > MAX_ERROR_BODY_BYTES {
            return None;
        }
        serde_json::from_slice(bytes).ok()
    }

    pub fn to_json_bytes(&self) -> Vec<u8> {
        serde_json::to_vec(self).unwrap_or_default()
    }
}

pub fn error_code_of(header: Option<&str>, body: &[u8]) -> Option<String> {
    header
        .map(str::trim)
        .filter(|code| is_error_code(code))
        .map(str::to_string)
        .or_else(|| ErrorResponse::decode(body).map(|response| response.error.code))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidationIssue {
    pub path: String,
    pub message: String,
}
