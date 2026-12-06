use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::response::IntoResponse;
use axum::routing::get;
use ellmgate_engine_api::request_id::{REQUEST_ID_HEADER, is_uuid_v7};
use serde_json::{Value, json};
use tower::ServiceExt;

use super::*;
use crate::error::GatewayError;

async fn echo_current() -> String {
    current_request_id().unwrap_or_default()
}

async fn refused() -> axum::response::Response {
    GatewayError::NotFound.into_response()
}

async fn openai_refused() -> axum::response::Response {
    (
        StatusCode::BAD_REQUEST,
        [(ellmgate_engine_api::errors::ERROR_CODE_HEADER, "invalid_request")],
        axum::Json(json!({
            "error": { "message": "bad", "type": "invalid_request_error", "param": null, "code": null }
        })),
    )
        .into_response()
}

fn app() -> Router {
    Router::new()
        .route("/current", get(echo_current))
        .route("/refused", get(refused))
        .route("/openai", get(openai_refused))
        .layer(axum::middleware::from_fn(correlate))
}

struct Answer {
    status: StatusCode,
    request_id: String,
    body: Vec<u8>,
}

async fn call(path: &str, request_id: Option<&str>) -> Answer {
    let mut builder = Request::builder().uri(path);
    if let Some(id) = request_id {
        builder = builder.header(REQUEST_ID_HEADER, id);
    }
    let response = app()
        .oneshot(builder.body(Body::empty()).expect("request"))
        .await
        .expect("answer");
    let status = response.status();
    let request_id = response
        .headers()
        .get(REQUEST_ID_HEADER)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
        .to_string();
    let body = axum::body::to_bytes(response.into_body(), 1024 * 1024)
        .await
        .expect("body")
        .to_vec();
    Answer {
        status,
        request_id,
        body,
    }
}

fn fresh() -> String {
    uuid::Uuid::now_v7().to_string()
}

#[tokio::test]
async fn a_presented_uuid_v7_is_echoed_and_visible_to_the_handler() {
    let id = fresh();
    let answer = call("/current", Some(&id)).await;
    assert_eq!(answer.status, StatusCode::OK);
    assert_eq!(answer.request_id, id);
    assert_eq!(String::from_utf8_lossy(&answer.body), id);
}

#[tokio::test]
async fn a_missing_or_malformed_id_is_replaced_with_a_fresh_uuid_v7() {
    for presented in [
        None,
        Some("conversation-7"),
        Some("00000000-0000-4000-8000-000000000000"),
    ] {
        let answer = call("/current", presented).await;
        assert!(is_uuid_v7(&answer.request_id), "{presented:?}");
        assert_eq!(String::from_utf8_lossy(&answer.body), answer.request_id);
    }
}

#[tokio::test]
async fn a_house_error_repeats_the_request_id_in_its_body() {
    let id = fresh();
    let answer = call("/refused", Some(&id)).await;
    assert_eq!(answer.status, StatusCode::NOT_FOUND);
    assert_eq!(answer.request_id, id);
    let body: Value = serde_json::from_slice(&answer.body).expect("json");
    assert_eq!(body["error"]["requestId"], json!(id));
    assert_eq!(body["error"]["code"], json!("not_found"));
}

#[tokio::test]
async fn an_openai_error_keeps_the_openai_shape() {
    let id = fresh();
    let answer = call("/openai", Some(&id)).await;
    assert_eq!(answer.request_id, id);
    let body: Value = serde_json::from_slice(&answer.body).expect("json");
    assert_eq!(body["error"]["type"], json!("invalid_request_error"));
    assert!(body["error"].get("requestId").is_none(), "{body}");
}

#[tokio::test]
async fn outbound_calls_name_the_gateway_and_reuse_the_current_id() {
    let id = fresh();
    let client = reqwest::Client::new();
    let inside = CURRENT_REQUEST_ID
        .scope(id.clone(), async {
            house(client.get("http://127.0.0.1:9/")).build()
        })
        .await
        .expect("request");
    let header = |request: &reqwest::Request, name: &str| {
        request
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .unwrap_or_default()
            .to_string()
    };
    assert_eq!(header(&inside, REQUEST_ID_HEADER), id);
    assert_eq!(
        header(&inside, ellmgate_engine_api::version::CLIENT_HEADER),
        client_header()
    );
    assert!(client_header().starts_with("gateway/"));
    let outside = house(client.get("http://127.0.0.1:9/"))
        .build()
        .expect("request");
    let fresh_id = header(&outside, REQUEST_ID_HEADER);
    assert!(is_uuid_v7(&fresh_id));
    assert_ne!(fresh_id, id);
}
