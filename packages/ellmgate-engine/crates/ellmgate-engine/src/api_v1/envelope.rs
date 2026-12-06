use axum::extract::Request;
use axum::http::{StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use ellmgate_engine_api::{ErrorBody, ErrorResponse};

use crate::api_errors::{ApiError, ErrorCode};

pub(crate) fn generic(status: StatusCode) -> ApiError {
    ApiError::new(ErrorCode::for_status(status)).with_status(status)
}

pub(crate) fn from_house_reply(status: StatusCode, bytes: &[u8]) -> ApiError {
    let Some(reply) =
        ErrorResponse::decode(bytes).filter(|reply| reply.status() == status.as_u16())
    else {
        return generic(status);
    };
    let ErrorBody {
        code,
        details,
        retry_after_seconds,
        ..
    } = reply.error;
    let error = ApiError::relayed(&code, status);
    let error = match details {
        Some(details) => error.with_details(details),
        None => error,
    };
    match retry_after_seconds {
        Some(seconds) => error.with_retry_after(seconds),
        None => error,
    }
}

fn already_enveloped(response: &Response) -> bool {
    response
        .headers()
        .contains_key(crate::api_errors::ERROR_CODE_HEADER)
}

pub async fn envelope_errors(request: Request, next: Next) -> Response {
    let response = next.run(request).await;
    let status = response.status();
    if !(status.is_client_error() || status.is_server_error()) || already_enveloped(&response) {
        return response;
    }
    let (parts, body) = response.into_parts();
    drop(body);
    let mut rebuilt = generic(status).into_response();
    if let Some(challenge) = parts.headers.get(header::WWW_AUTHENTICATE) {
        rebuilt
            .headers_mut()
            .insert(header::WWW_AUTHENTICATE, challenge.clone());
    }
    rebuilt
}

#[cfg(test)]
#[path = "envelope_tests.rs"]
mod tests;
