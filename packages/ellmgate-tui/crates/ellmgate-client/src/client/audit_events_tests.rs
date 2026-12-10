use std::time::Duration;

use ellmgate_engine_api::Timestamp;
use ellmgate_engine_api::client_audit::{
    ClientAuditEvent, ClientAuditEventBatch, ClientAuditKind, ClientAuditReason,
};

use super::{AuditDelivery, delivery_of};
use crate::test_http::{one_shot, within};

fn batch() -> ClientAuditEventBatch {
    ClientAuditEventBatch {
        events: vec![ClientAuditEvent {
            kind: ClientAuditKind::LoginFailure,
            occurred_at: Timestamp::from_millis(1_796_000_000_000),
            reason: ClientAuditReason::parse("invalid_credentials").ok(),
        }],
    }
}

#[tokio::test]
async fn a_batch_is_posted_to_the_client_audit_route_as_the_tui() {
    let (url, task) = one_shot(202, "", r#"{"data":{"accepted":1}}"#).await;
    let client = crate::Client::new(url).with_basic_auth("ellmgate", "secret");
    assert_eq!(
        within(client.record_audit_events(&batch())).await,
        AuditDelivery::Delivered
    );
    let request = within(task).await.expect("request");
    assert!(request.starts_with("POST /api/v1/audit-events "));
    assert!(request.contains("x-ellmgate-client: tui/"));
    assert!(request.contains(r#""kind":"login_failure""#));
    assert!(request.contains(r#""reason":"invalid_credentials""#));
}

#[tokio::test]
async fn a_rate_limited_batch_is_retried_after_the_engine_asks() {
    let (url, _task) = one_shot(
        429,
        "Retry-After: 7\r\n",
        r#"{"error":{"code":"rate_limited","message":"Slow down","status":429,"retryAfterSeconds":7}}"#,
    )
    .await;
    let client = crate::Client::new(url);
    assert_eq!(
        within(client.record_audit_events(&batch())).await,
        AuditDelivery::Retry(Some(Duration::from_secs(7)))
    );
}

#[tokio::test]
async fn the_retry_after_header_is_used_when_the_body_has_no_delay() {
    let (url, _task) = one_shot(429, "Retry-After: 3\r\n", "{}").await;
    let client = crate::Client::new(url);
    assert_eq!(
        within(client.record_audit_events(&batch())).await,
        AuditDelivery::Retry(Some(Duration::from_secs(3)))
    );
}

#[tokio::test]
async fn an_invalid_batch_is_refused_and_not_retried() {
    let (url, _task) = one_shot(
        400,
        "",
        r#"{"error":{"code":"invalid_request","message":"Send between 1 and 20 audit events","status":400}}"#,
    )
    .await;
    let client = crate::Client::new(url);
    assert_eq!(
        within(client.record_audit_events(&batch())).await,
        AuditDelivery::Refused
    );
}

#[tokio::test]
async fn an_unreachable_engine_is_retried() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind");
    let url = format!("http://{}", listener.local_addr().expect("address"));
    drop(listener);
    let client = crate::Client::new(url);
    assert_eq!(
        within(client.record_audit_events(&batch())).await,
        AuditDelivery::Retry(None)
    );
}

#[test]
fn statuses_map_to_one_delivery_each() {
    assert_eq!(delivery_of(202, None), AuditDelivery::Delivered);
    assert_eq!(delivery_of(408, None), AuditDelivery::Retry(None));
    assert_eq!(
        delivery_of(429, Some(2)),
        AuditDelivery::Retry(Some(Duration::from_secs(2)))
    );
    assert_eq!(delivery_of(401, None), AuditDelivery::Refused);
    assert_eq!(delivery_of(413, None), AuditDelivery::Refused);
    assert_eq!(delivery_of(503, None), AuditDelivery::Retry(None));
}
