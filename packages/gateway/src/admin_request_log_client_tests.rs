use std::net::SocketAddr;

use axum::http::StatusCode;
use axum::routing::post;
use axum::{Json, Router};
use secrecy::SecretString;
use tokio::net::TcpListener;

use super::*;

fn record() -> RequestLogRecord {
    RequestLogRecord {
        request_id: uuid::Uuid::from_u128(2),
        trace_id: None,
        provider: "openai".into(),
        model: "gpt-test".into(),
        source_surface: "chat_nonstream".into(),
        integration_key_safe_ref: None,
        requester_safe_ref: None,
        outcome: "success".into(),
        error_class: "none".into(),
        error_code: None,
        latency_ms: Some(5),
        input_tokens: None,
        output_tokens: None,
        total_tokens: None,
        failover_used: None,
    }
}

async fn console(status: StatusCode, body: serde_json::Value) -> Option<HttpAdminClient> {
    let app = Router::new().route(
        "/internal/v1/gateway/request-logs",
        post(move || {
            let body = body.clone();
            async move { (status, Json(body)) }
        }),
    );
    let listener = TcpListener::bind("127.0.0.1:0").await.ok()?;
    let addr: SocketAddr = listener.local_addr().ok()?;
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    Some(HttpAdminClient {
        outbox: None,
        audit_outbox: None,
        deployment_tenant: None,
        base_url: format!("http://{addr}"),
        service_token: SecretString::from("gateway-service-token"),
        http: reqwest::Client::new(),
    })
}

#[tokio::test]
async fn a_403_with_the_licence_code_is_a_licence_refusal() {
    let Some(client) = console(
        StatusCode::FORBIDDEN,
        serde_json::json!({ "error": {
            "code": "license_required",
            "message": "This feature requires an Enterprise license.",
            "status": 403
        } }),
    )
    .await
    else {
        panic!("console stub");
    };
    assert!(matches!(
        client.record_request_log(record()).await,
        Err(GatewayError::Forbidden(
            crate::error::ForbiddenReason::License
        ))
    ));
}

#[tokio::test]
async fn a_403_without_the_licence_code_is_not_a_licence_refusal() {
    for body in [
        serde_json::json!({ "error": "Forbidden" }),
        serde_json::json!({ "error": { "code": "forbidden", "message": "x", "status": 403 } }),
        serde_json::json!({ "error": "x", "code": "license_required" }),
    ] {
        let Some(client) = console(StatusCode::FORBIDDEN, body).await else {
            panic!("console stub");
        };
        assert!(matches!(
            client.record_request_log(record()).await,
            Err(GatewayError::AdminConsoleUnavailable)
        ));
    }
}

#[tokio::test]
async fn an_accepted_request_log_is_ok() {
    let Some(client) = console(
        StatusCode::ACCEPTED,
        serde_json::json!({ "data": { "accepted": 1 } }),
    )
    .await
    else {
        panic!("console stub");
    };
    assert!(client.record_request_log(record()).await.is_ok());
}
