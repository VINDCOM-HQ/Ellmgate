use axum::extract::Request;
use axum::http::StatusCode;
use axum::response::Response;
use gateway_core::error_family::{ErrorFamily, generic_response};

use crate::error::GatewayError;

const UNSUPPORTED_PREFIXES: &[&str] = &[
    "/v1/audio",
    "/v1/images",
    "/v1/files",
    "/v1/batches",
    "/v1/assistants",
    "/v1/fine_tuning",
    "/v1/organization",
    "/v1/completions",
    "/v1/chat/completions/",
    "/v1/responses/",
    "/v1/vector_stores",
    "/v1/containers",
    "/v1/evals",
    "/v1/moderations",
    "/v1/realtime",
];

pub fn is_unsupported_openai_path(path: &str) -> bool {
    UNSUPPORTED_PREFIXES
        .iter()
        .any(|prefix| path.starts_with(prefix))
}

pub async fn route_fallback(request: Request) -> Response {
    let path = request.uri().path();
    let family = ErrorFamily::of_path(path);
    if family == ErrorFamily::OpenAi && is_unsupported_openai_path(path) {
        return GatewayError::NotSupported.into_response_for(family);
    }
    generic_response(family, StatusCode::NOT_FOUND)
}

#[cfg(test)]
#[path = "openai_compat_tests.rs"]
mod tests;
