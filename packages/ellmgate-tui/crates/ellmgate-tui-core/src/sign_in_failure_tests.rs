use desktop_oidc::challenge::{ChallengeOutcome, outcome_message};
use ellmgate_engine_api::client_audit::ClientAuditReason;

use super::*;
use crate::local_sign_in::{LocalOutcome, Secret, outcome_from};

fn is_code(code: &str) -> bool {
    ClientAuditReason::parse(code).is_ok()
}

#[test]
fn known_enterprise_failures_have_their_own_codes() {
    assert_eq!(enterprise_failure_code(PORTS_BUSY), "ports_busy");
    assert_eq!(enterprise_failure_code(SIGN_IN_DENIED), SIGN_IN_REJECTED);
    assert_eq!(enterprise_failure_code(CODE_EXPIRED), "device_code_expired");
    assert_eq!(
        enterprise_failure_code(DEVICE_UNSUPPORTED),
        "device_sign_in_unsupported"
    );
    assert_eq!(
        enterprise_failure_code(INVALID_SETTING),
        "invalid_sign_in_setting"
    );
    assert_eq!(enterprise_failure_code(UNAVAILABLE), "sso_unavailable");
    for (_, code) in ENTERPRISE_FAILURES {
        assert!(is_code(code), "{code}");
    }
}

#[test]
fn an_unknown_enterprise_failure_never_carries_its_text() {
    let code = enterprise_failure_code("sign-in was rejected: access_denied for ada@example.com");
    assert_eq!(code, SIGN_IN_FAILED);
    assert!(is_code(code));
}

#[test]
fn local_refusals_map_to_codes_from_their_outcome() {
    assert_eq!(
        local_failure_code(&outcome_from(Ok(ChallengeOutcome::InvalidCredentials))),
        Some("invalid_credentials")
    );
    assert_eq!(
        local_failure_code(&outcome_from(Ok(
            ChallengeOutcome::TemporaryPasswordExpired
        ))),
        Some("temporary_password_expired")
    );
    assert_eq!(
        local_failure_code(&outcome_from(Ok(ChallengeOutcome::NotAvailable))),
        Some("password_sign_in_unavailable")
    );
    assert_eq!(
        local_failure_code(&outcome_from(Ok(ChallengeOutcome::SessionExpired))),
        Some(SIGN_IN_TIMED_OUT)
    );
    assert_eq!(
        local_failure_code(&outcome_from(Err(desktop_oidc::TokenError::NotSent))),
        Some("unreachable")
    );
    assert_eq!(
        local_failure_code(&outcome_from(Err(
            desktop_oidc::TokenError::InvalidResponse
        ))),
        Some("console_invalid_response")
    );
    assert_eq!(
        local_failure_code(&LocalOutcome::Failed(String::from(NOT_LOCAL))),
        Some("not_configured")
    );
}

#[test]
fn rate_limits_and_refusals_fall_back_to_a_fixed_code() {
    for outcome in [
        ChallengeOutcome::RateLimited {
            retry_after_secs: 30,
        },
        ChallengeOutcome::Refused(String::from("client ada@example.com not allowed")),
    ] {
        assert_eq!(
            local_failure_code(&LocalOutcome::Failed(outcome_message(&outcome))),
            Some(SIGN_IN_REJECTED)
        );
    }
}

#[test]
fn steps_that_continue_the_sign_in_are_not_failures() {
    assert_eq!(
        local_failure_code(&LocalOutcome::PasswordChangeRequired {
            auth_session: Secret::new(),
        }),
        None
    );
    assert_eq!(
        local_failure_code(&LocalOutcome::InvalidNewPassword {
            auth_session: Secret::new(),
            message: String::from("Too short"),
        }),
        None
    );
}

#[test]
fn every_local_code_is_a_valid_audit_reason() {
    for (_, code) in local_failures() {
        assert!(is_code(code), "{code}");
    }
    assert!(is_code(SIGN_IN_REJECTED));
    assert!(is_code(SIGN_IN_TIMED_OUT));
}
