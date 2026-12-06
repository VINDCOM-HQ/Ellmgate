use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use async_trait::async_trait;
use gateway_core::device_heartbeat::{
    DEVICE_AUDIT_REPORTING_VERSION, DeviceAuditHeartbeat, MAX_HEARTBEAT_COUNTER,
};
use gateway_core::device_refusal::{
    DeviceClientIssuer, DeviceRefusalClient, DeviceRefusalEvent, DeviceRefusalOutcome,
    DeviceRefusalReason,
};
use tokio_util::sync::CancellationToken;

use super::{
    AGGREGATION_WINDOW, AuditIdentity, ClientRef, HeartbeatCounts, HeartbeatLedger, Occurrence,
    OccurrenceRef, Recorded, RefusalAudit, RefusalSink, build_heartbeat, deliver,
};
use crate::device_policy::PolicyMode;
use crate::error::{GatewayError, Result};

const AT: u64 = 1_800_000_000;

fn occurrence(user: u128, outcome: DeviceRefusalOutcome) -> Occurrence {
    Occurrence {
        user_id: uuid::Uuid::from_u128(user),
        reason: DeviceRefusalReason::NoDevice,
        outcome,
        enrollment_id: None,
        user_key_id: None,
        client: Some(DeviceRefusalClient {
            issuer: DeviceClientIssuer::Local,
            client_id: "ellmgate-desktop".to_string(),
        }),
    }
}

fn refused(user: u128) -> Occurrence {
    occurrence(user, DeviceRefusalOutcome::Refused)
}

fn identity() -> AuditIdentity {
    AuditIdentity {
        instance_id: "gw:test:000000000001".to_string(),
        gateway_version: "0.1.0".to_string(),
    }
}

#[derive(Default)]
struct RecordingSink {
    events: Mutex<Vec<DeviceRefusalEvent>>,
    heartbeats: Mutex<Vec<DeviceAuditHeartbeat>>,
    fail_events: bool,
    fail_heartbeats: bool,
}

impl RecordingSink {
    fn heartbeats(&self) -> Vec<DeviceAuditHeartbeat> {
        self.heartbeats
            .lock()
            .map(|beats| beats.clone())
            .unwrap_or_default()
    }
}

#[async_trait]
impl RefusalSink for RecordingSink {
    async fn post(&self, events: &[DeviceRefusalEvent]) -> Result<()> {
        if let Ok(mut seen) = self.events.lock() {
            seen.extend_from_slice(events);
        }
        if self.fail_events {
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        Ok(())
    }

    async fn heartbeat(&self, heartbeat: &DeviceAuditHeartbeat) -> Result<()> {
        if let Ok(mut seen) = self.heartbeats.lock() {
            seen.push(heartbeat.clone());
        }
        if self.fail_heartbeats {
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        Ok(())
    }
}

#[test]
fn every_audited_request_is_counted_by_outcome_including_aggregated_repeats() {
    let (audit, queue) = RefusalAudit::channel(16);
    let start = Instant::now();
    let report = occurrence(1, DeviceRefusalOutcome::WouldRefuse);
    for _ in 0..3 {
        audit.record(&report, AT, start);
    }
    audit.record(&refused(2), AT, start);
    audit.record(&refused(2), AT, start);
    let counts = queue.counts();
    assert_eq!(counts.would_refuse, 3);
    assert_eq!(counts.refused, 2);
}

#[test]
fn requests_evaluated_under_the_policy_are_counted_by_mode() {
    let (audit, queue) = RefusalAudit::channel(4);
    audit.evaluated(PolicyMode::Report);
    audit.evaluated(PolicyMode::Report);
    audit.evaluated(PolicyMode::Enforce);
    let counts = queue.counts();
    assert_eq!((counts.evaluated_enforce, counts.evaluated_report), (1, 2));
    RefusalAudit::disabled().evaluated(PolicyMode::Report);
}

#[test]
fn a_full_queue_counts_the_dropped_records_and_the_requests_they_carried() {
    let (audit, queue) = RefusalAudit::channel(1);
    let start = Instant::now();
    let key = refused(1);
    assert_eq!(audit.record(&key, AT, start), Recorded::Queued);
    for _ in 0..5 {
        assert_eq!(audit.record(&key, AT, start), Recorded::Aggregated);
    }
    assert_eq!(
        audit.record(&key, AT + 700, start + AGGREGATION_WINDOW),
        Recorded::Dropped
    );
    let counts = queue.counts();
    assert_eq!(counts.dropped_queue_full, 2, "the tail and the new first");
    assert_eq!(counts.dropped_requests, 6, "five repeats and one new");
}

#[test]
fn the_window_cap_is_configurable_and_its_drops_are_counted() {
    let (audit, queue) = RefusalAudit::channel_with(16, 2);
    let start = Instant::now();
    assert_eq!(audit.record(&refused(1), AT, start), Recorded::Queued);
    assert_eq!(audit.record(&refused(2), AT, start), Recorded::Queued);
    assert_eq!(audit.record(&refused(3), AT, start), Recorded::Dropped);
    assert_eq!(queue.open_windows(), 2);
    let counts = queue.counts();
    assert_eq!(counts.dropped_window_cap, 1);
    assert_eq!(counts.dropped_requests, 1);
    let later = start + AGGREGATION_WINDOW + Duration::from_secs(61);
    assert_eq!(audit.record(&refused(3), AT, later), Recorded::Queued);
    assert!(queue.open_windows() <= 2);
}

#[test]
fn a_borrowed_occurrence_finds_the_window_an_owned_one_opened() {
    let (audit, _queue) = RefusalAudit::channel(4);
    let start = Instant::now();
    let owned = refused(9);
    assert_eq!(audit.record(&owned, AT, start), Recorded::Queued);
    let client_id = String::from("ellmgate-desktop");
    let borrowed = OccurrenceRef {
        user_id: owned.user_id,
        reason: owned.reason,
        outcome: owned.outcome,
        enrollment_id: None,
        user_key_id: None,
        client: Some(ClientRef {
            issuer: DeviceClientIssuer::Local,
            client_id: &client_id,
        }),
    };
    assert_eq!(audit.record(borrowed, AT, start), Recorded::Aggregated);
    assert_eq!(borrowed.to_occurrence(), owned);
}

#[test]
fn concurrent_recording_across_shards_never_exceeds_the_window_cap() {
    let (audit, queue) = RefusalAudit::channel_with(8192, 1000);
    let start = Instant::now();
    let threads: Vec<_> = (0..8u128)
        .map(|thread| {
            let audit = audit.clone();
            std::thread::spawn(move || {
                (0..500u128)
                    .filter(|index| {
                        audit.record(&refused(thread * 1000 + index), AT, start) == Recorded::Queued
                    })
                    .count()
            })
        })
        .collect();
    let queued: usize = threads
        .into_iter()
        .map(|handle| handle.join().unwrap_or_default())
        .sum();
    assert_eq!(queued, 1000);
    assert_eq!(queue.open_windows(), 1000);
    assert_eq!(queue.counts().dropped_window_cap, 3000);
}

#[tokio::test]
async fn an_undeliverable_batch_counts_its_records_and_requests_as_delivery_failures() {
    let (audit, queue) = RefusalAudit::channel(16);
    let sink = Arc::new(RecordingSink {
        fail_events: true,
        ..RecordingSink::default()
    });
    let start = Instant::now();
    let key = refused(1);
    for _ in 0..4 {
        audit.record(&key, AT, start);
    }
    let cancel = CancellationToken::new();
    cancel.cancel();
    let counts = queue.counts_handle();
    assert!(
        tokio::spawn(deliver(queue, sink.clone(), cancel))
            .await
            .is_ok()
    );
    let after = counts.snapshot();
    assert_eq!(after.dropped_delivery_failed, 2);
    assert_eq!(after.dropped_requests, 4);
    let beats = sink.heartbeats();
    assert_eq!(beats.len(), 1, "a heartbeat is still sent at shutdown");
    assert_eq!(beats[0].dropped.delivery_failed, 2);
    assert_eq!(beats[0].dropped_requests, 4);
    assert_eq!(beats[0].refused, 4);
}

#[tokio::test]
async fn the_shutdown_heartbeat_names_the_instance_version_and_reporting_level() {
    let (audit, queue) = RefusalAudit::channel(16);
    let queue = queue.with_identity(identity());
    let sink = Arc::new(RecordingSink::default());
    audit.evaluated(PolicyMode::Report);
    audit.record(
        &occurrence(1, DeviceRefusalOutcome::WouldRefuse),
        AT,
        Instant::now(),
    );
    let cancel = CancellationToken::new();
    cancel.cancel();
    assert!(
        tokio::spawn(deliver(queue, sink.clone(), cancel))
            .await
            .is_ok()
    );
    let beats = sink.heartbeats();
    assert_eq!(beats.len(), 1);
    let beat = &beats[0];
    assert_eq!(beat.instance_id, "gw:test:000000000001");
    assert_eq!(beat.gateway_version, "0.1.0");
    assert_eq!(beat.reporting_version, DEVICE_AUDIT_REPORTING_VERSION);
    assert_eq!((beat.evaluated.enforce, beat.evaluated.report), (0, 1));
    assert_eq!(beat.would_refuse, 1);
    assert_eq!(beat.dropped_requests, 0);
}

#[test]
fn a_heartbeat_that_was_not_delivered_is_carried_into_the_next_one() {
    let mut ledger = HeartbeatLedger::new(AT);
    let first = HeartbeatCounts {
        evaluated_report: 10,
        dropped_delivery_failed: 1,
        dropped_requests: 3,
        ..HeartbeatCounts::default()
    };
    let (delta, since) = ledger.pending(first);
    assert_eq!((delta, since), (first, AT));
    let second = HeartbeatCounts {
        evaluated_report: 25,
        ..first
    };
    let (delta, since) = ledger.pending(second);
    assert_eq!(delta.evaluated_report, 25, "nothing was confirmed yet");
    assert_eq!(delta.dropped_requests, 3);
    assert_eq!(since, AT);
    ledger.confirm(second, AT + 600);
    let third = HeartbeatCounts {
        evaluated_report: 30,
        ..second
    };
    let (delta, since) = ledger.pending(third);
    assert_eq!(delta.evaluated_report, 5);
    assert_eq!(delta.dropped_requests, 0);
    assert_eq!(since, AT + 600);
}

#[test]
fn a_heartbeat_keeps_its_window_and_counters_inside_the_console_contract() {
    let counts = HeartbeatCounts {
        evaluated_report: MAX_HEARTBEAT_COUNTER + 5,
        would_refuse: 7,
        ..HeartbeatCounts::default()
    };
    let beat = build_heartbeat(&identity(), counts, AT - 40 * 86_400, AT)
        .unwrap_or_else(|| panic!("heartbeat"));
    assert_eq!(beat.evaluated.report, MAX_HEARTBEAT_COUNTER);
    assert_eq!(beat.would_refuse, 7);
    assert_eq!(beat.window_end, "2027-01-15T08:00:00.000Z");
    assert_eq!(beat.window_start, "2026-12-16T08:00:00.000Z");
    let outage = build_heartbeat(&identity(), counts, AT - 3 * 86_400, AT)
        .unwrap_or_else(|| panic!("heartbeat"));
    assert_eq!(
        outage.window_start, "2027-01-12T08:00:00.000Z",
        "a retried window keeps its start through a long outage"
    );
    let unreportable = AuditIdentity {
        instance_id: "has space".to_string(),
        ..identity()
    };
    assert!(build_heartbeat(&unreportable, counts, AT, AT).is_none());
    let future =
        build_heartbeat(&identity(), counts, AT + 10, AT).unwrap_or_else(|| panic!("heartbeat"));
    assert_eq!(future.window_start, future.window_end);
}

#[test]
fn a_new_window_always_starts_after_the_one_the_console_accepted() {
    let mut ledger = HeartbeatLedger::new(AT);
    let counts = HeartbeatCounts {
        evaluated_report: 4,
        ..HeartbeatCounts::default()
    };
    ledger.confirm(counts, AT);
    let (_, since) = ledger.pending(counts);
    assert_eq!(since, AT + 1, "the window id never repeats");
    ledger.confirm(counts, AT + 600);
    assert_eq!(ledger.pending(counts).1, AT + 600);
}

#[test]
fn a_retried_heartbeat_names_the_same_window() {
    let ledger = HeartbeatLedger::new(AT);
    let first = HeartbeatCounts {
        evaluated_report: 3,
        ..HeartbeatCounts::default()
    };
    let later = HeartbeatCounts {
        evaluated_report: 9,
        ..first
    };
    let one = build_heartbeat(
        &identity(),
        ledger.pending(first).0,
        ledger.pending(first).1,
        AT + 600,
    )
    .unwrap_or_else(|| panic!("heartbeat"));
    let two = build_heartbeat(
        &identity(),
        ledger.pending(later).0,
        ledger.pending(later).1,
        AT + 1200,
    )
    .unwrap_or_else(|| panic!("heartbeat"));
    assert_eq!(one.window_start, two.window_start);
    assert_eq!(
        two.evaluated.report, 9,
        "a retry carries the whole window, not a new delta"
    );
}

#[test]
fn the_heartbeat_names_the_replica_the_console_sees_polling() {
    assert_eq!(
        AuditIdentity::of_this_process().instance_id,
        crate::gateway_identity::replica_id()
    );
}
