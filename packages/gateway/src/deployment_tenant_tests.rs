use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use axum::Router;
use axum::http::StatusCode;
use axum::response::IntoResponse;
use serde_json::json;
use tokio_util::sync::CancellationToken;

use super::*;

const TENANT: &str = "11111111-2222-4333-8444-555555555555";

async fn console(responses: Vec<StatusCode>) -> (String, Arc<AtomicUsize>) {
    let calls = Arc::new(AtomicUsize::new(0));
    let counter = calls.clone();
    let app = Router::new().route(
        "/internal/v1/gateway/deployment",
        axum::routing::get(move || {
            let counter = counter.clone();
            let responses = responses.clone();
            async move {
                let call = counter.fetch_add(1, Ordering::SeqCst);
                let status = responses
                    .get(call)
                    .copied()
                    .unwrap_or(*responses.last().expect("responses"));
                if status == StatusCode::OK {
                    (
                        status,
                        axum::Json(json!({ "data": { "tenantId": TENANT } })),
                    )
                        .into_response()
                } else {
                    (
                        status,
                        axum::Json(json!({ "error": "Deployment tenant is not configured" })),
                    )
                        .into_response()
                }
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind");
    let addr = listener.local_addr().expect("addr");
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    (format!("http://{addr}"), calls)
}

fn fast() -> Backoff {
    Backoff {
        first: Duration::from_millis(5),
        ceiling: Duration::from_millis(20),
    }
}

#[tokio::test]
async fn returns_the_tenant_as_soon_as_the_console_has_one() {
    let (base, calls) = console(vec![StatusCode::OK]).await;
    let tenant = wait_for_deployment_tenant(
        &reqwest::Client::new(),
        &base,
        "Bearer token",
        fast(),
        &CancellationToken::new(),
    )
    .await
    .expect("tenant");
    assert_eq!(tenant.to_string(), TENANT);
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn waits_while_first_run_setup_has_not_created_a_tenant() {
    let (base, calls) = console(vec![
        StatusCode::SERVICE_UNAVAILABLE,
        StatusCode::SERVICE_UNAVAILABLE,
        StatusCode::OK,
    ])
    .await;
    let tenant = wait_for_deployment_tenant(
        &reqwest::Client::new(),
        &base,
        "Bearer token",
        fast(),
        &CancellationToken::new(),
    )
    .await
    .expect("tenant");
    assert_eq!(tenant.to_string(), TENANT);
    assert_eq!(calls.load(Ordering::SeqCst), 3);
}

#[tokio::test]
async fn waits_while_the_console_is_not_running_yet() {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
    let addr = listener.local_addr().expect("addr");
    drop(listener);
    let cancel = CancellationToken::new();
    let stopper = cancel.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(100)).await;
        stopper.cancel();
    });
    let result = wait_for_deployment_tenant(
        &reqwest::Client::new(),
        &format!("http://{addr}"),
        "Bearer token",
        fast(),
        &cancel,
    )
    .await;
    assert!(matches!(result, Err(DeploymentTenantError::Cancelled)));
}

#[tokio::test]
async fn a_rejected_service_token_fails_immediately() {
    let (base, calls) = console(vec![StatusCode::UNAUTHORIZED]).await;
    let result = wait_for_deployment_tenant(
        &reqwest::Client::new(),
        &base,
        "Bearer wrong",
        fast(),
        &CancellationToken::new(),
    )
    .await;
    assert!(matches!(result, Err(DeploymentTenantError::Rejected(_))));
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}

#[test]
fn backoff_doubles_up_to_its_ceiling() {
    let backoff = Backoff {
        first: Duration::from_secs(1),
        ceiling: Duration::from_secs(30),
    };
    let delays: Vec<u64> = (0..7)
        .map(|attempt| backoff.delay(attempt).as_secs())
        .collect();
    assert_eq!(delays, vec![1, 2, 4, 8, 16, 30, 30]);
}
