use serde_json::json;

use super::*;
use crate::session_timeout::policy::SessionPolicy;

const MINUTE_MS: u64 = 60 * 1000;
const HOUR_MS: u64 = 60 * MINUTE_MS;
const START: u64 = 1_800_000_000_000;

fn user() -> String {
    principal("deployment", "user")
}

fn other_user() -> String {
    principal("deployment", "other-user")
}

fn verified_sign_in(
    existing: Option<&SessionRecord>,
    principal: &str,
    auth_time_ms: Option<u64>,
    policy: &SessionPolicy,
    now_ms: u64,
) -> SignIn {
    sign_in(
        existing,
        principal,
        Presented {
            auth_time_ms,
            issued_at_ms: auth_time_ms,
            interactive: false,
        },
        policy,
        VERIFIED,
        now_ms,
    )
}

fn interactive_sign_in(
    existing: Option<&SessionRecord>,
    auth_time_ms: Option<u64>,
    policy: &SessionPolicy,
    now_ms: u64,
) -> SignIn {
    sign_in(
        existing,
        &user(),
        Presented {
            auth_time_ms,
            issued_at_ms: Some(now_ms),
            interactive: true,
        },
        policy,
        VERIFIED,
        now_ms,
    )
}

const VERIFIED: Deployment = Deployment {
    verified: true,
    idp_auth_time: false,
};
const STRICT: Deployment = Deployment {
    verified: true,
    idp_auth_time: true,
};
const UNVERIFIED: Deployment = Deployment {
    verified: false,
    idp_auth_time: false,
};

fn policy(idle_minutes: u64, absolute_hours: u64) -> SessionPolicy {
    SessionPolicy::from_tenant(Some(&json!({
        "agentIdleTimeoutMinutes": idle_minutes,
        "agentAbsoluteTimeoutHours": absolute_hours
    })))
}

fn started(policy: &SessionPolicy) -> SessionRecord {
    match verified_sign_in(None, &user(), Some(START), policy, START) {
        SignIn::Started(record) => record,
        other => panic!("expected a new session, got {other:?}"),
    }
}

#[test]
fn the_first_sign_in_starts_a_session_at_the_authentication_time() {
    let record = match verified_sign_in(None, &user(), Some(START - HOUR_MS), &policy(15, 8), START)
    {
        SignIn::Started(record) => record,
        other => panic!("expected a new session, got {other:?}"),
    };
    assert_eq!(record.authenticated_at_ms, START - HOUR_MS);
    assert_eq!(record.last_activity_at_ms, START);
    assert_eq!(record.ended, None);
}

#[test]
fn the_absolute_timeout_is_measured_from_the_authentication_time() {
    let policy = policy(0, 8);
    match verified_sign_in(None, &user(), Some(START - 9 * HOUR_MS), &policy, START) {
        SignIn::Refused { reason, record } => {
            assert_eq!(reason, ExpiryReason::Absolute);
            assert!(record.ended.is_some());
        }
        other => panic!("expected a refusal, got {other:?}"),
    }
    let record = match verified_sign_in(None, &user(), Some(START - 7 * HOUR_MS), &policy, START) {
        SignIn::Started(record) => record,
        other => panic!("expected a new session, got {other:?}"),
    };
    assert_eq!(expiry(&record, &policy, START + HOUR_MS - 1), None);
    assert_eq!(
        expiry(&record, &policy, START + HOUR_MS),
        Some(ExpiryReason::Absolute)
    );
}

#[test]
fn an_authentication_time_in_the_future_is_clamped_to_now() {
    let record = match verified_sign_in(None, &user(), Some(START + 60_000), &policy(15, 8), START)
    {
        SignIn::Started(record) => record,
        other => panic!("expected a new session, got {other:?}"),
    };
    assert_eq!(record.authenticated_at_ms, START);
}

#[test]
fn a_new_session_without_auth_time_needs_an_interactive_sign_in_while_timeouts_apply() {
    for policy in [policy(15, 0), policy(0, 8), SessionPolicy::default()] {
        assert_eq!(
            verified_sign_in(None, &user(), None, &policy, START),
            SignIn::ReauthenticationRequired
        );
        match interactive_sign_in(None, None, &policy, START) {
            SignIn::Started(record) => {
                assert_eq!(record.assurance, Assurance::EngineTracked);
                assert_eq!(record.authenticated_at_ms, START);
            }
            other => panic!("expected an engine-tracked session, got {other:?}"),
        }
    }
    assert_eq!(
        verified_sign_in(None, &user(), None, &policy(0, 0), START),
        SignIn::ReauthenticationRequired
    );
}

#[test]
fn a_live_session_continues_when_a_refreshed_bearer_lacks_auth_time() {
    let live = started(&policy(15, 8));
    match verified_sign_in(
        Some(&live),
        &user(),
        None,
        &policy(15, 8),
        START + MINUTE_MS,
    ) {
        SignIn::Continued(next) => {
            assert_eq!(next.authenticated_at_ms, START);
            assert_eq!(next.assurance, Assurance::IdpAuthTime);
        }
        other => panic!("expected the session to continue, got {other:?}"),
    }
}

#[test]
fn idle_expiry_is_measured_from_the_last_user_activity() {
    let policy = policy(15, 8);
    let record = started(&policy);
    assert_eq!(expiry(&record, &policy, START + 15 * MINUTE_MS - 1), None);
    assert_eq!(
        expiry(&record, &policy, START + 15 * MINUTE_MS),
        Some(ExpiryReason::Idle)
    );
    let touched = touch(&record, START + 10 * MINUTE_MS);
    assert_eq!(touched.last_activity_at_ms, START + 10 * MINUTE_MS);
    assert_eq!(touched.authenticated_at_ms, START);
    assert_eq!(expiry(&touched, &policy, START + 24 * MINUTE_MS), None);
    assert_eq!(
        expiry(&touched, &policy, START + 25 * MINUTE_MS),
        Some(ExpiryReason::Idle)
    );
    assert_eq!(
        touch(&touched, START).last_activity_at_ms,
        touched.last_activity_at_ms
    );
}

#[test]
fn the_absolute_timeout_ignores_activity_and_wins_over_idle() {
    let policy = policy(15, 8);
    let mut record = started(&policy);
    let mut now = START;
    while now < START + 8 * HOUR_MS {
        record = touch(&record, now);
        now += 10 * MINUTE_MS;
    }
    record = touch(&record, START + 8 * HOUR_MS - 1);
    assert_eq!(expiry(&record, &policy, START + 8 * HOUR_MS - 1), None);
    assert_eq!(
        expiry(&record, &policy, START + 8 * HOUR_MS),
        Some(ExpiryReason::Absolute)
    );
    assert_eq!(
        expiry(&started(&policy), &policy, START + 9 * HOUR_MS),
        Some(ExpiryReason::Absolute)
    );
}

#[test]
fn zero_timeouts_expire_on_the_console_defaults() {
    let policy = policy(0, 0);
    let record = started(&policy);
    assert_eq!(expiry(&record, &policy, START + 59 * MINUTE_MS), None);
    assert_eq!(
        expiry(&record, &policy, START + 60 * MINUTE_MS),
        Some(ExpiryReason::Idle)
    );
    let active = touch(&record, START + 23 * HOUR_MS);
    assert_eq!(
        expiry(&active, &policy, START + 24 * HOUR_MS),
        Some(ExpiryReason::Absolute)
    );
}

#[test]
fn an_ended_session_does_not_expire_again_and_cannot_be_touched_back_to_life() {
    let policy = policy(15, 8);
    let ended = end(&started(&policy), EndReason::Idle, START + HOUR_MS);
    assert_eq!(
        ended.ended,
        Some(Ended {
            at_ms: START + HOUR_MS,
            reason: EndReason::Idle
        })
    );
    assert_eq!(expiry(&ended, &policy, START + 100 * HOUR_MS), None);
    assert_eq!(touch(&ended, START + 2 * HOUR_MS), ended);
}

#[test]
fn a_token_refresh_with_the_same_authentication_continues_without_resetting_either_timer() {
    let policy = policy(15, 8);
    let record = touch(&started(&policy), START + 5 * MINUTE_MS);
    match verified_sign_in(
        Some(&record),
        &user(),
        Some(START),
        &policy,
        START + 10 * MINUTE_MS,
    ) {
        SignIn::Continued(next) => {
            assert_eq!(next.authenticated_at_ms, START);
            assert_eq!(next.last_activity_at_ms, START + 5 * MINUTE_MS);
        }
        other => panic!("expected a continued session, got {other:?}"),
    }
}

#[test]
fn a_later_authentication_during_a_live_session_starts_a_fresh_one() {
    let policy = policy(15, 8);
    let record = started(&policy);
    match verified_sign_in(
        Some(&record),
        &user(),
        Some(START + 7 * HOUR_MS),
        &policy,
        START + 7 * HOUR_MS,
    ) {
        SignIn::Started(next) => assert_eq!(next.authenticated_at_ms, START + 7 * HOUR_MS),
        other => panic!("expected a new session, got {other:?}"),
    }
}

#[test]
fn presenting_a_bearer_after_the_session_ran_out_ends_it_and_is_refused() {
    let policy = policy(15, 8);
    let record = started(&policy);
    match verified_sign_in(
        Some(&record),
        &user(),
        Some(START),
        &policy,
        START + 9 * HOUR_MS,
    ) {
        SignIn::Refused { record, reason } => {
            assert_eq!(reason, ExpiryReason::Absolute);
            assert_eq!(
                record.ended.map(|ended| ended.reason),
                Some(EndReason::Absolute)
            );
        }
        other => panic!("expected a refusal, got {other:?}"),
    }
}

#[test]
fn a_refreshed_token_with_the_original_authentication_cannot_revive_an_expired_session() {
    let policy = policy(15, 8);
    let ended = end(&started(&policy), EndReason::Idle, START + HOUR_MS);
    for auth_time in [START, START + HOUR_MS] {
        match verified_sign_in(
            Some(&ended),
            &user(),
            Some(auth_time),
            &policy,
            START + 2 * HOUR_MS,
        ) {
            SignIn::Refused { reason, record } => {
                assert_eq!(reason, ExpiryReason::Idle);
                assert_eq!(record, ended);
            }
            other => panic!("expected a refusal, got {other:?}"),
        }
    }
}

#[test]
fn an_interactive_authentication_after_the_expiry_starts_a_new_session() {
    let policy = policy(15, 8);
    let ended = end(&started(&policy), EndReason::Idle, START + HOUR_MS);
    match verified_sign_in(
        Some(&ended),
        &user(),
        Some(START + HOUR_MS + 1000),
        &policy,
        START + 2 * HOUR_MS,
    ) {
        SignIn::Started(record) => {
            assert_eq!(record.authenticated_at_ms, START + HOUR_MS + 1000);
            assert_eq!(record.last_activity_at_ms, START + 2 * HOUR_MS);
            assert_eq!(record.ended, None);
        }
        other => panic!("expected a new session, got {other:?}"),
    }
}

#[test]
fn a_sign_out_resumes_with_the_same_authentication_and_restarts_with_a_later_one() {
    let policy = policy(15, 8);
    let signed_out = end(&started(&policy), EndReason::SignedOut, START + MINUTE_MS);
    match verified_sign_in(
        Some(&signed_out),
        &user(),
        Some(START),
        &policy,
        START + 2 * MINUTE_MS,
    ) {
        SignIn::Continued(record) => {
            assert_eq!(record.authenticated_at_ms, START);
            assert_eq!(record.ended, None);
        }
        other => panic!("expected the session to resume, got {other:?}"),
    }
    assert!(matches!(
        verified_sign_in(
            Some(&signed_out),
            &user(),
            Some(START),
            &policy,
            START + 9 * HOUR_MS
        ),
        SignIn::Refused {
            reason: ExpiryReason::Absolute,
            ..
        }
    ));
    assert!(matches!(
        verified_sign_in(
            Some(&signed_out),
            &user(),
            Some(START + 2 * MINUTE_MS),
            &policy,
            START + 2 * MINUTE_MS
        ),
        SignIn::Started(_)
    ));
}

#[test]
fn another_principal_always_starts_its_own_session() {
    let policy = policy(15, 8);
    let ended = end(&started(&policy), EndReason::Absolute, START + 8 * HOUR_MS);
    assert!(matches!(
        verified_sign_in(
            Some(&ended),
            &other_user(),
            Some(START + 8 * HOUR_MS),
            &policy,
            START + 9 * HOUR_MS
        ),
        SignIn::Started(_)
    ));
}

#[test]
fn principals_are_digests_of_the_deployment_and_subject() {
    let one = principal("deployment", "user");
    assert_eq!(one.len(), 64);
    assert_ne!(one, principal("deployment", "user2"));
    assert_ne!(principal("a\nb", "c"), principal("a", "b\nc"));
}

#[test]
fn a_stored_record_is_strict() {
    let record = started(&policy(15, 8));
    let value = serde_json::to_value(&record).expect("serialise");
    assert_eq!(value["v"], json!(1));
    assert_eq!(value["authenticatedAtMs"], json!(START));
    assert!(value.get("ended").is_none());
    let mut extra = value.clone();
    extra["bearer"] = json!("x");
    assert!(serde_json::from_value::<SessionRecord>(extra).is_err());
    let parsed: SessionRecord = serde_json::from_value(value).expect("parse");
    assert!(parsed.is_valid());
    let wrong_version = SessionRecord {
        v: 2,
        ..parsed.clone()
    };
    assert!(!wrong_version.is_valid());
    let bad_principal = SessionRecord {
        principal: String::from("plain"),
        ..parsed
    };
    assert!(!bad_principal.is_valid());
}

#[test]
fn before_a_verified_policy_a_bearer_without_auth_time_starts_an_engine_tracked_session() {
    let presented = Presented {
        auth_time_ms: None,
        issued_at_ms: Some(START),
        interactive: false,
    };
    let record = match sign_in(
        None,
        &user(),
        presented,
        &SessionPolicy::default(),
        UNVERIFIED,
        START,
    ) {
        SignIn::Started(record) => record,
        other => panic!("expected an engine-tracked session, got {other:?}"),
    };
    assert_eq!(record.assurance, Assurance::EngineTracked);
    let value = serde_json::to_value(&record).expect("serialise");
    assert_eq!(value["assurance"], json!("engine_tracked"));
    assert_eq!(
        Assurance::IdpAuthTime.to_api(),
        ellmgate_engine_api::enrollment::SessionAssurance::IdpAuthTime
    );
}

#[test]
fn a_bearer_with_auth_time_upgrades_an_engine_tracked_session() {
    let tracked = match interactive_sign_in(None, None, &policy(15, 8), START) {
        SignIn::Started(record) => record,
        other => panic!("expected an engine-tracked session, got {other:?}"),
    };
    match verified_sign_in(
        Some(&tracked),
        &user(),
        Some(START - HOUR_MS),
        &policy(15, 8),
        START + MINUTE_MS,
    ) {
        SignIn::Started(record) => {
            assert_eq!(record.assurance, Assurance::IdpAuthTime);
            assert_eq!(record.authenticated_at_ms, START - HOUR_MS);
        }
        other => panic!("expected an authenticated session, got {other:?}"),
    }
}

#[test]
fn a_silent_refresh_cannot_revive_an_engine_tracked_session_but_an_interactive_sign_in_can() {
    let policy = policy(15, 8);
    let tracked = match interactive_sign_in(None, None, &policy, START) {
        SignIn::Started(record) => record,
        other => panic!("expected an engine-tracked session, got {other:?}"),
    };
    let ended = end(&tracked, EndReason::Idle, START + HOUR_MS);
    assert!(matches!(
        verified_sign_in(Some(&ended), &user(), None, &policy, START + 2 * HOUR_MS),
        SignIn::Refused {
            reason: ExpiryReason::Idle,
            ..
        }
    ));
    match interactive_sign_in(Some(&ended), None, &policy, START + 2 * HOUR_MS) {
        SignIn::Started(record) => {
            assert_eq!(record.assurance, Assurance::EngineTracked);
            assert_eq!(record.authenticated_at_ms, START + 2 * HOUR_MS);
        }
        other => panic!("expected a new session, got {other:?}"),
    }
}

#[test]
fn the_interactive_marker_never_overrides_an_auth_time_that_is_not_later_than_the_expiry() {
    let policy = policy(15, 8);
    let ended = end(&started(&policy), EndReason::Idle, START + HOUR_MS);
    for auth_time in [START, START + HOUR_MS] {
        assert!(matches!(
            interactive_sign_in(Some(&ended), Some(auth_time), &policy, START + 2 * HOUR_MS),
            SignIn::Refused {
                reason: ExpiryReason::Idle,
                ..
            }
        ));
    }
    let signed_out = end(&started(&policy), EndReason::SignedOut, START + MINUTE_MS);
    match interactive_sign_in(
        Some(&signed_out),
        Some(START),
        &policy,
        START + 2 * MINUTE_MS,
    ) {
        SignIn::Continued(record) => assert_eq!(record.authenticated_at_ms, START),
        other => panic!("expected the signed-out session to resume, got {other:?}"),
    }
}

fn strict_sign_in(existing: Option<&SessionRecord>, interactive: bool, now_ms: u64) -> SignIn {
    sign_in(
        existing,
        &user(),
        Presented {
            auth_time_ms: None,
            issued_at_ms: Some(now_ms),
            interactive,
        },
        &policy(15, 8),
        STRICT,
        now_ms,
    )
}

#[test]
fn on_an_identity_provider_deployment_the_marker_is_ignored_for_bearers_without_auth_time() {
    assert_eq!(
        strict_sign_in(None, true, START),
        SignIn::ReauthenticationRequired
    );
    let ended = end(&started(&policy(15, 8)), EndReason::Idle, START + HOUR_MS);
    assert!(matches!(
        strict_sign_in(Some(&ended), true, START + 2 * HOUR_MS),
        SignIn::Refused {
            reason: ExpiryReason::Idle,
            ..
        }
    ));
    match sign_in(
        Some(&ended),
        &user(),
        Presented {
            auth_time_ms: Some(START + HOUR_MS + 1000),
            issued_at_ms: Some(START + 2 * HOUR_MS),
            interactive: false,
        },
        &policy(15, 8),
        STRICT,
        START + 2 * HOUR_MS,
    ) {
        SignIn::Started(record) => assert_eq!(record.assurance, Assurance::IdpAuthTime),
        other => panic!("expected a new session, got {other:?}"),
    }
}

#[test]
fn zero_timeouts_never_let_a_bearer_without_auth_time_skip_the_interactive_sign_in() {
    assert_eq!(
        verified_sign_in(None, &user(), None, &policy(0, 0), START),
        SignIn::ReauthenticationRequired
    );
}
