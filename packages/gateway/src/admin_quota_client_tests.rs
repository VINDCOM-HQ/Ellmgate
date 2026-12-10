use std::net::SocketAddr;
use std::sync::{Arc, Mutex};

use axum::extract::State;
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::routing::post;
use axum::{Json, Router};
use secrecy::SecretString;
use tokio::net::TcpListener;

use super::*;
use crate::auth::AuthedUser;
use crate::error::ForbiddenReason;
use crate::ids::{TenantId, UserId};

#[derive(Clone)]
struct QuotaServer {
    status: StatusCode,
    reply: serde_json::Value,
    seen: Arc<Mutex<Vec<serde_json::Value>>>,
}

async fn quota_handler(
    State(server): State<QuotaServer>,
    Json(body): Json<serde_json::Value>,
) -> impl IntoResponse {
    server.seen.lock().unwrap().push(body);
    (server.status, Json(server.reply.clone()))
}

async fn client_for(
    status: StatusCode,
    reply: serde_json::Value,
) -> (HttpAdminClient, QuotaServer) {
    let server = QuotaServer {
        status,
        reply,
        seen: Arc::default(),
    };
    let app = Router::new()
        .route(
            "/internal/v1/gateway/users/{user}/quota/checks",
            post(quota_handler),
        )
        .with_state(server.clone());
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr: SocketAddr = listener.local_addr().expect("addr");
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    let client = HttpAdminClient {
        outbox: None,
        audit_outbox: None,
        deployment_tenant: Some(TenantId::new(DEPLOYMENT_TENANT)),
        base_url: format!("http://{addr}"),
        service_token: SecretString::from("gateway-service-token"),
        http: reqwest::Client::new(),
    };
    (client, server)
}

fn allowed() -> serde_json::Value {
    serde_json::json!({ "data": {
        "allowed": true,
        "remainingTokens": 1000,
        "code": null,
        "limit": null
    } })
}

const DEPLOYMENT_TENANT: uuid::Uuid =
    uuid::Uuid::from_u128(0x1111_0000_0000_4000_8000_0000_0000_0001);

fn desktop_user() -> AuthContext {
    AuthContext::oidc(AuthedUser::for_test_with_client(
        TenantId::new(DEPLOYMENT_TENANT),
        UserId::new(uuid::Uuid::new_v4()),
        "ellmgate-desktop",
    ))
    .with_client_type(Some("desktop"))
}

#[tokio::test]
async fn the_quota_check_body_is_exactly_the_contract_request() {
    let (client, server) = client_for(StatusCode::OK, allowed()).await;
    let quota = client
        .check_quota(&desktop_user(), "gpt-5")
        .await
        .expect("quota");
    assert!(quota.allowed);
    let seen = server.seen.lock().unwrap();
    assert_eq!(seen.len(), 1);
    assert_eq!(seen[0], serde_json::json!({ "modelId": "gpt-5" }));
}

#[tokio::test]
async fn a_quota_reply_outside_the_contract_is_an_unavailable_console() {
    let (client, _server) = client_for(
        StatusCode::OK,
        serde_json::json!({ "allowed": true, "name": "Team" }),
    )
    .await;
    assert!(client.check_quota(&desktop_user(), "gpt-5").await.is_err());
}

#[tokio::test]
async fn the_quota_check_names_the_user_in_the_path_and_no_tenant_anywhere() {
    let (client, server) = client_for(StatusCode::OK, allowed()).await;
    client
        .check_quota(&desktop_user(), "gpt-5")
        .await
        .expect("quota");
    let seen = server.seen.lock().unwrap();
    assert!(!seen[0].as_object().unwrap().contains_key("tenantId"));
    assert!(!seen[0].to_string().contains(&DEPLOYMENT_TENANT.to_string()));
}

#[tokio::test]
async fn a_call_scoped_to_a_foreign_tenant_never_reaches_the_console() {
    let (client, server) = client_for(StatusCode::OK, serde_json::json!({ "allowed": true })).await;
    let foreign = AuthContext::oidc(AuthedUser::for_test_with_client(
        TenantId::new(uuid::Uuid::new_v4()),
        UserId::new(uuid::Uuid::new_v4()),
        "ellmgate-desktop",
    ));
    let result = client.check_quota(&foreign, "gpt-5").await;
    assert!(matches!(result, Err(GatewayError::Unauthenticated)));
    assert!(server.seen.lock().unwrap().is_empty());
}

#[tokio::test]
async fn a_suspended_denial_in_a_200_body_maps_to_account_suspended() {
    let (client, _server) = client_for(
        StatusCode::OK,
        serde_json::json!({ "data": {
            "allowed": false,
            "remainingTokens": 0,
            "code": "account_suspended",
            "limit": null
        } }),
    )
    .await;
    let quota = client
        .check_quota(&desktop_user(), "gpt-5")
        .await
        .expect("quota");
    assert!(!quota.allowed);
    assert!(matches!(quota.refusal(), ForbiddenReason::AccountSuspended));
}

#[tokio::test]
async fn a_suspended_denial_sent_as_403_maps_to_account_suspended() {
    let (client, _server) = client_for(
        StatusCode::FORBIDDEN,
        serde_json::json!({ "error": {
            "code": "account_suspended",
            "message": "Your account has been suspended by your organisation.",
            "status": 403
        } }),
    )
    .await;
    let quota = client
        .check_quota(&desktop_user(), "gpt-5")
        .await
        .expect("quota");
    assert!(!quota.allowed);
    assert!(quota.is_account_suspended());
}

#[tokio::test]
async fn any_other_403_stays_an_unavailable_console() {
    let (client, _server) = client_for(
        StatusCode::FORBIDDEN,
        serde_json::json!({ "error": { "code": "forbidden", "message": "nope", "status": 403 } }),
    )
    .await;
    let result = client.check_quota(&desktop_user(), "gpt-5").await;
    assert!(matches!(result, Err(GatewayError::AdminConsoleUnavailable)));
}

#[tokio::test]
async fn a_quota_denial_without_the_suspended_code_stays_quota_exceeded() {
    let (client, _server) = client_for(
        StatusCode::OK,
        serde_json::json!({ "data": {
            "allowed": false,
            "remainingTokens": 0,
            "code": "quota_exceeded",
            "limit": { "name": "Team", "kind": "cost", "blockedUntil": null }
        } }),
    )
    .await;
    let quota = client
        .check_quota(&desktop_user(), "gpt-5")
        .await
        .expect("quota");
    assert!(matches!(quota.refusal(), ForbiddenReason::Quota(_)));
}
