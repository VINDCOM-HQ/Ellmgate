use std::time::{Duration, Instant};

use ellmgate_engine_api::client_audit::{ClientAuditKind, MAX_CLIENT_AUDIT_EVENTS};
use tokio::sync::mpsc;

use super::*;

const NOW_MS: u64 = 1_796_000_000_000;

#[test]
fn only_an_accepted_reply_counts_as_delivered() {
    assert_eq!(classify(Some(202)), Delivery::Delivered);
    assert_eq!(classify(Some(200)), Delivery::Retry);
    assert_eq!(classify(None), Delivery::Retry);
    assert_eq!(classify(Some(429)), Delivery::Retry);
    assert_eq!(classify(Some(408)), Delivery::Retry);
    assert_eq!(classify(Some(503)), Delivery::Retry);
    assert_eq!(classify(Some(400)), Delivery::Refused);
    assert_eq!(classify(Some(401)), Delivery::Refused);
    assert_eq!(classify(Some(403)), Delivery::Refused);
}

#[test]
fn retries_back_off_and_stay_capped() {
    assert_eq!(retry_delay(1), Duration::from_secs(2));
    assert_eq!(retry_delay(2), Duration::from_secs(4));
    assert_eq!(retry_delay(3), Duration::from_secs(8));
    assert_eq!(retry_delay(40), Duration::from_secs(60));
}

#[test]
fn an_invalid_reason_is_dropped_rather_than_sent() {
    let valid = event(ClientAuditKind::LoginFailure, Some("ports_busy"), NOW_MS);
    assert_eq!(
        valid.reason.as_ref().map(|reason| reason.as_str()),
        Some("ports_busy")
    );
    let invalid = event(
        ClientAuditKind::LoginFailure,
        Some("Port 19284 busy"),
        NOW_MS,
    );
    assert!(invalid.reason.is_none());
    assert_eq!(invalid.occurred_at.as_millis(), NOW_MS);
}

#[test]
fn repeated_security_events_are_recorded_once_a_minute_and_sign_in_events_always() {
    let mut filter = RepeatFilter::default();
    let start = Instant::now();
    let tamper = event(
        ClientAuditKind::IntegrityFailure,
        Some("sandbox_state_hmac_mismatch"),
        NOW_MS,
    );
    assert!(filter.admits(&tamper, start));
    assert!(!filter.admits(&tamper, start + Duration::from_secs(5)));
    let other = event(
        ClientAuditKind::IntegrityFailure,
        Some("sandbox_state_oversized"),
        NOW_MS,
    );
    assert!(filter.admits(&other, start + Duration::from_secs(5)));
    assert!(filter.admits(&tamper, start + REPEAT_WINDOW + Duration::from_secs(1)));
    let failure = event(ClientAuditKind::LoginFailure, Some("cancelled"), NOW_MS);
    assert!(filter.admits(&failure, start));
    assert!(filter.admits(&failure, start));
}

#[test]
fn queued_events_are_sent_oldest_first_in_batches_the_engine_accepts() {
    let (sender, mut receiver) = mpsc::channel(QUEUE_CAPACITY);
    for index in 0..(MAX_CLIENT_AUDIT_EVENTS + 3) {
        let queued = sender.try_send(event(
            ClientAuditKind::Logout,
            None,
            NOW_MS + u64::try_from(index).unwrap_or_default(),
        ));
        assert!(queued.is_ok());
    }
    let first = receiver.try_recv().ok();
    let batch = first.map(|first| drain_batch(first, &mut receiver));
    let sizes = batch.as_ref().map(|batch| batch.events.len());
    assert_eq!(sizes, Some(MAX_CLIENT_AUDIT_EVENTS));
    assert!(batch.as_ref().is_some_and(|batch| batch.within_limits()));
    let order: Vec<u64> = batch
        .map(|batch| {
            batch
                .events
                .iter()
                .map(|event| event.occurred_at.as_millis())
                .collect()
        })
        .unwrap_or_default();
    assert!(order.windows(2).all(|pair| pair[0] < pair[1]));
    let rest = receiver
        .try_recv()
        .ok()
        .map(|first| drain_batch(first, &mut receiver));
    assert_eq!(rest.map(|batch| batch.events.len()), Some(3));
}

#[test]
fn events_recorded_before_the_engine_is_up_wait_in_the_outbox() {
    assert!(record(
        ClientAuditKind::LoginFailure,
        Some("engine_unavailable")
    ));
    let held = outbox()
        .receiver
        .lock()
        .ok()
        .and_then(|mut slot| slot.as_mut().and_then(|receiver| receiver.try_recv().ok()));
    assert_eq!(
        held.map(|event| event.kind),
        Some(ClientAuditKind::LoginFailure)
    );
}
