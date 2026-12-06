use std::borrow::Cow;

use axum::http::{HeaderName, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use ellmgate_engine_api::{ErrorBody, ErrorResponse};
use serde_json::{Map, Value, json};

pub use ellmgate_engine_api::errors::ERROR_CODE_HEADER;

#[path = "api_errors/codes.rs"]
mod codes;

pub use codes::ErrorCode;

#[derive(Clone, Debug, PartialEq)]
pub struct ApiError {
    code: ErrorCode,
    message: Cow<'static, str>,
    status: StatusCode,
    details: Option<Map<String, Value>>,
    retry_after_seconds: Option<u64>,
}

impl ApiError {
    pub fn new(code: ErrorCode) -> Self {
        Self {
            code,
            message: Cow::Borrowed(code.message()),
            status: code.status(),
            details: None,
            retry_after_seconds: None,
        }
    }

    pub fn coded(code: &str, status: StatusCode, message: &'static str) -> Self {
        Self::relayed(code, status).with_message(message)
    }

    pub fn relayed(code: &str, status: StatusCode) -> Self {
        let known = ErrorCode::from_code(code).unwrap_or_else(|| {
            tracing::debug!(code, "an unregistered error code was replaced");
            ErrorCode::for_status(status)
        });
        Self::new(known).with_status(status)
    }

    pub fn not_found(resource: &'static str) -> Self {
        Self::new(ErrorCode::NotFound).with_detail("resource", json!(resource))
    }

    pub fn invalid_request(path: &str, message: &str) -> Self {
        Self::new(ErrorCode::InvalidRequest).with_detail(
            "issues",
            json!([{ "path": path, "message": truncate(message) }]),
        )
    }

    pub fn with_message(self, message: &'static str) -> Self {
        Self {
            message: Cow::Borrowed(message),
            ..self
        }
    }

    pub fn with_status(self, status: StatusCode) -> Self {
        Self { status, ..self }
    }

    pub fn with_details(self, details: Map<String, Value>) -> Self {
        Self {
            details: Some(details),
            ..self
        }
    }

    pub fn with_detail(self, key: &str, value: Value) -> Self {
        let mut details = self.details.clone().unwrap_or_default();
        details.insert(key.to_string(), value);
        self.with_details(details)
    }

    pub fn with_retry_after(self, seconds: u64) -> Self {
        Self {
            retry_after_seconds: Some(seconds),
            ..self
        }
    }

    pub fn code(&self) -> ErrorCode {
        self.code
    }

    pub fn status(&self) -> StatusCode {
        self.status
    }

    pub fn envelope(&self) -> ErrorResponse {
        ErrorResponse {
            error: ErrorBody {
                code: self.code.as_str().to_string(),
                message: self.message.to_string(),
                status: self.status.as_u16(),
                details: self.details.clone(),
                retry_after_seconds: self.retry_after_seconds,
                request_id: None,
            },
        }
    }

    pub fn body(&self) -> Value {
        serde_json::to_value(self.envelope()).unwrap_or_else(|_| json!({}))
    }
}

fn truncate(message: &str) -> String {
    message.chars().take(200).collect()
}

pub const ENGINE_CHALLENGE: &str = "Basic realm=\"ellmgate-engine\"";
pub const SIGN_IN_CHALLENGE: &str = "Bearer realm=\"ellmgate\"";
pub const EXPIRED_SIGN_IN_CHALLENGE: &str = "Bearer realm=\"ellmgate\", error=\"invalid_token\"";
pub const DEFAULT_RETRY_AFTER_SECONDS: u64 = 5;

pub fn challenge_for(code: ErrorCode) -> &'static str {
    match code {
        ErrorCode::SessionExpired
        | ErrorCode::ReauthenticationRequired
        | ErrorCode::McpGatewayUnauthenticated => EXPIRED_SIGN_IN_CHALLENGE,
        ErrorCode::SignInRequired | ErrorCode::NotSignedIn | ErrorCode::StorageLocked => {
            SIGN_IN_CHALLENGE
        }
        _ => ENGINE_CHALLENGE,
    }
}

fn default_retry_after(status: StatusCode) -> Option<u64> {
    matches!(
        status,
        StatusCode::TOO_MANY_REQUESTS | StatusCode::SERVICE_UNAVAILABLE
    )
    .then_some(DEFAULT_RETRY_AFTER_SECONDS)
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let retry_after = self
            .retry_after_seconds
            .or_else(|| default_retry_after(self.status));
        let error = match retry_after {
            Some(seconds) => self.with_retry_after(seconds),
            None => self,
        };
        let envelope = match crate::house_headers::current_request_id() {
            Some(id) => error.envelope().with_request_id(id),
            None => error.envelope(),
        };
        let mut response = (error.status, axum::Json(envelope)).into_response();
        let headers = response.headers_mut();
        headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
        headers.insert(
            HeaderName::from_static(ERROR_CODE_HEADER),
            HeaderValue::from_static(error.code.as_str()),
        );
        if let Some(seconds) = error.retry_after_seconds {
            headers.insert(header::RETRY_AFTER, HeaderValue::from(seconds));
        }
        if error.status == StatusCode::UNAUTHORIZED {
            headers.insert(
                header::WWW_AUTHENTICATE,
                HeaderValue::from_static(challenge_for(error.code)),
            );
        }
        response
    }
}

impl From<crate::store::RepoError> for ApiError {
    fn from(error: crate::store::RepoError) -> Self {
        let code = ErrorCode::of_repository(&error);
        Self::new(code)
    }
}

impl From<crate::ids::InvalidId> for ApiError {
    fn from(error: crate::ids::InvalidId) -> Self {
        Self::new(ErrorCode::InvalidId).with_detail("field", json!(error.field_name()))
    }
}

pub fn respond(code: ErrorCode, details: Option<Map<String, Value>>) -> Response {
    let error = ApiError::new(code);
    match details {
        Some(details) => error.with_details(details).into_response(),
        None => error.into_response(),
    }
}

pub type ApiResult<T> = Result<T, ApiError>;

#[cfg(test)]
#[path = "api_errors_tests.rs"]
mod tests;
