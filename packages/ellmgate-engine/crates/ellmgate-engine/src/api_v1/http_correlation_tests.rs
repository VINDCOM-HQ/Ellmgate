use axum::body::Body;
use axum::http::{Method, StatusCode};
use ellmgate_engine_api::request_id::{REQUEST_ID_HEADER, is_uuid_v7, uuid_v7};

use super::{authorised, engine, request, send};

const VERSION_PATH: &str = "/api/v1/system/version";

fn echoed(headers: &axum::http::HeaderMap) -> String {
    headers
        .get(REQUEST_ID_HEADER)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
        .to_string()
}

#[tokio::test]
async fn a_client_request_id_is_echoed_unchanged() {
    let engine = engine("correlation-echo");
    let id = uuid_v7(1_700_000_000_000, [7; 10]);
    let sent = send(
        &engine.router,
        authorised(Method::GET, VERSION_PATH)
            .header(REQUEST_ID_HEADER, &id)
            .body(Body::empty())
            .expect("request"),
    )
    .await;
    assert_eq!(sent.status, StatusCode::OK);
    assert_eq!(echoed(&sent.headers), id);
}

#[tokio::test]
async fn a_request_without_an_id_gets_a_fresh_uuid_v7() {
    let engine = engine("correlation-fresh");
    let sent = send(
        &engine.router,
        authorised(Method::GET, VERSION_PATH)
            .body(Body::empty())
            .expect("request"),
    )
    .await;
    let id = echoed(&sent.headers);
    assert!(is_uuid_v7(&id), "{id}");
}

#[tokio::test]
async fn a_malformed_request_id_is_replaced() {
    let engine = engine("correlation-malformed");
    let sent = send(
        &engine.router,
        authorised(Method::GET, VERSION_PATH)
            .header(REQUEST_ID_HEADER, "session-42")
            .body(Body::empty())
            .expect("request"),
    )
    .await;
    let id = echoed(&sent.headers);
    assert_ne!(id, "session-42");
    assert!(is_uuid_v7(&id), "{id}");
}

#[tokio::test]
async fn refusals_repeat_the_request_id_in_the_error_body() {
    let engine = engine("correlation-refusal");
    let id = uuid_v7(1_700_000_000_000, [9; 10]);
    let unauthenticated = send(
        &engine.router,
        request(Method::GET, VERSION_PATH)
            .header(REQUEST_ID_HEADER, &id)
            .body(Body::empty())
            .expect("request"),
    )
    .await;
    assert_eq!(unauthenticated.status, StatusCode::UNAUTHORIZED);
    assert_eq!(echoed(&unauthenticated.headers), id);
    assert_eq!(unauthenticated.body["error"]["requestId"], id.as_str());

    let unknown = send(
        &engine.router,
        authorised(Method::GET, "/api/v1/no-such-route")
            .header(REQUEST_ID_HEADER, &id)
            .body(Body::empty())
            .expect("request"),
    )
    .await;
    assert_eq!(unknown.status, StatusCode::NOT_FOUND);
    assert_eq!(unknown.body["error"]["requestId"], id.as_str());
    assert_eq!(echoed(&unknown.headers), id);
}
