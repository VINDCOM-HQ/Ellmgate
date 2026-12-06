use serde_json::json;

use super::*;
use crate::session_timeout::record::Assurance;

const MINUTE_MS: u64 = 60 * 1000;
const HOUR_MS: u64 = 60 * MINUTE_MS;

#[test]
fn the_tenant_values_become_the_policy() {
    let policy = SessionPolicy::from_tenant(Some(&json!({
        "agentIdleTimeoutMinutes": 15,
        "agentAbsoluteTimeoutHours": 8
    })));
    assert_eq!(policy.idle_ms(), 15 * MINUTE_MS);
    assert_eq!(policy.absolute_ms(), 8 * HOUR_MS);
}

#[test]
fn zero_never_disables_a_timeout_and_applies_the_console_defaults() {
    let policy = SessionPolicy::from_tenant(Some(&json!({
        "agentIdleTimeoutMinutes": 0,
        "agentAbsoluteTimeoutHours": 0
    })));
    assert_eq!(policy, SessionPolicy::default());
    assert_eq!(policy.idle_ms(), DEFAULT_IDLE_MINUTES * MINUTE_MS);
    assert_eq!(policy.absolute_ms(), DEFAULT_ABSOLUTE_HOURS * HOUR_MS);
    assert_eq!(DEFAULT_IDLE_MINUTES, 60);
    assert_eq!(DEFAULT_ABSOLUTE_HOURS, 24);
}

#[test]
fn absent_values_fall_back_to_the_console_defaults_never_to_disabled() {
    for tenant in [
        None,
        Some(json!({})),
        Some(json!({"agentIdleTimeoutMinutes": null})),
    ] {
        let policy = SessionPolicy::from_tenant(tenant.as_ref());
        assert_eq!(policy.idle_ms(), DEFAULT_IDLE_MINUTES * MINUTE_MS);
        assert_eq!(policy.absolute_ms(), DEFAULT_ABSOLUTE_HOURS * HOUR_MS);
    }
    assert_eq!(SessionPolicy::default(), SessionPolicy::from_tenant(None));
}

#[test]
fn malformed_or_out_of_range_values_fall_back_to_the_defaults() {
    for value in [
        json!(0),
        json!(-1),
        json!(1.5),
        json!("15"),
        json!(true),
        json!(MAX_IDLE_MINUTES + 1),
        json!(u64::MAX),
    ] {
        let policy = SessionPolicy::from_tenant(Some(&json!({ "agentIdleTimeoutMinutes": value })));
        assert_eq!(
            policy.idle_ms(),
            DEFAULT_IDLE_MINUTES * MINUTE_MS,
            "{value}"
        );
    }
    for value in [json!(0), json!(MAX_ABSOLUTE_HOURS + 1), json!(-24)] {
        let policy =
            SessionPolicy::from_tenant(Some(&json!({ "agentAbsoluteTimeoutHours": value })));
        assert_eq!(
            policy.absolute_ms(),
            DEFAULT_ABSOLUTE_HOURS * HOUR_MS,
            "{value}"
        );
    }
    let minimal = SessionPolicy::from_tenant(Some(&json!({
        "agentIdleTimeoutMinutes": MIN_IDLE_MINUTES,
        "agentAbsoluteTimeoutHours": MIN_ABSOLUTE_HOURS
    })));
    assert_eq!(minimal.idle_ms(), MINUTE_MS);
    assert_eq!(minimal.absolute_ms(), HOUR_MS);
    let maximal = SessionPolicy::from_tenant(Some(&json!({
        "agentIdleTimeoutMinutes": MAX_IDLE_MINUTES,
        "agentAbsoluteTimeoutHours": MAX_ABSOLUTE_HOURS
    })));
    assert_eq!(maximal.idle_ms(), MAX_IDLE_MINUTES * MINUTE_MS);
    assert_eq!(maximal.absolute_ms(), MAX_ABSOLUTE_HOURS * HOUR_MS);
}

#[test]
fn a_stored_zero_from_an_earlier_engine_applies_the_defaults() {
    let stored: StoredPolicy = serde_json::from_value(json!({
        "v": 1, "deploymentId": "d", "idleMinutes": 0, "absoluteHours": 0
    }))
    .expect("parse");
    assert_eq!(stored.usable_for(Some("d")), Some(SessionPolicy::default()));
    let partial: StoredPolicy = serde_json::from_value(json!({
        "v": 1, "deploymentId": "d", "idleMinutes": 15, "absoluteHours": 0
    }))
    .expect("parse");
    let policy = partial.usable_for(Some("d")).expect("usable");
    assert_eq!(policy.idle_ms(), 15 * MINUTE_MS);
    assert_eq!(policy.absolute_ms(), DEFAULT_ABSOLUTE_HOURS * HOUR_MS);
}

#[test]
fn a_stored_policy_is_strict_and_bound_to_its_deployment() {
    let stored = StoredPolicy::new("deployment-a", SessionPolicy::from_tenant(None), None);
    let value = serde_json::to_value(&stored).expect("serialise");
    assert_eq!(
        value,
        json!({"v": 1, "deploymentId": "deployment-a", "idleMinutes": 60, "absoluteHours": 24})
    );
    let with_assurance = StoredPolicy::new(
        "deployment-a",
        SessionPolicy::from_tenant(None),
        Some(Assurance::EngineTracked),
    );
    let value = serde_json::to_value(&with_assurance).expect("serialise");
    assert_eq!(value["deploymentAssurance"], json!("engine_tracked"));
    let parsed: StoredPolicy = serde_json::from_value(value).expect("parse");
    assert_eq!(
        parsed.deployment_assurance(),
        Some(Assurance::EngineTracked)
    );
    assert_eq!(
        Assurance::parse("idp_auth_time"),
        Some(Assurance::IdpAuthTime)
    );
    assert_eq!(Assurance::parse("unknown"), None);
    assert!(
        serde_json::from_value::<StoredPolicy>(json!({
            "v": 1, "deploymentId": "d", "idleMinutes": 60, "absoluteHours": 24, "extra": 1
        }))
        .is_err()
    );
    let out_of_range: StoredPolicy = serde_json::from_value(json!({
        "v": 1, "deploymentId": "d", "idleMinutes": 100000, "absoluteHours": 24
    }))
    .expect("parse");
    assert_eq!(out_of_range.usable_for(Some("d")), None);
    let wrong_version: StoredPolicy = serde_json::from_value(json!({
        "v": 2, "deploymentId": "d", "idleMinutes": 60, "absoluteHours": 24
    }))
    .expect("parse");
    assert_eq!(wrong_version.usable_for(Some("d")), None);
    assert_eq!(
        stored.usable_for(Some("deployment-a")),
        Some(SessionPolicy::from_tenant(None))
    );
    assert_eq!(
        stored.usable_for(None),
        Some(SessionPolicy::from_tenant(None))
    );
    assert_eq!(stored.usable_for(Some("deployment-b")), None);
}
