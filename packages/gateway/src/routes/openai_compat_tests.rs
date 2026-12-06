use super::*;
use axum::body::{Body, to_bytes};

#[test]
fn detects_audio_prefix() {
    assert!(is_unsupported_openai_path("/v1/audio/speech"));
}

#[test]
fn detects_completions_prefix() {
    assert!(is_unsupported_openai_path("/v1/completions"));
}

#[test]
fn allows_models_path() {
    assert!(!is_unsupported_openai_path("/v1/models"));
}

#[test]
fn allows_house_paths() {
    assert!(!is_unsupported_openai_path("/api/v1/sessions"));
    assert!(!is_unsupported_openai_path("/api/v1/audio"));
}

async fn fallback(path: &str) -> (StatusCode, serde_json::Value) {
    let request = Request::builder()
        .uri(path)
        .header("x-ellmgate-compat", "openai")
        .body(Body::empty())
        .expect("request");
    let response = route_fallback(request).await;
    let status = response.status();
    let bytes = to_bytes(response.into_body(), usize::MAX)
        .await
        .expect("body");
    (status, serde_json::from_slice(&bytes).expect("json"))
}

#[tokio::test]
async fn an_unsupported_openai_path_is_an_openai_501() {
    let (status, body) = fallback("/v1/audio/transcriptions").await;
    assert_eq!(status, StatusCode::NOT_IMPLEMENTED);
    assert_eq!(body["error"]["code"], "not_supported");
    assert_eq!(body["error"]["type"], "invalid_request_error");
}

#[tokio::test]
async fn an_unknown_openai_path_is_an_openai_404() {
    let (status, body) = fallback("/v1/sessions").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(body["error"]["code"], "not_found");
    assert!(body["error"]["type"].is_string());
}

#[tokio::test]
async fn an_unknown_house_path_is_the_house_404_whatever_the_headers_say() {
    let (status, body) = fallback("/api/v1/audio/transcriptions").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(
        body,
        serde_json::json!({ "error": { "code": "not_found", "message": "Not found", "status": 404 } })
    );
}
