use axum::body::to_bytes;
use axum::http::{Request, StatusCode};
use axum::response::IntoResponse;
use ellmgate_gateway::admin::ModelInfo;
use ellmgate_gateway::auth_context::{AuthRejection, hash_integration_token};
use ellmgate_gateway::error::{ForbiddenReason, GatewayError};
use ellmgate_gateway::error_family::ErrorFamily;
use ellmgate_gateway::ip_allowlist::ip_matches_allowlist;
use ellmgate_gateway::routes::compat::{
    OpenAiChunkMeta, WireUsage, openai_models_list, openai_sse_delta, openai_terminal_events,
};
use ellmgate_gateway::routes::openai_compat::is_unsupported_openai_path;
use ellmgate_gateway::routes::openai_compat::route_fallback;
use std::net::{IpAddr, Ipv4Addr};
use uuid::Uuid;

#[test]
fn integration_token_hash_is_stable_sha256_hex() {
    let a = hash_integration_token("igk_abc");
    let b = hash_integration_token("igk_abc");
    assert_eq!(a, b);
    assert_eq!(a.len(), 64);
}

#[test]
fn openai_models_list_uses_provider_slash_model_ids() {
    let models = vec![ModelInfo {
        provider_id: "azure".into(),
        model_id: "my-deploy".into(),
    }];
    let json = serde_json::to_value(openai_models_list(&models)).expect("encode");
    let id = json["data"][0]["id"].as_str().unwrap();
    assert_eq!(id, "azure/my-deploy");
}

#[test]
fn openai_sse_helpers_construct_events() {
    let request_id = Uuid::now_v7();
    let meta = OpenAiChunkMeta::new(request_id, "openai/gpt-4o".into());
    let _delta = openai_sse_delta(&meta, "hello");
    let terminal = openai_terminal_events(&meta, "stop", &WireUsage::default());
    assert_eq!(terminal.len(), 2);
}

#[test]
fn integration_ip_allowlist_cidr_enforcement() {
    let ip = IpAddr::V4(Ipv4Addr::new(10, 0, 0, 5));
    assert!(ip_matches_allowlist(ip, &["10.0.0.0/8".into()]));
    assert!(!ip_matches_allowlist(ip, &["192.168.1.0/24".into()]));
}

#[test]
fn unsupported_openai_path_returns_not_supported_code() {
    assert!(is_unsupported_openai_path("/v1/images/generations"));
    let err = GatewayError::NotSupported;
    assert_eq!(err.openai_error_code(), Some("not_supported"));
}

#[test]
fn ip_not_allowed_maps_to_openai_forbidden_envelope() {
    let err = GatewayError::Forbidden(ForbiddenReason::IpNotAllowed);
    assert_eq!(err.status(), axum::http::StatusCode::FORBIDDEN);
    let response = err.into_response_for(ErrorFamily::OpenAi);
    assert_eq!(response.status(), axum::http::StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn an_auth_rejection_on_an_openai_route_uses_the_openai_envelope() {
    let response = AuthRejection::for_path(GatewayError::Unauthenticated, "/v1/chat/completions")
        .into_response();
    assert_eq!(response.status(), axum::http::StatusCode::UNAUTHORIZED);
    let bytes = to_bytes(response.into_body(), usize::MAX)
        .await
        .expect("body");
    let json: serde_json::Value = serde_json::from_slice(&bytes).expect("json");
    assert_eq!(json["error"]["message"], "unauthenticated");
    assert_eq!(json["error"]["type"], "invalid_request_error");
}

#[tokio::test]
async fn the_fallback_answers_the_house_not_found_for_an_unknown_house_path() {
    let request = Request::builder()
        .uri("/api/v1/not-a-real-resource")
        .body(axum::body::Body::empty())
        .expect("request");
    let response = route_fallback(request).await;
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
    let body = to_bytes(response.into_body(), usize::MAX)
        .await
        .expect("body");
    let decoded =
        ellmgate_engine_api::errors::ErrorResponse::decode(&body).expect("house envelope");
    assert_eq!(decoded.code(), "not_found");
    assert_eq!(decoded.status(), 404);
}

#[tokio::test]
async fn the_fallback_answers_openai_not_supported_for_an_unsupported_openai_path() {
    let request = Request::builder()
        .uri("/v1/audio/transcriptions")
        .body(axum::body::Body::empty())
        .expect("request");
    let response = route_fallback(request).await;
    assert_eq!(response.status(), StatusCode::NOT_IMPLEMENTED);
    let body = to_bytes(response.into_body(), usize::MAX)
        .await
        .expect("body");
    let json: serde_json::Value = serde_json::from_slice(&body).expect("json");
    assert_eq!(json["error"]["code"], "not_supported");
    assert_eq!(json["error"]["type"], "invalid_request_error");
}
