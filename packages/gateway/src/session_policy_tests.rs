use std::time::Duration;

use super::{CLOCK_SKEW_SECONDS, SessionPolicy};
use crate::error::{GatewayError, TokenRejection};

const NOW: i64 = 1_800_000_000;
const DAY: i64 = 24 * 3600;
const REQUIRED: bool = true;
const OPTIONAL: bool = false;

fn expired(result: Result<(), GatewayError>) -> bool {
    matches!(
        result,
        Err(GatewayError::TokenRejected(TokenRejection::SessionExpired))
    )
}

fn reauthenticate(result: Result<(), GatewayError>) -> bool {
    matches!(
        result,
        Err(GatewayError::TokenRejected(
            TokenRejection::ReauthenticationRequired
        ))
    )
}

fn skew() -> i64 {
    i64::try_from(CLOCK_SKEW_SECONDS).unwrap_or(0)
}

#[test]
fn an_absent_setting_applies_the_24_hour_default() {
    let policy = SessionPolicy::from_hours(None);
    assert_eq!(policy, SessionPolicy::default());
    assert_eq!(policy.absolute(), Some(Duration::from_secs(24 * 3600)));
}

#[test]
fn zero_disables_the_absolute_timeout_only_when_configured() {
    let disabled = SessionPolicy::from_hours(Some(0));
    assert_eq!(disabled.absolute(), None);
    assert!(disabled.evaluate(None, REQUIRED, NOW).is_ok());
    assert!(
        disabled
            .evaluate(Some(NOW - 400 * DAY), REQUIRED, NOW)
            .is_ok()
    );
}

#[test]
fn a_session_inside_the_timeout_is_admitted() {
    assert!(
        SessionPolicy::default()
            .evaluate(Some(NOW - 3600), REQUIRED, NOW)
            .is_ok()
    );
}

#[test]
fn the_boundary_is_the_timeout_plus_the_clock_skew_tolerance() {
    let policy = SessionPolicy::default();
    for require in [REQUIRED, OPTIONAL] {
        assert!(
            policy
                .evaluate(Some(NOW - DAY - skew()), require, NOW)
                .is_ok()
        );
        assert!(expired(policy.evaluate(
            Some(NOW - DAY - skew() - 1),
            require,
            NOW
        )));
    }
}

#[test]
fn a_configured_timeout_is_measured_in_hours() {
    let policy = SessionPolicy::from_hours(Some(8));
    assert!(policy.evaluate(Some(NOW - 7 * 3600), REQUIRED, NOW).is_ok());
    assert!(expired(policy.evaluate(
        Some(NOW - 9 * 3600),
        REQUIRED,
        NOW
    )));
}

#[test]
fn a_bearer_without_auth_time_must_reauthenticate_when_its_issuer_requires_it() {
    assert!(reauthenticate(
        SessionPolicy::default().evaluate(None, REQUIRED, NOW)
    ));
    assert!(reauthenticate(
        SessionPolicy::from_hours(Some(1)).evaluate(None, REQUIRED, NOW)
    ));
}

#[test]
fn a_bearer_without_auth_time_is_admitted_when_its_issuer_does_not_require_it() {
    assert!(
        SessionPolicy::default()
            .evaluate(None, OPTIONAL, NOW)
            .is_ok()
    );
    assert!(
        SessionPolicy::from_hours(Some(1))
            .evaluate(None, OPTIONAL, NOW)
            .is_ok()
    );
}

#[test]
fn a_present_auth_time_is_enforced_even_when_it_is_not_required() {
    let policy = SessionPolicy::from_hours(Some(8));
    assert!(policy.evaluate(Some(NOW - 7 * 3600), OPTIONAL, NOW).is_ok());
    assert!(expired(policy.evaluate(
        Some(NOW - 9 * 3600),
        OPTIONAL,
        NOW
    )));
}

#[test]
fn an_auth_time_slightly_ahead_of_the_gateway_clock_is_tolerated() {
    let policy = SessionPolicy::default();
    assert!(policy.evaluate(Some(NOW + skew()), REQUIRED, NOW).is_ok());
    assert!(matches!(
        policy.evaluate(Some(NOW + skew() + 1), OPTIONAL, NOW),
        Err(GatewayError::Unauthenticated)
    ));
}

#[test]
fn an_out_of_range_setting_is_refused_by_the_wire_validator() {
    assert!(SessionPolicy::validated_hours(720).is_ok());
    assert!(SessionPolicy::validated_hours(721).is_err());
}
