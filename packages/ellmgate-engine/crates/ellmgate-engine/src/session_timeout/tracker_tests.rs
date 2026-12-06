use ellmgate_local_storage::{Binding, SecureStore};
use serde_json::json;

use super::*;
use crate::clock::{Clock, TestClock};
use crate::session_timeout::policy::SessionPolicy;
use crate::session_timeout::record::{Assurance, EndReason, ExpiryReason, principal};

fn at(auth_time_ms: Option<u64>) -> Presented {
    Presented {
        auth_time_ms,
        issued_at_ms: auth_time_ms,
        interactive: false,
    }
}

fn user() -> String {
    principal("deployment", "user")
}

const MINUTE_MS: u64 = 60 * 1000;
const HOUR_MS: u64 = 60 * MINUTE_MS;
const START: u64 = 1_800_000_000_000;
const CONSOLE: &str = "console-key";

struct TempStore {
    store: SecureStore,
    root: std::path::PathBuf,
}

impl TempStore {
    fn new() -> Self {
        let mut random = [0u8; 8];
        getrandom::getrandom(&mut random).expect("random");
        let root = std::env::temp_dir().join(format!(
            "ellmgate-session-timeout-{}-{}",
            std::process::id(),
            hex::encode(random)
        ));
        let binding = Binding::local(String::from("session-timeout-test")).expect("binding");
        let store = SecureStore::open_with_key(root.clone(), binding, [0x61; 32]).expect("store");
        Self { store, root }
    }
}

impl Drop for TempStore {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn policy(idle_minutes: u64, absolute_hours: u64) -> SessionPolicy {
    SessionPolicy::from_tenant(Some(&json!({
        "agentIdleTimeoutMinutes": idle_minutes,
        "agentAbsoluteTimeoutHours": absolute_hours
    })))
}

fn signed_in(temp: &TempStore, clock: &TestClock, policy: SessionPolicy) -> Tracker {
    let mut tracker = Tracker::restore(&temp.store, CONSOLE, Some("deployment"));
    tracker
        .apply_policy(&temp.store, "deployment", policy, None)
        .expect("policy");
    assert_eq!(
        tracker.sign_in(&temp.store, &user(), at(Some(START)), clock.now_ms()),
        SignInOutcome::Accepted
    );
    tracker
}

#[test]
fn without_a_verified_policy_the_console_defaults_apply() {
    let temp = TempStore::new();
    let clock = TestClock::new(START);
    let mut tracker = Tracker::restore(&temp.store, CONSOLE, None);
    assert_eq!(tracker.policy(), SessionPolicy::default());
    tracker.sign_in(&temp.store, &user(), at(Some(START)), clock.now_ms());
    clock.advance_ms(59 * MINUTE_MS);
    assert_eq!(tracker.check(&temp.store, clock.now_ms()), Check::Live);
    clock.advance_ms(MINUTE_MS);
    assert_eq!(
        tracker.check(&temp.store, clock.now_ms()),
        Check::Ended {
            reason: ExpiryReason::Idle,
            newly: true
        }
    );
}

#[test]
fn nothing_is_enforced_before_anyone_signs_in() {
    let temp = TempStore::new();
    let mut tracker = Tracker::restore(&temp.store, CONSOLE, None);
    assert_eq!(
        tracker.check(&temp.store, START + 1000 * HOUR_MS),
        Check::Inactive
    );
    tracker.activity(&temp.store, START);
    assert_eq!(tracker.check(&temp.store, START), Check::Inactive);
}

#[test]
fn only_recorded_user_activity_resets_the_idle_timer() {
    let temp = TempStore::new();
    let clock = TestClock::new(START);
    let mut tracker = signed_in(&temp, &clock, policy(15, 8));
    clock.advance_ms(10 * MINUTE_MS);
    assert_eq!(tracker.check(&temp.store, clock.now_ms()), Check::Live);
    tracker.activity(&temp.store, clock.now_ms());
    clock.advance_ms(14 * MINUTE_MS);
    assert_eq!(tracker.check(&temp.store, clock.now_ms()), Check::Live);
    assert_eq!(
        tracker.sign_in(&temp.store, &user(), at(Some(START)), clock.now_ms()),
        SignInOutcome::Accepted
    );
    clock.advance_ms(MINUTE_MS);
    assert_eq!(
        tracker.check(&temp.store, clock.now_ms()),
        Check::Ended {
            reason: ExpiryReason::Idle,
            newly: true
        }
    );
    assert_eq!(
        tracker.check(&temp.store, clock.now_ms()),
        Check::Ended {
            reason: ExpiryReason::Idle,
            newly: false
        }
    );
    tracker.activity(&temp.store, clock.now_ms());
    assert_eq!(tracker.ended(), Some(EndReason::Idle));
}

#[test]
fn a_restart_cannot_reset_the_absolute_timer() {
    let temp = TempStore::new();
    let clock = TestClock::new(START);
    let mut tracker = signed_in(&temp, &clock, policy(480, 8));
    clock.advance_ms(7 * HOUR_MS);
    tracker.activity(&temp.store, clock.now_ms());
    drop(tracker);

    let mut restarted = Tracker::restore(&temp.store, CONSOLE, Some("deployment"));
    assert_eq!(restarted.policy(), policy(480, 8));
    assert_eq!(
        restarted.sign_in(&temp.store, &user(), at(Some(START)), clock.now_ms()),
        SignInOutcome::Accepted
    );
    clock.advance_ms(HOUR_MS);
    assert_eq!(
        restarted.check(&temp.store, clock.now_ms()),
        Check::Ended {
            reason: ExpiryReason::Absolute,
            newly: true
        }
    );
}

#[test]
fn a_restart_keeps_the_idle_timer_and_a_lapsed_session_refuses_the_original_authentication() {
    let temp = TempStore::new();
    let clock = TestClock::new(START);
    let tracker = signed_in(&temp, &clock, policy(15, 8));
    drop(tracker);
    clock.advance_ms(20 * MINUTE_MS);

    let mut restarted = Tracker::restore(&temp.store, CONSOLE, Some("deployment"));
    assert_eq!(
        restarted.sign_in(&temp.store, &user(), at(Some(START)), clock.now_ms()),
        SignInOutcome::Expired(ExpiryReason::Idle)
    );
    drop(restarted);
    let mut again = Tracker::restore(&temp.store, CONSOLE, Some("deployment"));
    assert_eq!(again.ended(), Some(EndReason::Idle));
    assert_eq!(
        again.sign_in(&temp.store, &user(), at(Some(START)), clock.now_ms()),
        SignInOutcome::Expired(ExpiryReason::Idle)
    );
    clock.advance_ms(MINUTE_MS);
    assert_eq!(
        again.sign_in(
            &temp.store,
            &user(),
            at(Some(clock.now_ms())),
            clock.now_ms()
        ),
        SignInOutcome::Accepted
    );
    assert_eq!(again.check(&temp.store, clock.now_ms()), Check::Live);
    assert_eq!(again.ended(), None);
}

#[test]
fn activity_is_persisted_so_a_restart_measures_idle_from_it() {
    let temp = TempStore::new();
    let clock = TestClock::new(START);
    let mut tracker = signed_in(&temp, &clock, policy(15, 8));
    clock.advance_ms(10 * MINUTE_MS);
    tracker.activity(&temp.store, clock.now_ms());
    drop(tracker);
    clock.advance_ms(14 * MINUTE_MS);
    let mut restarted = Tracker::restore(&temp.store, CONSOLE, Some("deployment"));
    assert_eq!(
        restarted.sign_in(&temp.store, &user(), at(Some(START)), clock.now_ms()),
        SignInOutcome::Accepted
    );
}

#[test]
fn activity_writes_are_throttled_and_only_ever_err_towards_expiring_sooner() {
    let temp = TempStore::new();
    let clock = TestClock::new(START);
    let mut tracker = signed_in(&temp, &clock, policy(15, 8));
    clock.advance_ms(ACTIVITY_PERSIST_INTERVAL_MS / 2);
    tracker.activity(&temp.store, clock.now_ms());
    let throttled = clock.now_ms();
    drop(tracker);
    let restarted = Tracker::restore(&temp.store, CONSOLE, Some("deployment"));
    let persisted = restarted
        .record_for_test()
        .expect("record")
        .last_activity_at_ms;
    assert!(persisted <= throttled);
    assert_eq!(persisted, START);
}

#[test]
fn a_new_verified_policy_applies_to_the_running_session() {
    let temp = TempStore::new();
    let clock = TestClock::new(START);
    let mut tracker = signed_in(&temp, &clock, policy(0, 24));
    clock.advance_ms(30 * MINUTE_MS);
    assert_eq!(tracker.check(&temp.store, clock.now_ms()), Check::Live);
    tracker
        .apply_policy(&temp.store, "deployment", policy(15, 24), None)
        .expect("policy");
    assert_eq!(
        tracker.check(&temp.store, clock.now_ms()),
        Check::Ended {
            reason: ExpiryReason::Idle,
            newly: true
        }
    );
}

#[test]
fn a_policy_stored_for_another_deployment_is_not_used() {
    let temp = TempStore::new();
    let mut tracker = Tracker::restore(&temp.store, CONSOLE, None);
    tracker
        .apply_policy(&temp.store, "deployment-a", policy(0, 0), None)
        .expect("policy");
    let rebound = Tracker::restore(&temp.store, CONSOLE, Some("deployment-b"));
    assert_eq!(rebound.policy(), SessionPolicy::default());
    let same = Tracker::restore(&temp.store, CONSOLE, Some("deployment-a"));
    assert_eq!(same.policy(), policy(0, 0));
}

#[test]
fn a_sign_out_is_persisted_and_resumes_with_the_same_authentication() {
    let temp = TempStore::new();
    let clock = TestClock::new(START);
    let mut tracker = signed_in(&temp, &clock, policy(15, 8));
    clock.advance_ms(MINUTE_MS);
    tracker.sign_out(&temp.store, clock.now_ms());
    assert_eq!(tracker.ended(), Some(EndReason::SignedOut));
    assert_eq!(tracker.check(&temp.store, clock.now_ms()), Check::SignedOut);
    drop(tracker);
    let mut restarted = Tracker::restore(&temp.store, CONSOLE, Some("deployment"));
    assert_eq!(
        restarted.sign_in(&temp.store, &user(), at(Some(START)), clock.now_ms()),
        SignInOutcome::Accepted
    );
    assert_eq!(
        restarted
            .record_for_test()
            .expect("record")
            .authenticated_at_ms,
        START
    );
}

#[test]
fn another_console_has_its_own_session() {
    let temp = TempStore::new();
    let clock = TestClock::new(START);
    let tracker = signed_in(&temp, &clock, policy(15, 8));
    drop(tracker);
    clock.advance_ms(HOUR_MS);
    let mut other = Tracker::restore(&temp.store, "other-console", None);
    assert_eq!(other.check(&temp.store, clock.now_ms()), Check::Inactive);
    assert_eq!(
        other.sign_in(&temp.store, &user(), at(Some(START)), clock.now_ms()),
        SignInOutcome::Accepted
    );
    let record = other.record_for_test().expect("record");
    assert_eq!(record.authenticated_at_ms, START);
    assert_eq!(record.last_activity_at_ms, clock.now_ms());
}

#[test]
fn an_unreadable_record_fails_closed_as_expired_until_a_fresh_sign_in() {
    let temp = TempStore::new();
    temp.store
        .write_json(
            &[RECORD_NAMESPACE, CONSOLE],
            &json!({"v": 1, "unexpected": true}),
        )
        .expect("seed");
    let mut tracker = Tracker::restore(&temp.store, CONSOLE, None);
    assert_eq!(tracker.ended(), Some(EndReason::Absolute));
    assert_eq!(
        tracker.sign_in(&temp.store, &user(), at(Some(START)), START),
        SignInOutcome::Expired(ExpiryReason::Absolute)
    );
    assert_eq!(
        tracker.sign_in(&temp.store, &user(), at(Some(START)), START),
        SignInOutcome::Expired(ExpiryReason::Absolute)
    );
    assert_eq!(
        tracker.sign_in(
            &temp.store,
            &user(),
            at(Some(START + MINUTE_MS)),
            START + MINUTE_MS
        ),
        SignInOutcome::Accepted
    );
}

#[test]
fn a_refresh_without_auth_time_continues_a_live_session_without_moving_its_timers() {
    let temp = TempStore::new();
    let clock = TestClock::new(START);
    let mut tracker = signed_in(&temp, &clock, policy(15, 8));
    clock.advance_ms(MINUTE_MS);
    assert_eq!(
        tracker.sign_in(&temp.store, &user(), at(None), clock.now_ms()),
        SignInOutcome::Accepted
    );
    let record = tracker.record_for_test().expect("record");
    assert_eq!(record.authenticated_at_ms, START);
    assert_eq!(record.last_activity_at_ms, START);
    assert_eq!(tracker.assurance(), Some(Assurance::IdpAuthTime));
}

fn no_auth_time(issued_at_ms: u64, interactive: bool) -> Presented {
    Presented {
        auth_time_ms: None,
        issued_at_ms: Some(issued_at_ms),
        interactive,
    }
}

#[test]
fn a_fresh_device_accepts_a_bearer_without_auth_time_and_keeps_it_engine_tracked() {
    for verified_policy in [policy(0, 0), policy(15, 8)] {
        let temp = TempStore::new();
        let mut tracker = Tracker::restore(&temp.store, CONSOLE, None);
        assert_eq!(
            tracker.sign_in(&temp.store, &user(), no_auth_time(START, false), START),
            SignInOutcome::Accepted
        );
        assert_eq!(tracker.assurance(), Some(Assurance::EngineTracked));
        tracker
            .apply_policy(&temp.store, "deployment", verified_policy, None)
            .expect("policy");
        assert_eq!(tracker.check(&temp.store, START + MINUTE_MS), Check::Live);
        assert_eq!(tracker.assurance(), Some(Assurance::EngineTracked));
    }
}

#[test]
fn engine_tracked_sessions_expire_from_acceptance_and_resist_silent_refresh() {
    let temp = TempStore::new();
    let clock = TestClock::new(START);
    let mut tracker = Tracker::restore(&temp.store, CONSOLE, Some("deployment"));
    tracker
        .apply_policy(&temp.store, "deployment", policy(15, 8), None)
        .expect("policy");
    assert_eq!(
        tracker.sign_in(&temp.store, &user(), no_auth_time(START, false), START),
        SignInOutcome::ReauthenticationRequired(ReauthReason::InteractiveSignInRequired)
    );
    assert_eq!(
        tracker.sign_in(&temp.store, &user(), no_auth_time(START, true), START),
        SignInOutcome::Accepted
    );
    clock.advance_ms(16 * MINUTE_MS);
    assert!(matches!(
        tracker.check(&temp.store, clock.now_ms()),
        Check::Ended {
            reason: ExpiryReason::Idle,
            ..
        }
    ));
    for _ in 0..3 {
        assert_eq!(
            tracker.sign_in(
                &temp.store,
                &user(),
                no_auth_time(clock.now_ms(), false),
                clock.now_ms()
            ),
            SignInOutcome::Expired(ExpiryReason::Idle)
        );
    }
    drop(tracker);
    let mut restarted = Tracker::restore(&temp.store, CONSOLE, Some("deployment"));
    assert_eq!(
        restarted.sign_in(
            &temp.store,
            &user(),
            no_auth_time(clock.now_ms(), false),
            clock.now_ms()
        ),
        SignInOutcome::Expired(ExpiryReason::Idle)
    );
    assert_eq!(
        restarted.sign_in(
            &temp.store,
            &user(),
            no_auth_time(clock.now_ms(), true),
            clock.now_ms()
        ),
        SignInOutcome::Accepted
    );
    assert_eq!(restarted.assurance(), Some(Assurance::EngineTracked));
}

#[test]
fn a_token_without_an_issue_time_marked_interactive_is_not_honoured() {
    let temp = TempStore::new();
    let mut tracker = Tracker::restore(&temp.store, CONSOLE, Some("deployment"));
    tracker
        .apply_policy(&temp.store, "deployment", policy(15, 8), None)
        .expect("policy");
    let undated = Presented {
        auth_time_ms: None,
        issued_at_ms: None,
        interactive: true,
    };
    assert_eq!(
        tracker.sign_in(&temp.store, &user(), undated, START),
        SignInOutcome::ReauthenticationRequired(ReauthReason::InteractiveSignInRequired)
    );
}

#[test]
fn an_identity_provider_deployment_ignores_the_marker_in_the_tracker() {
    let temp = TempStore::new();
    let mut tracker = Tracker::restore(&temp.store, CONSOLE, Some("deployment"));
    tracker
        .apply_policy(
            &temp.store,
            "deployment",
            policy(15, 8),
            Some(Assurance::IdpAuthTime),
        )
        .expect("policy");
    assert_eq!(
        tracker.sign_in(&temp.store, &user(), no_auth_time(START, true), START),
        SignInOutcome::ReauthenticationRequired(ReauthReason::InteractiveSignInRequired)
    );
}

#[test]
fn a_stale_token_marked_interactive_is_not_honoured() {
    let temp = TempStore::new();
    let mut tracker = Tracker::restore(&temp.store, CONSOLE, Some("deployment"));
    tracker
        .apply_policy(&temp.store, "deployment", policy(15, 8), None)
        .expect("policy");
    let stale = START - INTERACTIVE_FRESHNESS_MS - 1;
    assert_eq!(
        tracker.sign_in(&temp.store, &user(), no_auth_time(stale, true), START),
        SignInOutcome::ReauthenticationRequired(ReauthReason::InteractiveSignInRequired)
    );
}

#[test]
fn the_deployment_assurance_from_the_console_is_kept_across_a_restart() {
    let temp = TempStore::new();
    let mut tracker = Tracker::restore(&temp.store, CONSOLE, Some("deployment"));
    assert_eq!(tracker.deployment_assurance(), None);
    tracker
        .apply_policy(
            &temp.store,
            "deployment",
            policy(15, 8),
            Some(Assurance::IdpAuthTime),
        )
        .expect("policy");
    assert_eq!(tracker.deployment_assurance(), Some(Assurance::IdpAuthTime));
    let restarted = Tracker::restore(&temp.store, CONSOLE, Some("deployment"));
    assert_eq!(
        restarted.deployment_assurance(),
        Some(Assurance::IdpAuthTime)
    );
}

#[test]
fn identity_provider_sessions_report_their_assurance() {
    let temp = TempStore::new();
    let clock = TestClock::new(START);
    let tracker = signed_in(&temp, &clock, policy(15, 8));
    assert_eq!(tracker.assurance(), Some(Assurance::IdpAuthTime));
    assert!(tracker.verified());
}

#[test]
fn mutations_reach_storage_only_through_the_sink() {
    let temp = TempStore::new();
    let deferred = crate::session_timeout::sink::Deferred::default();
    let mut tracker = Tracker::restore(&temp.store, CONSOLE, None);
    tracker.sign_in(&deferred, &user(), at(Some(START)), START);
    tracker.check(&deferred, START + 2 * HOUR_MS);
    assert!(
        Tracker::restore(&temp.store, CONSOLE, None)
            .record_for_test()
            .is_none()
    );
    for write in deferred.take() {
        write.apply(&temp.store).expect("apply");
    }
    let restored = Tracker::restore(&temp.store, CONSOLE, None);
    assert_eq!(restored.ended(), Some(EndReason::Idle));
}

#[test]
fn a_silent_refresh_after_an_expiry_stays_expired_across_a_restart() {
    let temp = TempStore::new();
    let clock = TestClock::new(START);
    let mut tracker = signed_in(&temp, &clock, policy(15, 8));
    clock.advance_ms(16 * MINUTE_MS);
    assert!(matches!(
        tracker.check(&temp.store, clock.now_ms()),
        Check::Ended { .. }
    ));
    drop(tracker);
    clock.advance_ms(HOUR_MS);
    let mut restarted = Tracker::restore(&temp.store, CONSOLE, Some("deployment"));
    for _ in 0..3 {
        assert_eq!(
            restarted.sign_in(&temp.store, &user(), at(Some(START)), clock.now_ms()),
            SignInOutcome::Expired(ExpiryReason::Idle)
        );
    }
    assert_eq!(
        restarted.sign_in(
            &temp.store,
            &user(),
            at(Some(clock.now_ms())),
            clock.now_ms()
        ),
        SignInOutcome::Accepted
    );
}

#[test]
fn only_a_recent_honoured_interactive_sign_in_counts_as_fresh() {
    let temp = TempStore::new();
    let mut tracker = Tracker::restore(&temp.store, CONSOLE, Some("deployment"));
    tracker
        .apply_policy(&temp.store, "deployment", policy(15, 8), None)
        .expect("policy");
    assert!(!tracker.fresh_interactive_sign_in(START));
    tracker.sign_in(&temp.store, &user(), no_auth_time(START, true), START);
    assert!(tracker.fresh_interactive_sign_in(START + MINUTE_MS));
    assert!(!tracker.fresh_interactive_sign_in(START + INTERACTIVE_FRESHNESS_MS + 1));
    tracker.sign_in(
        &temp.store,
        &user(),
        no_auth_time(START + MINUTE_MS, false),
        START + MINUTE_MS,
    );
    assert!(tracker.fresh_interactive_sign_in(START + 2 * MINUTE_MS));

    let mut silent = Tracker::restore(&TempStore::new().store, CONSOLE, None);
    let other = TempStore::new();
    silent.sign_in(&other.store, &user(), at(Some(START)), START);
    assert!(!silent.fresh_interactive_sign_in(START));
}

#[cfg(feature = "test-clock")]
#[test]
fn moving_the_test_clock_offset_past_the_idle_timeout_ends_the_session() {
    let temp = TempStore::new();
    let offset = crate::clock::test_offset::tests::OffsetScratch::new("idle");
    offset.write("0");
    let mut tracker = Tracker::restore(&temp.store, CONSOLE, Some("deployment"));
    tracker
        .apply_policy(&temp.store, "deployment", policy(15, 8), None)
        .expect("policy");
    let signed_in_at = offset.now_ms();
    assert_eq!(
        tracker.sign_in(&temp.store, &user(), at(Some(signed_in_at)), signed_in_at),
        SignInOutcome::Accepted
    );
    assert_eq!(tracker.check(&temp.store, offset.now_ms()), Check::Live);
    offset.write(&(16 * MINUTE_MS).to_string());
    assert_eq!(
        tracker.check(&temp.store, offset.now_ms()),
        Check::Ended {
            reason: ExpiryReason::Idle,
            newly: true
        }
    );
}
