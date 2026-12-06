use axum::extract::Request;
use axum::http::{HeaderValue, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use ellmgate_engine_api::handshake::{HandshakeRefusal, evaluate_client};
use ellmgate_engine_api::version::{API_REVISION_HEADER, CLIENT_HEADER};

use crate::api_errors::{ApiError, ErrorCode};

fn refusal(refused: HandshakeRefusal) -> ApiError {
    match refused {
        HandshakeRefusal::ClientApiUnsupported => ApiError::new(ErrorCode::ClientApiUnsupported),
        HandshakeRefusal::EngineUpdateRequired => ApiError::new(ErrorCode::EngineUpdateRequired),
    }
}

pub(crate) fn check_client(header: Option<&str>) -> Result<(), ApiError> {
    evaluate_client(&super::version_info(), header)
        .map(|_| ())
        .map_err(refusal)
}

pub async fn handshake(request: Request, next: Next) -> Response {
    let header = request
        .headers()
        .get(CLIENT_HEADER)
        .and_then(|value| value.to_str().ok());
    if let Err(refused) = check_client(header) {
        return refused.into_response();
    }
    if super::workspace_header::from_headers(request.headers()).is_err() {
        return ApiError::new(ErrorCode::InvalidWorkspace).into_response();
    }
    next.run(request).await
}

pub async fn response_headers(request: Request, next: Next) -> Response {
    let mut response = next.run(request).await;
    let headers = response.headers_mut();
    headers.insert(API_REVISION_HEADER, HeaderValue::from(super::API_REVISION));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

pub(crate) async fn unmatched() -> Response {
    ApiError::not_found("route").into_response()
}
