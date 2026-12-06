use axum::http::{HeaderValue, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde_json::{Value, json};

use crate::api_errors::{ApiError, ErrorCode};

use super::record::ExpiryReason;
use super::tracker::ReauthReason;

pub(crate) const SESSION_EXPIRED_CODE: &str = "session_expired";

pub(crate) fn locked_when_expired(method: &Method, path: &str) -> bool {
    crate::route_catalog::locked_when_expired(method, path)
}

pub(crate) fn is_user_action(method: &Method, path: &str) -> bool {
    crate::route_catalog::is_user_action(method, path)
}

pub(crate) fn needs_signed_in_session(method: &Method, path: &str) -> bool {
    crate::route_catalog::needs_signed_in_session(method, path)
}

pub(crate) fn sign_in_required_response() -> Response {
    ApiError::new(ErrorCode::SignInRequired).into_response()
}

pub(crate) fn expired_response(reason: ExpiryReason) -> Response {
    ApiError::new(ErrorCode::SessionExpired)
        .with_detail("reason", json!(reason.as_str()))
        .into_response()
}

pub(crate) fn reauthentication_response(reason: ReauthReason) -> Response {
    ApiError::new(ErrorCode::ReauthenticationRequired)
        .with_detail("reason", json!(reason.as_str()))
        .into_response()
}

pub(crate) fn expired_event_properties(reason: ExpiryReason) -> Value {
    json!({ "code": SESSION_EXPIRED_CODE, "reason": reason.as_str() })
}

pub(crate) fn status_response(body: ellmgate_engine_api::enrollment::SignInStatus) -> Response {
    let mut response = (StatusCode::OK, crate::api_v1::body::data_body(body)).into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

#[cfg(test)]
#[path = "routes_tests.rs"]
mod tests;
