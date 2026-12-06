use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use async_trait::async_trait;
use gateway_core::device_refusal::{
    DeviceClientIssuer, DeviceRefusalClient, DeviceRefusalEvent, DeviceRefusalOutcome,
    DeviceRefusalReason, MAX_REFUSAL_EVENT_COUNT,
};
use tokio_util::sync::CancellationToken;

use gateway_core::device_heartbeat::DeviceAuditHeartbeat;

use super::{
    AGGREGATION_WINDOW, MAX_BATCH, Occurrence, QUEUE_CAPACITY, Recorded, RefusalAudit, RefusalSink,
    deliver, format_instant,
};
use crate::error::{GatewayError, Result};

const AT: u64 = 1_800_000_000;

fn occurrence(user: u128, reason: DeviceRefusalReason) -> Occurrence {
    Occurrence {
        user_id: uuid::Uuid::from_u128(user),
        reason,
        outcome: DeviceRefusalOutcome::Refused,
        enrollment_id: None,
        user_key_id: None,
        client: None,
    }
}

fn would_refuse(user: u128, enrollment: Option<u128>) -> Occurrence {
    Occurrence {
        outcome: DeviceRefusalOutcome::WouldRefuse,
        enrollment_id: enrollment.map(uuid::Uuid::from_u128),
        user_key_id: enrollment.map(|id| uuid::Uuid::from_u128(id + 1)),
        client: Some(DeviceRefusalClient {
            issuer: DeviceClientIssuer::Enterprise,
            client_id: "ellmgate-tui".to_string(),
        }),
        ..occurrence(user, DeviceRefusalReason::Asserted)
    }
}

#[derive(Default)]
struct MemorySink {
    batches: Mutex<Vec<Vec<DeviceRefusalEvent>>>,
    fail: bool,
}

impl MemorySink {
    fn delivered(&self) -> Vec<DeviceRefusalEvent> {
        self.batches
            .lock()
            .map(|batches| batches.iter().flatten().cloned().collect())
            .unwrap_or_default()
    }

    fn sizes(&self) -> Vec<usize> {
        self.batches
            .lock()
            .map(|batches| batches.iter().map(Vec::len).collect())
            .unwrap_or_default()
    }
}

#[async_trait]
impl RefusalSink for MemorySink {
    async fn post(&self, events: &[DeviceRefusalEvent]) -> Result<()> {
        if let Ok(mut batches) = self.batches.lock() {
            batches.push(events.to_vec());
        }
        if self.fail {
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        Ok(())
    }

    async fn heartbeat(&self, _heartbeat: &DeviceAuditHeartbeat) -> Result<()> {
        Ok(())
    }
}

#[test]
fn the_first_occurrence_is_queued_at_once_and_repeats_are_counted_into_the_window() {
    let (audit, mut queue) = RefusalAudit::channel(16);
    let start = Instant::now();
    let key = would_refuse(1, Some(10));
    assert_eq!(audit.record(&key, AT, start), Recorded::Queued);
    for second in 1..=40 {
        assert_eq!(
            audit.record(&key, AT + second, start + Duration::from_secs(second)),
            Recorded::Aggregated
        );
    }
    let first = queue.try_recv().unwrap_or_else(|_| panic!("first queued"));
    assert_eq!(first.count, 1);
    assert_eq!(first.outcome, DeviceRefusalOutcome::WouldRefuse);
    assert_eq!(first.last_occurred_at, None);
    assert_eq!(first.occurred_at, format_instant(AT).unwrap_or_default());
    assert!(
        queue.try_recv().is_err(),
        "repeats are not queued one by one"
    );
    assert!(
        queue
            .drain_expired(start + Duration::from_secs(60))
            .is_empty()
    );
    let tails = queue.drain_expired(start + AGGREGATION_WINDOW);
    assert_eq!(tails.len(), 1);
    let tail = &tails[0];
    assert_eq!(tail.count, 40);
    assert_eq!(tail.occurred_at, format_instant(AT + 1).unwrap_or_default());
    assert_eq!(
        tail.last_occurred_at,
        format_instant(AT + 40),
        "the tail spans the counted occurrences"
    );
    assert_eq!(tail.enrollment_id, key.enrollment_id);
    assert_eq!(tail.client, key.client);
    assert_eq!(queue.open_windows(), 0);
}

#[test]
fn a_window_with_no_repeats_closes_without_a_tail() {
    let (audit, queue) = RefusalAudit::channel(16);
    let start = Instant::now();
    assert_eq!(
        audit.record(&occurrence(1, DeviceRefusalReason::Revoked), AT, start),
        Recorded::Queued
    );
    assert!(queue.drain_expired(start + AGGREGATION_WINDOW).is_empty());
    assert_eq!(queue.open_windows(), 0);
}

#[test]
fn windows_are_kept_apart_by_user_device_reason_outcome_and_client() {
    let (audit, _queue) = RefusalAudit::channel(64);
    let start = Instant::now();
    let base = would_refuse(1, Some(10));
    let variants = [
        base.clone(),
        Occurrence {
            user_id: uuid::Uuid::from_u128(2),
            ..base.clone()
        },
        would_refuse(1, Some(20)),
        would_refuse(1, None),
        Occurrence {
            reason: DeviceRefusalReason::AttestationStale,
            ..base.clone()
        },
        Occurrence {
            outcome: DeviceRefusalOutcome::Refused,
            ..base.clone()
        },
        Occurrence {
            client: Some(DeviceRefusalClient {
                issuer: DeviceClientIssuer::Local,
                client_id: "ellmgate-tui".to_string(),
            }),
            ..base.clone()
        },
        Occurrence {
            client: None,
            ..base
        },
    ];
    for variant in &variants {
        assert_eq!(audit.record(variant, AT, start), Recorded::Queued);
    }
}

#[test]
fn an_occurrence_after_the_window_emits_the_old_tail_and_opens_a_new_window() {
    let (audit, mut queue) = RefusalAudit::channel(16);
    let start = Instant::now();
    let key = occurrence(1, DeviceRefusalReason::NoDevice);
    audit.record(&key, AT, start);
    audit.record(&key, AT + 5, start + Duration::from_secs(5));
    audit.record(&key, AT + 6, start + Duration::from_secs(6));
    assert_eq!(
        audit.record(
            &key,
            AT + 700,
            start + AGGREGATION_WINDOW + Duration::from_secs(1)
        ),
        Recorded::Queued
    );
    let delivered: Vec<DeviceRefusalEvent> = std::iter::from_fn(|| queue.try_recv().ok()).collect();
    let counts: Vec<u32> = delivered.iter().map(|event| event.count).collect();
    assert_eq!(counts, vec![1, 2, 1]);
    assert_eq!(
        delivered[1].last_occurred_at,
        format_instant(AT + 6),
        "the old window's tail precedes the new first occurrence"
    );
}

#[test]
fn the_count_saturates_at_the_shared_cap() {
    let (audit, queue) = RefusalAudit::channel(4);
    let start = Instant::now();
    let key = occurrence(1, DeviceRefusalReason::Replayed);
    audit.record(&key, AT, start);
    audit.windows.with_window(key.view(), |window| {
        window.pending = MAX_REFUSAL_EVENT_COUNT - 1;
        window.first_pending = AT;
        window.last_pending = AT;
    });
    audit.record(&key, AT + 1, start + Duration::from_secs(1));
    audit.record(&key, AT + 2, start + Duration::from_secs(2));
    let tails = queue.drain_expired(start + AGGREGATION_WINDOW);
    assert_eq!(tails[0].count, MAX_REFUSAL_EVENT_COUNT);
}

#[test]
fn a_full_window_map_drops_new_keys_and_counts_them_instead_of_growing() {
    let (audit, queue) = RefusalAudit::channel_with(QUEUE_CAPACITY, 3);
    let start = Instant::now();
    for user in 0..3_u128 {
        assert_eq!(
            audit.record(&occurrence(user, DeviceRefusalReason::Malformed), AT, start),
            Recorded::Queued
        );
    }
    let before = super::super::metrics::audit_dropped_count();
    let fresh = occurrence(u128::MAX, DeviceRefusalReason::Replayed);
    assert_eq!(
        audit.record(&fresh, AT, start + Duration::from_secs(1)),
        Recorded::Dropped
    );
    assert!(super::super::metrics::audit_dropped_count() > before);
    assert_eq!(queue.open_windows(), 3);
    let later = start + AGGREGATION_WINDOW + Duration::from_secs(60);
    assert_eq!(audit.record(&fresh, AT, later), Recorded::Queued);
    assert_eq!(
        queue.open_windows(),
        1,
        "expired windows are swept when full"
    );
}

#[test]
fn a_full_queue_drops_and_counts_instead_of_blocking_the_request() {
    let (audit, _queue) = RefusalAudit::channel(QUEUE_CAPACITY);
    let start = Instant::now();
    let before = super::super::metrics::audit_dropped_count();
    let mut dropped = 0;
    for user in 0..=QUEUE_CAPACITY as u128 {
        if audit.record(&occurrence(user, DeviceRefusalReason::Revoked), AT, start)
            == Recorded::Dropped
        {
            dropped += 1;
        }
    }
    assert_eq!(dropped, 1);
    assert!(super::super::metrics::audit_dropped_count() > before);
}

#[test]
fn repeats_are_counted_in_the_aggregated_metric() {
    let (audit, _queue) = RefusalAudit::channel(4);
    let start = Instant::now();
    let key = occurrence(77, DeviceRefusalReason::NoDevice);
    audit.record(&key, AT, start);
    let before = super::super::metrics::audit_aggregated_count();
    audit.record(&key, AT, start);
    assert!(super::super::metrics::audit_aggregated_count() > before);
}

#[test]
fn a_disabled_audit_records_nothing() {
    assert_eq!(
        RefusalAudit::disabled().record(
            &occurrence(1, DeviceRefusalReason::Revoked),
            AT,
            Instant::now()
        ),
        Recorded::Disabled
    );
}

#[tokio::test]
async fn queued_refusals_and_open_tails_are_delivered_and_flushed_on_shutdown() {
    let (audit, queue) = RefusalAudit::channel(16);
    let sink = Arc::new(MemorySink::default());
    let cancel = CancellationToken::new();
    let start = Instant::now();
    let key = would_refuse(1, Some(10));
    audit.record(&key, AT, start);
    audit.record(&key, AT + 1, start);
    audit.record(&key, AT + 2, start);
    audit.record(&occurrence(2, DeviceRefusalReason::NoDevice), AT, start);
    cancel.cancel();
    let worker = tokio::spawn(deliver(queue, sink.clone(), cancel.clone()));
    assert!(worker.await.is_ok());
    let delivered = sink.delivered();
    assert_eq!(delivered.len(), 3);
    let total: u32 = delivered
        .iter()
        .filter(|event| event.user_id == key.user_id)
        .map(|event| event.count)
        .sum();
    assert_eq!(total, 3, "no occurrence is lost at shutdown");
}

#[tokio::test]
async fn a_large_backlog_is_posted_in_batches_the_console_accepts() {
    let (audit, queue) = RefusalAudit::channel(QUEUE_CAPACITY);
    let sink = Arc::new(MemorySink::default());
    let cancel = CancellationToken::new();
    let start = Instant::now();
    for user in 0..250_u128 {
        audit.record(&occurrence(user, DeviceRefusalReason::Revoked), AT, start);
        audit.record(&occurrence(user, DeviceRefusalReason::Revoked), AT, start);
    }
    cancel.cancel();
    assert!(
        tokio::spawn(deliver(queue, sink.clone(), cancel))
            .await
            .is_ok()
    );
    assert!(sink.sizes().iter().all(|size| *size <= MAX_BATCH));
    assert_eq!(sink.delivered().len(), 500);
}

#[tokio::test]
async fn an_undeliverable_batch_is_dropped_and_counted() {
    let (audit, queue) = RefusalAudit::channel(16);
    let sink = Arc::new(MemorySink {
        fail: true,
        ..MemorySink::default()
    });
    let cancel = CancellationToken::new();
    audit.record(
        &occurrence(9, DeviceRefusalReason::Revoked),
        AT,
        Instant::now(),
    );
    let before = super::super::metrics::audit_dropped_count();
    cancel.cancel();
    assert!(tokio::spawn(deliver(queue, sink, cancel)).await.is_ok());
    assert!(super::super::metrics::audit_dropped_count() > before);
}

#[test]
fn the_audit_record_carries_only_allowlisted_fields() {
    let (audit, mut queue) = RefusalAudit::channel(4);
    audit.record(&would_refuse(1, Some(10)), AT, Instant::now());
    let record = queue.try_recv().unwrap_or_else(|_| panic!("queued"));
    let json = serde_json::to_value(&record).unwrap_or_default();
    let mut keys: Vec<&str> = json
        .as_object()
        .map(|map| map.keys().map(String::as_str).collect())
        .unwrap_or_default();
    keys.sort_unstable();
    assert_eq!(
        keys,
        vec![
            "client",
            "count",
            "enrollmentId",
            "occurredAt",
            "outcome",
            "reason",
            "userId",
            "userKeyId"
        ]
    );
    assert_eq!(json["reason"], "asserted");
    assert_eq!(json["outcome"], "would_refuse");
    assert_eq!(json["client"]["issuer"], "enterprise");
    let mut client_keys: Vec<&str> = json["client"]
        .as_object()
        .map(|map| map.keys().map(String::as_str).collect())
        .unwrap_or_default();
    client_keys.sort_unstable();
    assert_eq!(client_keys, vec!["clientId", "issuer"]);
}

#[test]
fn the_client_id_bound_matches_the_shared_fixture()
-> std::result::Result<(), Box<dyn std::error::Error>> {
    let fixture: serde_json::Value = serde_json::from_str(include_str!(
        "../../../platform-core/test/fixtures/enrollment/gateway-device-refusal-events.json"
    ))?;
    assert_eq!(
        fixture["maxClientIdLength"].as_u64(),
        u64::try_from(crate::device_policy::MAX_CLIENT_ID_LEN).ok()
    );
    Ok(())
}
