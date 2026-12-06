use super::*;
use axum::body::to_bytes;
use ellmgate_engine_api::errors::{ERROR_CODE_HEADER, ErrorResponse};

async fn body_json(response: Response) -> serde_json::Value {
    let bytes = to_bytes(response.into_body(), usize::MAX)
        .await
        .expect("body");
    serde_json::from_slice(&bytes).expect("json")
}

#[test]
fn only_the_v1_prefix_is_the_openai_family() {
    for path in [
        "/v1",
        "/v1/",
        "/v1/chat/completions",
        "/v1/responses",
        "/v1/embeddings",
        "/v1/models/openai/gpt-5",
        "/v1/images/generations",
        "/v1/sessions",
        "/v1/chat",
    ] {
        assert_eq!(ErrorFamily::of_path(path), ErrorFamily::OpenAi, "{path}");
    }
    for path in [
        "/api/v1/chat",
        "/api/v1/sessions/abc",
        "/api/v1/providers",
        "/internal/v1/console/web/health",
        "/v1x",
        "/v10/models",
        "/",
        "",
    ] {
        assert_eq!(ErrorFamily::of_path(path), ErrorFamily::House, "{path}");
    }
}

#[test]
fn openai_types_follow_the_status() {
    assert_eq!(
        openai_type(StatusCode::UNAUTHORIZED),
        "authentication_error"
    );
    assert_eq!(openai_type(StatusCode::FORBIDDEN), "permission_error");
    assert_eq!(
        openai_type(StatusCode::TOO_MANY_REQUESTS),
        "rate_limit_error"
    );
    assert_eq!(openai_type(StatusCode::BAD_GATEWAY), "api_error");
    assert_eq!(openai_type(StatusCode::NOT_FOUND), "invalid_request_error");
}

#[tokio::test]
async fn a_generic_house_answer_is_the_house_envelope() {
    let response = generic_response(ErrorFamily::House, StatusCode::NOT_FOUND);
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
    assert_eq!(
        response
            .headers()
            .get(ERROR_CODE_HEADER)
            .and_then(|value| value.to_str().ok()),
        Some("not_found")
    );
    let body = body_json(response).await;
    let decoded = ErrorResponse::decode(body.to_string().as_bytes()).expect("house envelope");
    assert_eq!(decoded.code(), "not_found");
}

#[tokio::test]
async fn a_generic_openai_answer_is_the_openai_error_object() {
    let response = generic_response(ErrorFamily::OpenAi, StatusCode::NOT_FOUND);
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
    assert_eq!(
        response
            .headers()
            .get(ERROR_CODE_HEADER)
            .and_then(|value| value.to_str().ok()),
        Some("not_found")
    );
    let body = body_json(response).await;
    assert_eq!(body["error"]["type"], "invalid_request_error");
    assert_eq!(body["error"]["code"], "not_found");
    assert_eq!(body["error"]["message"], "Not found");
    assert!(body["error"]["param"].is_null());
    assert!(body["error"].get("status").is_none());
}

#[tokio::test]
async fn an_openai_answer_keeps_the_house_code_and_message() {
    let house = ErrorResponse::new("session_busy", "Another turn is running.", 409);
    let response = openai_response_from_house(&house);
    assert_eq!(response.status(), StatusCode::CONFLICT);
    let body = body_json(response).await;
    assert_eq!(body["error"]["code"], "session_busy");
    assert_eq!(body["error"]["message"], "Another turn is running.");
    assert_eq!(body["error"]["type"], "invalid_request_error");
}

#[tokio::test]
async fn gateway_errors_answer_in_the_requested_family() {
    let house = body_json(GatewayError::NotSupported.into_response_for(ErrorFamily::House)).await;
    assert_eq!(house["error"]["code"], "not_supported");
    assert_eq!(house["error"]["status"], 501);
    let openai = body_json(GatewayError::NotSupported.into_response_for(ErrorFamily::OpenAi)).await;
    assert_eq!(openai["error"]["code"], "not_supported");
    assert_eq!(openai["error"]["type"], "invalid_request_error");
    assert!(openai["error"].get("status").is_none());
}

#[tokio::test]
async fn an_expired_session_is_an_openai_error_object_on_the_openai_family() {
    let response = GatewayError::TokenRejected(crate::error::TokenRejection::SessionExpired)
        .into_response_for(ErrorFamily::OpenAi);
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(
        response
            .headers()
            .get(axum::http::header::CACHE_CONTROL)
            .and_then(|value| value.to_str().ok()),
        Some("no-store")
    );
    let body = body_json(response).await;
    assert_eq!(body["error"]["code"], "session_expired");
    assert_eq!(
        body["error"]["message"],
        crate::error::SESSION_EXPIRED_MESSAGE
    );
    assert!(body["error"]["type"].is_string());
    assert!(body.get("code").is_none());
}
