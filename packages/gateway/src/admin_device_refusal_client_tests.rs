use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::IntoResponse;
use axum::routing::post;
use axum::{Json, Router};
use gateway_core::device_refusal::{
    DeviceClientIssuer, DeviceRefusalClient, DeviceRefusalOutcome, DeviceRefusalReason,
};
use secrecy::SecretString;
use tokio::net::TcpListener;
use tokio_util::sync::CancellationToken;

use super::*;
use crate::device_assertion::audit::{
    AdminRefusalSink, Occurrence, RefusalAudit, RefusalSink, deliver,
};

const SERVICE_TOKEN: &str = "gateway-service-token";
const AT: u64 = 1_800_000_000;

type Seen = (Option<String>, serde_json::Value);

#[derive(Clone)]
struct ConsoleStub {
    status: StatusCode,
    seen: Arc<Mutex<Vec<Seen>>>,
}

impl ConsoleStub {
    fn bodies(&self) -> Vec<serde_json::Value> {
        self.seen
            .lock()
            .map(|seen| seen.iter().map(|(_, body)| body.clone()).collect())
            .unwrap_or_default()
    }

    fn authorizations(&self) -> Vec<Option<String>> {
        self.seen
            .lock()
            .map(|seen| seen.iter().map(|(auth, _)| auth.clone()).collect())
            .unwrap_or_default()
    }
}

async fn refusals_handler(
    State(stub): State<ConsoleStub>,
    headers: HeaderMap,
    Json(body): Json<serde_json::Value>,
) -> impl IntoResponse {
    let authorization = headers
        .get("authorization")
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    if let Ok(mut seen) = stub.seen.lock() {
        seen.push((authorization, body));
    }
    (
        stub.status,
        Json(serde_json::json!({ "data": { "accepted": 0, "rejected": 0 } })),
    )
}

async fn heartbeat_handler(
    State(stub): State<ConsoleStub>,
    headers: HeaderMap,
    Json(body): Json<serde_json::Value>,
) -> impl IntoResponse {
    let authorization = headers
        .get("authorization")
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    if let Ok(mut seen) = stub.seen.lock() {
        seen.push((authorization, body));
    }
    (
        stub.status,
        Json(serde_json::json!({ "data": { "accepted": 1 } })),
    )
}

async fn console(status: StatusCode) -> Option<(HttpAdminClient, ConsoleStub)> {
    let stub = ConsoleStub {
        status,
        seen: Arc::default(),
    };
    let app = Router::new()
        .route(
            "/internal/v1/gateway/device-refusals",
            post(refusals_handler),
        )
        .route(
            "/internal/v1/gateway/device-refusals/heartbeats",
            post(heartbeat_handler),
        )
        .with_state(stub.clone());
    let listener = TcpListener::bind("127.0.0.1:0").await.ok()?;
    let addr: SocketAddr = listener.local_addr().ok()?;
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    let client = HttpAdminClient {
        outbox: None,
        audit_outbox: None,
        deployment_tenant: None,
        base_url: format!("http://{addr}"),
        service_token: SecretString::from(SERVICE_TOKEN),
        http: reqwest::Client::new(),
    };
    Some((client, stub))
}

fn report_occurrence(user: u128) -> Occurrence {
    Occurrence {
        user_id: uuid::Uuid::from_u128(user),
        reason: DeviceRefusalReason::AttestationStale,
        outcome: DeviceRefusalOutcome::WouldRefuse,
        enrollment_id: Some(uuid::Uuid::from_u128(0xE0)),
        user_key_id: Some(uuid::Uuid::from_u128(0xE1)),
        client: Some(DeviceRefusalClient {
            issuer: DeviceClientIssuer::Local,
            client_id: "ellmgate-desktop".to_string(),
        }),
    }
}

#[tokio::test]
async fn report_and_enforce_records_reach_the_console_ingest_with_the_service_token() {
    let Some((client, stub)) = console(StatusCode::ACCEPTED).await else {
        panic!("console stub");
    };
    let (audit, queue) = RefusalAudit::channel(16);
    let start = Instant::now();
    let report = report_occurrence(1);
    audit.record(&report, AT, start);
    audit.record(&report, AT + 3, start);
    audit.record(&report, AT + 9, start);
    let enforce = Occurrence {
        outcome: DeviceRefusalOutcome::Refused,
        reason: DeviceRefusalReason::Revoked,
        client: None,
        ..report_occurrence(2)
    };
    audit.record(&enforce, AT, start);
    let cancel = CancellationToken::new();
    cancel.cancel();
    let sink: Arc<dyn RefusalSink> = Arc::new(AdminRefusalSink(Arc::new(client)));
    assert!(tokio::spawn(deliver(queue, sink, cancel)).await.is_ok());

    assert!(
        stub.authorizations()
            .iter()
            .all(|auth| auth.as_deref() == Some("Bearer gateway-service-token"))
    );
    let events: Vec<serde_json::Value> = stub
        .bodies()
        .iter()
        .flat_map(|body| body["events"].as_array().cloned().unwrap_or_default())
        .collect();
    assert_eq!(events.len(), 3);
    let report_total: u64 = events
        .iter()
        .filter(|event| event["outcome"] == "would_refuse")
        .map(|event| event["count"].as_u64().unwrap_or(0))
        .sum();
    assert_eq!(report_total, 3);
    let tail = events
        .iter()
        .find(|event| event["count"] == 2)
        .unwrap_or_else(|| panic!("aggregated tail: {events:?}"));
    assert_eq!(tail["occurredAt"], "2027-01-15T08:00:03.000Z");
    assert_eq!(tail["lastOccurredAt"], "2027-01-15T08:00:09.000Z");
    assert_eq!(tail["client"]["clientId"], "ellmgate-desktop");
    let refused = events
        .iter()
        .find(|event| event["outcome"] == "refused")
        .unwrap_or_else(|| panic!("enforce refusal: {events:?}"));
    assert_eq!(refused["reason"], "revoked");
    assert!(refused.get("client").is_none());
    assert_eq!(refused["count"], 1);
    for event in &events {
        let text = event.to_string();
        assert!(!text.contains(SERVICE_TOKEN));
        assert!(!text.contains("Bearer"));
    }
}

#[tokio::test]
async fn a_console_that_refuses_the_batch_drops_it_and_counts_the_drop() {
    let Some((client, stub)) = console(StatusCode::BAD_REQUEST).await else {
        panic!("console stub");
    };
    let (audit, queue) = RefusalAudit::channel(16);
    audit.record(&report_occurrence(3), AT, Instant::now());
    let before = crate::device_assertion::metrics::audit_dropped_count();
    let cancel = CancellationToken::new();
    cancel.cancel();
    let sink: Arc<dyn RefusalSink> = Arc::new(AdminRefusalSink(Arc::new(client)));
    assert!(tokio::spawn(deliver(queue, sink, cancel)).await.is_ok());
    let batches = stub
        .bodies()
        .iter()
        .filter(|body| body.get("events").is_some())
        .count();
    assert_eq!(batches, 1);
    assert!(crate::device_assertion::metrics::audit_dropped_count() > before);
}

fn sample_heartbeat() -> gateway_core::device_heartbeat::DeviceAuditHeartbeat {
    use gateway_core::device_heartbeat::{
        DEVICE_AUDIT_REPORTING_VERSION, DeviceAuditHeartbeat, HeartbeatDropped, HeartbeatEvaluated,
    };
    DeviceAuditHeartbeat {
        instance_id: "gw:test:000000000001".to_string(),
        gateway_version: "0.1.0".to_string(),
        reporting_version: DEVICE_AUDIT_REPORTING_VERSION,
        window_start: "2027-01-15T08:00:00.000Z".to_string(),
        window_end: "2027-01-15T08:10:00.000Z".to_string(),
        evaluated: HeartbeatEvaluated {
            enforce: 0,
            report: 12,
        },
        refused: 0,
        would_refuse: 2,
        dropped: HeartbeatDropped {
            queue_full: 0,
            window_cap: 0,
            delivery_failed: 1,
        },
        dropped_requests: 4,
    }
}

#[tokio::test]
async fn the_heartbeat_reaches_the_console_ingest_with_the_service_token() {
    let Some((client, stub)) = console(StatusCode::ACCEPTED).await else {
        panic!("console stub");
    };
    let sink = AdminRefusalSink(Arc::new(client));
    assert!(sink.heartbeat(&sample_heartbeat()).await.is_ok());
    assert_eq!(
        stub.authorizations(),
        vec![Some("Bearer gateway-service-token".to_string())]
    );
    let body = stub.bodies().pop().unwrap_or_default();
    assert_eq!(body["instanceId"], "gw:test:000000000001");
    assert_eq!(body["evaluated"]["report"], 12);
    assert_eq!(body["dropped"]["deliveryFailed"], 1);
    assert!(!body.to_string().contains(SERVICE_TOKEN));
}

#[tokio::test]
async fn a_heartbeat_the_console_refuses_or_throttles_is_reported_as_undelivered() {
    for status in [
        StatusCode::BAD_REQUEST,
        StatusCode::TOO_MANY_REQUESTS,
        StatusCode::SERVICE_UNAVAILABLE,
    ] {
        let Some((client, _stub)) = console(status).await else {
            panic!("console stub");
        };
        let sink = AdminRefusalSink(Arc::new(client));
        assert!(
            sink.heartbeat(&sample_heartbeat()).await.is_err(),
            "{status}"
        );
    }
}

#[tokio::test]
async fn a_throttled_refusal_batch_counts_as_a_delivery_failure_in_the_next_heartbeat() {
    let Some((client, stub)) = console(StatusCode::TOO_MANY_REQUESTS).await else {
        panic!("console stub");
    };
    let (audit, queue) = RefusalAudit::channel(16);
    let stats = queue.counts_handle();
    audit.record(&report_occurrence(5), AT, Instant::now());
    let cancel = CancellationToken::new();
    cancel.cancel();
    let sink: Arc<dyn RefusalSink> = Arc::new(AdminRefusalSink(Arc::new(client)));
    assert!(tokio::spawn(deliver(queue, sink, cancel)).await.is_ok());
    assert_eq!(stats.snapshot().dropped_delivery_failed, 1);
    assert_eq!(stats.snapshot().dropped_requests, 1);
    assert_eq!(
        stub.bodies().len(),
        2,
        "the batch and the heartbeat were both tried"
    );
}
