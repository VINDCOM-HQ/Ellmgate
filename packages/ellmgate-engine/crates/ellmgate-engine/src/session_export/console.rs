use std::time::Duration;

use axum::http::StatusCode;
use futures_util::StreamExt;
use serde::Deserialize;
use serde::de::DeserializeOwned;

use super::sanitise::strip_control;
use crate::AppState;
use crate::api_errors::{ApiError, ErrorCode};
use crate::enrollment::console::{
    AdminConsole, ConsoleConsumer, InvalidAdminConsole, resolve_admin_console_for,
};

pub(crate) const EXPORTS_PATH: &str = "/api/v1/session-exports";
pub(crate) const AUDIENCE_PATH: &str = "/api/v1/session-export-audience";
const REQUEST_TIMEOUT_SECS: u64 = 60;
const MAX_RESPONSE_BYTES: usize = 40 * 1024 * 1024;
const MAX_RELAYED_ISSUES: usize = 20;
const MAX_ISSUE_TEXT_CHARS: usize = 200;

pub(crate) struct ConsoleRequest<'a> {
    pub method: reqwest::Method,
    pub path: String,
    pub body: Option<(&'a str, Vec<u8>)>,
    pub idempotency_key: Option<&'a str>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ConsoleReply<T> {
    pub data: T,
    #[serde(default)]
    pub next_cursor: Option<String>,
}

pub(crate) struct ConsoleTarget {
    base_url: String,
    bearer: String,
}

pub(crate) fn console_error(
    resolved: Result<Option<AdminConsole>, InvalidAdminConsole>,
) -> Option<ApiError> {
    match resolved {
        Ok(Some(_)) => None,
        Ok(None) => Some(ApiError::new(ErrorCode::ConsoleNotConfigured)),
        Err(error) => {
            tracing::warn!(error = %error, "the admin console for session exports is misconfigured");
            Some(ApiError::new(ErrorCode::ConsoleMisconfigured))
        }
    }
}

pub(crate) fn target() -> Result<ConsoleTarget, ApiError> {
    let base_url = match resolve_admin_console_for(ConsoleConsumer::SessionExport) {
        Ok(Some(console)) => console.url().to_string(),
        other => {
            return Err(console_error(other).unwrap_or_else(unavailable));
        }
    };
    let bearer = crate::provision::read_bearer()
        .filter(|token| !token.trim().is_empty())
        .ok_or_else(|| ApiError::new(ErrorCode::NotSignedIn))?;
    Ok(ConsoleTarget { base_url, bearer })
}

pub(crate) fn is_available() -> bool {
    target().is_ok()
}

fn unavailable() -> ApiError {
    ApiError::new(ErrorCode::ConsoleUnavailable)
}

fn relayed_issues(
    details: Option<&serde_json::Map<String, serde_json::Value>>,
) -> Option<serde_json::Value> {
    let issues = details?.get("issues")?.as_array()?;
    let bounded = |value: Option<&serde_json::Value>| -> Option<String> {
        value.and_then(serde_json::Value::as_str).map(|text| {
            strip_control(text)
                .chars()
                .take(MAX_ISSUE_TEXT_CHARS)
                .collect()
        })
    };
    let relayed: Vec<serde_json::Value> = issues
        .iter()
        .take(MAX_RELAYED_ISSUES)
        .filter_map(|issue| {
            Some(serde_json::json!({
                "path": bounded(issue.get("path"))?,
                "message": bounded(issue.get("message"))?,
            }))
        })
        .collect();
    (!relayed.is_empty()).then_some(serde_json::Value::Array(relayed))
}

fn known_refusal(code: &str, status: StatusCode) -> Option<ErrorCode> {
    ErrorCode::from_code(code).filter(|known| {
        known.status() == status
            || (*known == ErrorCode::InvalidRequest && status == StatusCode::UNPROCESSABLE_ENTITY)
    })
}

pub(crate) fn error_from_console(status: StatusCode, raw: &[u8]) -> ApiError {
    if status == StatusCode::UNAUTHORIZED {
        return ApiError::new(ErrorCode::SessionExpired);
    }
    if status.is_server_error() {
        return ApiError::new(ErrorCode::UpstreamFailed);
    }
    let refusal = ellmgate_engine_api::errors::ErrorResponse::decode(raw)
        .filter(|refusal| refusal.error.status == status.as_u16());
    let Some(refusal) = refusal else {
        return ApiError::new(ErrorCode::for_status(status)).with_status(status);
    };
    let error = match known_refusal(&refusal.error.code, status) {
        Some(ErrorCode::NotFound) => ApiError::not_found("session_export"),
        Some(code) => ApiError::new(code).with_status(status),
        None => ApiError::new(ErrorCode::for_status(status)).with_status(status),
    };
    let error = match relayed_issues(refusal.error.details.as_ref()) {
        Some(issues) if error.code() == ErrorCode::InvalidRequest => {
            error.with_detail("issues", issues)
        }
        _ => error,
    };
    match refusal.error.retry_after_seconds {
        Some(seconds) if status == StatusCode::TOO_MANY_REQUESTS => {
            error.with_retry_after(seconds.min(crate::enrollment::client::MAX_RETRY_AFTER_SECONDS))
        }
        _ => error,
    }
}

async fn read_capped(response: reqwest::Response) -> Result<Vec<u8>, ApiError> {
    let mut stream = response.bytes_stream();
    let mut buffer: Vec<u8> = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| unavailable())?;
        if buffer.len() + chunk.len() > MAX_RESPONSE_BYTES {
            return Err(ApiError::new(ErrorCode::ConsoleResponseTooLarge));
        }
        buffer.extend_from_slice(&chunk);
    }
    Ok(buffer)
}

fn invalid_reply() -> ApiError {
    ApiError::new(ErrorCode::ConsoleInvalidResponse)
}

pub(crate) fn decode_reply<T: DeserializeOwned>(
    status: StatusCode,
    raw: &[u8],
) -> Result<ConsoleReply<T>, ApiError> {
    if !status.is_success() {
        return Err(error_from_console(status, raw));
    }
    serde_json::from_slice(raw).map_err(|_| invalid_reply())
}

pub(crate) async fn send<T: DeserializeOwned>(
    state: &AppState,
    request: ConsoleRequest<'_>,
) -> Result<(StatusCode, ConsoleReply<T>), ApiError> {
    let target = target()?;
    let mut builder = crate::house_headers::house(state.client.request(
        request.method,
        format!("{}{}", target.base_url, request.path),
    ))
    .bearer_auth(&target.bearer)
    .header("Accept", "application/json")
    .timeout(Duration::from_secs(REQUEST_TIMEOUT_SECS));
    if let Some(key) = request.idempotency_key {
        builder = builder.header("Idempotency-Key", key);
    }
    if let Some((content_type, body)) = request.body {
        builder = builder.header("Content-Type", content_type).body(body);
    }
    let response = builder.send().await.map_err(|_| unavailable())?;
    let status = StatusCode::from_u16(response.status().as_u16()).map_err(|_| unavailable())?;
    let raw = read_capped(response).await?;
    decode_reply(status, &raw).map(|reply| (status, reply))
}
