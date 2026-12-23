use axum::body::to_bytes;
use secrecy::SecretString;

use super::*;
use crate::ids::TenantId;
use crate::test_support::fake_admin::FakeAdmin;

async fn check_saved_model(headers: HeaderMap, model_id: &str) -> Result<Response> {
    check(
        State(ConsoleToGatewayToken(SecretString::from("fixture-only"))),
        State(DeploymentTenant(TenantId::new(uuid::Uuid::new_v4()))),
        State(Arc::new(FakeAdmin::default())),
        headers,
        Ok(Json(ConnectionRequest {
            model_id: model_id.into(),
        })),
    )
    .await
}

#[tokio::test]
async fn only_authenticated_console_requests_can_check_connections() {
    let response = check_saved_model(HeaderMap::new(), "gemma4:lab").await;

    assert!(matches!(response, Err(GatewayError::Unauthenticated)));
}

#[tokio::test]
async fn a_model_without_a_saved_endpoint_reports_unavailable() {
    let mut headers = HeaderMap::new();
    headers.insert(
        header::AUTHORIZATION,
        HeaderValue::from_static("Bearer fixture-only"),
    );

    let response = check_saved_model(headers, "gemma4:lab").await.unwrap();
    assert_eq!(
        response.headers().get(header::CACHE_CONTROL).unwrap(),
        "no-store"
    );
    let body = to_bytes(response.into_body(), 1024).await.unwrap();
    let report: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(
        report,
        serde_json::json!({ "data": { "status": "unavailable" } })
    );
}
