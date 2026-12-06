use super::{FIRST_SYNC_GRACE_SECONDS, FeedReadiness, FeedReadinessGate};
use crate::revocation_feed::store::{RevocationStore, STALE_AFTER_SECONDS};

const STARTED: u64 = 1_800_000_000;

fn awaiting() -> (FeedReadinessGate, RevocationStore) {
    let store = RevocationStore::new();
    (
        FeedReadinessGate::awaiting_first_sync(store.clone(), STARTED),
        store,
    )
}

#[test]
fn a_gateway_that_does_not_consume_the_feed_is_ready_at_once() {
    let gate = FeedReadinessGate::not_consumed();
    assert_eq!(gate.readiness(STARTED), FeedReadiness::NotConsumed);
    assert!(gate.readiness(STARTED).is_ready());
    assert_eq!(
        FeedReadinessGate::default().readiness(STARTED),
        FeedReadiness::NotConsumed
    );
}

#[test]
fn a_consumer_that_has_not_synced_withholds_readiness() {
    let (gate, _) = awaiting();
    assert_eq!(gate.readiness(STARTED), FeedReadiness::AwaitingFirstSync);
    assert!(!gate.readiness(STARTED).is_ready());
    assert!(
        !gate
            .readiness(STARTED + FIRST_SYNC_GRACE_SECONDS - 1)
            .is_ready()
    );
}

#[test]
fn the_first_verified_sync_grants_readiness() {
    let (gate, store) = awaiting();
    store.mark_synced(STARTED + 3);
    assert_eq!(gate.readiness(STARTED + 3), FeedReadiness::Synced);
    assert!(gate.readiness(STARTED + 3).is_ready());
}

#[test]
fn a_feed_that_goes_stale_after_the_first_sync_keeps_readiness() {
    let (gate, store) = awaiting();
    store.mark_synced(STARTED + 3);
    let later = STARTED + 3 + STALE_AFTER_SECONDS + 600;
    assert!(store.health(later).is_stale());
    assert_eq!(gate.readiness(later), FeedReadiness::Synced);
}

#[test]
fn a_feed_that_synced_once_keeps_readiness_after_later_failures() {
    let (gate, store) = awaiting();
    store.mark_synced(STARTED + 3);
    assert_eq!(gate.readiness(STARTED + 900), FeedReadiness::Synced);
}

#[test]
fn a_feed_that_has_never_synced_withholds_readiness_within_the_grace_period() {
    let (gate, _) = awaiting();
    assert_eq!(
        gate.readiness(STARTED + 1),
        FeedReadiness::AwaitingFirstSync
    );
    assert!(!gate.readiness(STARTED + 1).is_ready());
}

#[test]
fn the_grace_period_bounds_how_long_readiness_is_withheld() {
    let (gate, _) = awaiting();
    let elapsed = STARTED + FIRST_SYNC_GRACE_SECONDS;
    assert_eq!(gate.readiness(elapsed), FeedReadiness::GraceElapsed);
    assert!(gate.readiness(elapsed).is_ready());
}

#[test]
fn a_clock_behind_the_start_does_not_count_as_waiting() {
    let (gate, _) = awaiting();
    assert_eq!(
        gate.readiness(STARTED - 600),
        FeedReadiness::AwaitingFirstSync
    );
}

#[test]
fn every_readiness_state_has_a_stable_label() {
    let labels: Vec<&str> = [
        FeedReadiness::NotConsumed,
        FeedReadiness::Synced,
        FeedReadiness::AwaitingFirstSync,
        FeedReadiness::GraceElapsed,
    ]
    .into_iter()
    .map(FeedReadiness::label)
    .collect();
    assert_eq!(
        labels,
        [
            "not_consumed",
            "synced",
            "awaiting_first_sync",
            "grace_elapsed"
        ]
    );
}
