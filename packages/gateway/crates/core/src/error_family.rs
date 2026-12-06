use axum::Json;
use axum::http::{HeaderName, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use ellmgate_engine_api::errors::{ERROR_CODE_HEADER, ErrorResponse};

use crate::error::{GatewayError, openai_error_envelope};
use crate::error_house::house_response;

pub const OPENAI_FAMILY_PREFIX: &str = "/v1";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ErrorFamily {
    OpenAi,
    House,
}

impl ErrorFamily {
    #[must_use]
    pub fn of_path(path: &str) -> Self {
        let openai = path
            .strip_prefix(OPENAI_FAMILY_PREFIX)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'));
        if openai { Self::OpenAi } else { Self::House }
    }
}

#[must_use]
pub fn openai_type(status: StatusCode) -> &'static str {
    match status {
        StatusCode::UNAUTHORIZED => "authentication_error",
        StatusCode::FORBIDDEN => "permission_error",
        StatusCode::TOO_MANY_REQUESTS => "rate_limit_error",
        status if status.is_server_error() => "api_error",
        _ => "invalid_request_error",
    }
}

fn with_openai_headers(mut response: Response, code: &str) -> Response {
    let headers = response.headers_mut();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    if let Ok(value) = HeaderValue::from_str(code) {
        headers.insert(HeaderName::from_static(ERROR_CODE_HEADER), value);
    }
    response
}

#[must_use]
pub fn openai_response_from_house(error: &ErrorResponse) -> Response {
    let status = StatusCode::from_u16(error.status()).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    let body = openai_error_envelope(
        &error.error.message,
        openai_type(status),
        None,
        Some(error.code()),
    );
    let response = with_openai_headers((status, Json(body)).into_response(), error.code());
    match error.error.retry_after_seconds {
        Some(seconds) => {
            let mut response = response;
            response
                .headers_mut()
                .insert(header::RETRY_AFTER, HeaderValue::from(seconds));
            response
        }
        None => response,
    }
}

#[must_use]
pub fn response_from_house(family: ErrorFamily, error: &ErrorResponse) -> Response {
    match family {
        ErrorFamily::OpenAi => openai_response_from_house(error),
        ErrorFamily::House => house_response(error),
    }
}

#[must_use]
pub fn generic_response(family: ErrorFamily, status: StatusCode) -> Response {
    response_from_house(family, &ErrorResponse::generic(status.as_u16()))
}

impl GatewayError {
    pub(crate) fn openai_response(&self) -> Response {
        let code = self
            .ellmgate_error_code()
            .unwrap_or_else(|| self.house_code());
        let response = (self.status(), Json(self.openai_error_body())).into_response();
        with_openai_headers(response, code)
    }
}

#[cfg(test)]
#[path = "error_family_tests.rs"]
mod tests;
