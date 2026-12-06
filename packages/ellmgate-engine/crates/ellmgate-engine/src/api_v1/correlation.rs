use axum::extract::Request;
use axum::http::{HeaderMap, HeaderValue};
use axum::middleware::Next;
use axum::response::Response;
use ellmgate_engine_api::request_id::{REQUEST_ID_HEADER, is_uuid_v7};

fn presented(headers: &HeaderMap) -> Option<String> {
    headers
        .get(REQUEST_ID_HEADER)
        .and_then(|value| value.to_str().ok())
        .map(str::trim)
        .filter(|value| is_uuid_v7(value))
        .map(str::to_string)
}

fn assigned(headers: &HeaderMap) -> Option<(String, HeaderValue)> {
    let id = presented(headers).or_else(crate::house_headers::request_id)?;
    let value = HeaderValue::from_str(&id).ok()?;
    Some((id, value))
}

pub async fn correlate(mut request: Request, next: Next) -> Response {
    let Some((id, value)) = assigned(request.headers()) else {
        request.headers_mut().remove(REQUEST_ID_HEADER);
        return next.run(request).await;
    };
    request
        .headers_mut()
        .insert(REQUEST_ID_HEADER, value.clone());
    let mut response = crate::house_headers::scoped(id, next.run(request)).await;
    response.headers_mut().insert(REQUEST_ID_HEADER, value);
    response
}
