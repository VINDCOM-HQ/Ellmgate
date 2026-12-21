use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::Router;
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::routing::post;

use super::*;
use crate::ids::{TenantId, UserId};

type SeenDeliveries = Arc<Mutex<Vec<(Option<String>, serde_json::Value)>>>;

#[derive(Clone, Default)]
struct Recorder {
    statuses: Arc<Mutex<Vec<StatusCode>>>,
    seen: SeenDeliveries,
}

async fn handle(
    State(recorder): State<Recorder>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> (StatusCode, String) {
    let key = headers
        .get(IDEMPOTENCY_KEY_HEADER)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    let json: serde_json::Value = serde_json::from_slice(&body).expect("json body");
    recorder.seen.lock().unwrap().push((key, json));
    let mut statuses = recorder.statuses.lock().unwrap();
    let status = if statuses.is_empty() {
        StatusCode::OK
    } else {
        statuses.remove(0)
    };
    let reason = if status.is_success() {
        String::from(r#"{"data":{"duplicate":false}}"#)
    } else {
        String::from(r#"{"error":"session_id: Invalid input: expected string, received null"}"#)
    };
    (status, reason)
}

async fn serve(statuses: Vec<StatusCode>) -> (String, Recorder) {
    let recorder = Recorder {
        statuses: Arc::new(Mutex::new(statuses)),
        seen: Arc::default(),
    };
    let app = Router::new()
        .route("/record", post(handle))
        .with_state(recorder.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    (format!("http://{addr}/record"), recorder)
}

fn record(request_id: Option<&str>) -> UsageRecord {
    UsageRecord {
        tenant_id: TenantId::new(uuid::Uuid::new_v4()),
        user_id: UserId::new(uuid::Uuid::new_v4()),
        model_id: "m".into(),
        provider_id: "p".into(),
        input_tokens: 10,
        output_tokens: 5,
        reasoning_tokens: 0,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
        agent_id: None,
        session_id: None,
        request_id: request_id.map(str::to_string),
        duration_ms: None,
        client_id: Some("ellmgate-agent".into()),
        client_type: Some("vscode".into()),
        usage_source: None,
        persona_name: None,
        occurred_at: chrono::Utc::now(),
        measurement_source: crate::admin::UsageMeasurement::Reported,
        reservation_id: None,
        idempotency_key: None,
    }
}

const FAST: [Duration; 2] = [Duration::from_millis(1), Duration::from_millis(1)];

#[tokio::test]
async fn a_transient_failure_is_retried_with_the_same_idempotency_key() {
    let (url, recorder) = serve(vec![
        StatusCode::SERVICE_UNAVAILABLE,
        StatusCode::BAD_GATEWAY,
    ])
    .await;
    let keyed = UsageRecord {
        occurred_at: chrono::Utc::now(),
        measurement_source: crate::admin::UsageMeasurement::Reported,
        reservation_id: None,
        idempotency_key: Some("attempt-7".into()),
        ..record(Some("trace-7"))
    };
    let result =
        deliver_usage_record(&reqwest::Client::new(), &url, "Bearer t", keyed, &FAST).await;
    assert!(result.is_ok());
    let seen = recorder.seen.lock().unwrap();
    assert_eq!(seen.len(), 3);
    for (key, body) in seen.iter() {
        assert_eq!(key.as_deref(), Some("attempt-7"));
        assert_eq!(body["requestId"], "trace-7");
        assert_eq!(body["clientId"], "ellmgate-agent");
        assert_eq!(body["clientType"], "vscode");
    }
}

#[tokio::test]
async fn two_records_sharing_a_request_id_are_sent_with_distinct_keys() {
    let (url, recorder) = serve(Vec::new()).await;
    for _ in 0..2 {
        let result = deliver_usage_record(
            &reqwest::Client::new(),
            &url,
            "Bearer t",
            record(Some("turn-1")),
            &FAST,
        )
        .await;
        assert!(result.is_ok());
    }
    let seen = recorder.seen.lock().unwrap();
    assert_eq!(seen.len(), 2);
    assert_ne!(seen[0].0, seen[1].0);
    assert!(
        seen.iter()
            .all(|(key, body)| key.is_some() && body["requestId"] == "turn-1")
    );
}

#[tokio::test]
async fn a_record_without_a_request_id_gets_one_stable_minted_key_across_retries() {
    let (url, recorder) = serve(vec![StatusCode::INTERNAL_SERVER_ERROR]).await;
    let result = deliver_usage_record(
        &reqwest::Client::new(),
        &url,
        "Bearer t",
        record(None),
        &FAST,
    )
    .await;
    assert!(result.is_ok());
    let seen = recorder.seen.lock().unwrap();
    assert_eq!(seen.len(), 2);
    let first = seen[0].0.clone().expect("minted key");
    assert_eq!(seen[1].0.as_deref(), Some(first.as_str()));
    assert!(seen[0].1["requestId"].is_null());
}

#[tokio::test]
async fn a_client_error_is_not_retried() {
    let (url, recorder) = serve(vec![StatusCode::BAD_REQUEST]).await;
    let result = deliver_usage_record(
        &reqwest::Client::new(),
        &url,
        "Bearer t",
        record(Some("r")),
        &FAST,
    )
    .await;
    assert!(matches!(
        result,
        Err(DeliveryFailure::Rejected { status: 400, .. })
    ));
    assert_eq!(recorder.seen.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn a_rejection_carries_the_console_reason_so_it_can_be_logged() {
    let (url, _recorder) = serve(vec![StatusCode::BAD_REQUEST]).await;
    let result = deliver_usage_record(
        &reqwest::Client::new(),
        &url,
        "Bearer t",
        record(Some("r")),
        &FAST,
    )
    .await;
    match result {
        Err(DeliveryFailure::Rejected { reason, .. }) => {
            assert!(reason.contains("session_id: Invalid input"), "{reason}");
        }
        other => panic!("expected a rejection, got {other:?}"),
    }
}

#[test]
fn a_rejection_reason_is_bounded_and_printable() {
    let reason = rejection_reason(&format!("bad\u{0}\n{}", "x".repeat(4096)));
    assert!(
        reason.len() <= MAX_REJECTION_REASON_BYTES,
        "{}",
        reason.len()
    );
    assert!(reason.chars().all(|c| !c.is_control()), "{reason:?}");
    assert!(reason.starts_with("bad"));
}

#[tokio::test]
async fn a_record_leaves_out_optional_fields_it_has_no_value_for() {
    let (url, recorder) = serve(Vec::new()).await;
    let result = deliver_usage_record(
        &reqwest::Client::new(),
        &url,
        "Bearer t",
        record(None),
        &FAST,
    )
    .await;
    assert!(result.is_ok());
    let seen = recorder.seen.lock().unwrap();
    let body = seen[0].1.as_object().expect("object body");
    for absent in [
        "sessionId",
        "requestId",
        "durationMs",
        "reservationId",
        "agentId",
        "personaName",
    ] {
        assert!(
            !body.contains_key(absent),
            "{absent} must be omitted: {body:?}"
        );
    }
}

async fn delivered_persona(persona_name: Option<&str>) -> Option<serde_json::Value> {
    let (url, recorder) = serve(Vec::new()).await;
    let sent = UsageRecord {
        persona_name: persona_name.map(str::to_string),
        ..record(Some("r"))
    };
    deliver_usage_record(&reqwest::Client::new(), &url, "Bearer t", sent, &FAST)
        .await
        .expect("delivered");
    let seen = recorder.seen.lock().unwrap();
    seen[0].1.get("personaName").cloned()
}

#[tokio::test]
async fn a_record_carries_the_persona_name_it_was_made_with() {
    assert_eq!(
        delivered_persona(Some("code-review")).await,
        Some(serde_json::json!("code-review"))
    );
}

#[tokio::test]
async fn a_persona_name_outside_the_rules_is_left_out_and_the_record_still_delivers() {
    for invalid in ["Code Review", "", "-x", &"p".repeat(129)] {
        assert_eq!(delivered_persona(Some(invalid)).await, None, "{invalid:?}");
    }
}

#[tokio::test]
async fn a_record_never_puts_the_tenant_or_user_on_the_wire() {
    let (url, recorder) = serve(Vec::new()).await;
    let sent = record(Some("r"));
    let tenant = sent.tenant_id.to_string();
    let user = sent.user_id.to_string();
    deliver_usage_record(&reqwest::Client::new(), &url, "Bearer t", sent, &FAST)
        .await
        .expect("delivered");
    let seen = recorder.seen.lock().unwrap();
    let body = seen[0].1.as_object().expect("object body");
    assert!(!body.contains_key("tenantId"), "{body:?}");
    assert!(!body.contains_key("userId"), "{body:?}");
    let rendered = seen[0].1.to_string();
    assert!(!rendered.contains(&tenant) && !rendered.contains(&user));
    assert_eq!(body["modelId"], "m");
    assert_eq!(body["clientId"], "ellmgate-agent");
}

#[tokio::test]
async fn retries_are_bounded() {
    let (url, recorder) = serve(vec![StatusCode::SERVICE_UNAVAILABLE; 10]).await;
    let result = deliver_usage_record(
        &reqwest::Client::new(),
        &url,
        "Bearer t",
        record(Some("r")),
        &FAST,
    )
    .await;
    assert!(result.is_err());
    assert_eq!(recorder.seen.lock().unwrap().len(), 3);
}

#[tokio::test]
async fn a_transport_failure_is_retried_then_reported() {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    drop(listener);
    let url = format!("http://{addr}/record");
    let result = deliver_usage_record(
        &reqwest::Client::new(),
        &url,
        "Bearer t",
        record(Some("r")),
        &FAST,
    )
    .await;
    assert!(matches!(
        result,
        Err(DeliveryFailure::Unavailable { retry_after: None })
    ));
}

#[test]
fn retryable_statuses_are_server_side_or_throttling_only() {
    assert!(is_retryable_status(StatusCode::SERVICE_UNAVAILABLE));
    assert!(is_retryable_status(StatusCode::TOO_MANY_REQUESTS));
    assert!(!is_retryable_status(StatusCode::REQUEST_TIMEOUT));
    assert!(!is_retryable_status(StatusCode::BAD_REQUEST));
    assert!(!is_retryable_status(StatusCode::FORBIDDEN));
}

#[test]
fn the_production_retry_schedule_is_short_and_bounded() {
    let total: Duration = USAGE_RETRY_DELAYS.iter().sum();
    assert!(total <= Duration::from_secs(2));
    assert_eq!(USAGE_RETRY_DELAYS.len(), 2);
}
