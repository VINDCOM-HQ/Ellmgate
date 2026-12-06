use axum::body::Body;
use axum::extract::Request;
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode, header};
use axum::middleware::Next;
use axum::response::Response;
use ellmgate_engine_api::errors::{ERROR_CODE_HEADER, ErrorResponse, MAX_ERROR_BODY_BYTES};
use gateway_core::error::{BEARER_CHALLENGE, default_retry_after};
use gateway_core::error_family::{ErrorFamily, response_from_house};
use serde_json::{Map, Value};

use crate::routes::mcp_oauth::{CALLBACK_PATH, LAUNCH_PATH_PREFIX};

const PASSTHROUGH_PATHS: &[&str] = &["/health", "/ready", CALLBACK_PATH];
const UNREADABLE_REQUEST_ISSUE: &str = "The request could not be read";

const CARRIED_HEADERS: &[header::HeaderName] =
    &[header::WWW_AUTHENTICATE, header::RETRY_AFTER, header::ALLOW];

#[must_use]
pub fn envelope_family(path: &str) -> Option<ErrorFamily> {
    let browser_launch = path
        .strip_prefix(LAUNCH_PATH_PREFIX)
        .is_some_and(|rest| rest.starts_with('/'));
    if PASSTHROUGH_PATHS.contains(&path) || browser_launch {
        return None;
    }
    Some(ErrorFamily::of_path(path))
}

fn is_openai_error(bytes: &[u8]) -> bool {
    serde_json::from_slice::<Value>(bytes)
        .ok()
        .and_then(|body| body.get("error")?.get("type").map(Value::is_string))
        .unwrap_or(false)
}

fn header_code(headers: &HeaderMap) -> Option<&str> {
    headers
        .get(HeaderName::from_static(ERROR_CODE_HEADER))
        .and_then(|value| value.to_str().ok())
}

fn house_error_of(headers: &HeaderMap, bytes: &[u8], status: StatusCode) -> ErrorResponse {
    if let Some(decoded) =
        ErrorResponse::decode(bytes).filter(|decoded| decoded.status() == status.as_u16())
    {
        return decoded;
    }
    let generic = ErrorResponse::generic(status.as_u16());
    match header_code(headers) {
        Some(code) => ErrorResponse::new(code, generic.error.message.clone(), status.as_u16()),
        None if is_extractor_rejection(status) => unreadable_request(),
        None => generic,
    }
}

fn is_extractor_rejection(status: StatusCode) -> bool {
    status == StatusCode::BAD_REQUEST || status == StatusCode::UNPROCESSABLE_ENTITY
}

fn unreadable_request() -> ErrorResponse {
    let issue = Map::from_iter([
        (String::from("path"), Value::String(String::new())),
        (
            String::from("message"),
            Value::String(String::from(UNREADABLE_REQUEST_ISSUE)),
        ),
    ]);
    ErrorResponse::generic(StatusCode::BAD_REQUEST.as_u16()).with_details(Map::from_iter([(
        String::from("issues"),
        Value::Array(vec![Value::Object(issue)]),
    )]))
}

fn carry(from: &HeaderMap, mut response: Response) -> Response {
    for name in CARRIED_HEADERS {
        if let Some(value) = from.get(name) {
            response.headers_mut().insert(name.clone(), value.clone());
        }
    }
    response
}

fn already_in_family(
    family: ErrorFamily,
    headers: &HeaderMap,
    bytes: &[u8],
    status: StatusCode,
) -> bool {
    match family {
        ErrorFamily::OpenAi => is_openai_error(bytes),
        ErrorFamily::House => {
            header_code(headers).is_some()
                && ErrorResponse::decode(bytes)
                    .is_some_and(|decoded| decoded.status() == status.as_u16())
        }
    }
}

fn with_required_headers(mut response: Response) -> Response {
    let status = response.status();
    let headers = response.headers_mut();
    if status == StatusCode::UNAUTHORIZED && !headers.contains_key(header::WWW_AUTHENTICATE) {
        headers.insert(
            header::WWW_AUTHENTICATE,
            HeaderValue::from_static(BEARER_CHALLENGE),
        );
    }
    if let Some(seconds) = default_retry_after(status)
        && !headers.contains_key(header::RETRY_AFTER)
    {
        headers.insert(header::RETRY_AFTER, HeaderValue::from(seconds));
    }
    response
}

pub async fn envelope_errors(request: Request, next: Next) -> Response {
    let family = envelope_family(request.uri().path());
    let response = next.run(request).await;
    let status = response.status();
    let Some(family) = family else {
        return response;
    };
    if !(status.is_client_error() || status.is_server_error()) {
        return response;
    }
    let (parts, body) = response.into_parts();
    let bytes = axum::body::to_bytes(body, MAX_ERROR_BODY_BYTES)
        .await
        .unwrap_or_default();
    if already_in_family(family, &parts.headers, &bytes, status) {
        return with_required_headers(Response::from_parts(parts, Body::from(bytes)));
    }
    let error = house_error_of(&parts.headers, &bytes, status);
    with_required_headers(carry(&parts.headers, response_from_house(family, &error)))
}

#[cfg(test)]
#[path = "error_envelope_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "error_envelope_header_tests.rs"]
mod header_tests;
