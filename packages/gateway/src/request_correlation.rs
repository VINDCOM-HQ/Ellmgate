use axum::body::{Body, HttpBody};
use axum::extract::Request;
use axum::http::{HeaderMap, HeaderValue, header};
use axum::middleware::Next;
use axum::response::Response;
use ellmgate_engine_api::errors::{ERROR_CODE_HEADER, ErrorResponse, MAX_ERROR_BODY_BYTES};
use ellmgate_engine_api::request_id::{REQUEST_ID_HEADER, is_uuid_v7};
use ellmgate_engine_api::version::{API_VERSION, CLIENT_HEADER};

const GATEWAY_COMPONENT: &str = "gateway";

tokio::task_local! {
    static CURRENT_REQUEST_ID: String;
}

#[must_use]
pub fn client_header() -> String {
    format!(
        "{GATEWAY_COMPONENT}/{}; api={API_VERSION}; rev={}",
        ellmgate_product_version::current(),
        ellmgate_product_version::API_REVISION
    )
}

#[must_use]
pub fn fresh_request_id() -> String {
    uuid::Uuid::now_v7().to_string()
}

#[must_use]
pub fn current_request_id() -> Option<String> {
    CURRENT_REQUEST_ID.try_with(String::clone).ok()
}

pub fn house(request: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
    request.header(CLIENT_HEADER, client_header()).header(
        REQUEST_ID_HEADER,
        current_request_id().unwrap_or_else(fresh_request_id),
    )
}

fn presented(headers: &HeaderMap) -> Option<String> {
    headers
        .get(REQUEST_ID_HEADER)
        .and_then(|value| value.to_str().ok())
        .map(str::trim)
        .filter(|value| is_uuid_v7(value))
        .map(str::to_string)
}

fn small_house_error(response: &Response) -> bool {
    response.headers().contains_key(ERROR_CODE_HEADER)
        && response
            .body()
            .size_hint()
            .exact()
            .is_some_and(|length| length <= MAX_ERROR_BODY_BYTES as u64)
}

async fn with_body_request_id(response: Response, id: &str) -> Response {
    if !small_house_error(&response) {
        return response;
    }
    let (mut parts, body) = response.into_parts();
    let Ok(bytes) = axum::body::to_bytes(body, MAX_ERROR_BODY_BYTES).await else {
        return Response::from_parts(parts, Body::empty());
    };
    let tagged = serde_json::from_slice::<ErrorResponse>(&bytes)
        .ok()
        .filter(|error| error.error.request_id.is_none())
        .and_then(|error| serde_json::to_vec(&error.with_request_id(id)).ok());
    match tagged {
        Some(json) => {
            parts.headers.remove(header::CONTENT_LENGTH);
            Response::from_parts(parts, Body::from(json))
        }
        None => Response::from_parts(parts, Body::from(bytes)),
    }
}

pub async fn correlate(mut request: Request, next: Next) -> Response {
    let id = presented(request.headers()).unwrap_or_else(fresh_request_id);
    let Ok(value) = HeaderValue::from_str(&id) else {
        return next.run(request).await;
    };
    request
        .headers_mut()
        .insert(REQUEST_ID_HEADER, value.clone());
    let response = CURRENT_REQUEST_ID
        .scope(id.clone(), next.run(request))
        .await;
    let mut response = with_body_request_id(response, &id).await;
    response.headers_mut().insert(REQUEST_ID_HEADER, value);
    response
}

#[cfg(test)]
#[path = "request_correlation_tests.rs"]
mod tests;
