use desktop_oidc::challenge::{ChallengeOutcome, outcome_message};

use crate::enterprise::UNAVAILABLE;
use crate::local_sign_in::{LocalOutcome, NOT_LOCAL, UNREACHABLE, UNUSABLE_REPLY};
use crate::oidc_sign_in::{
    CODE_EXPIRED, DEVICE_UNSUPPORTED, INVALID_SETTING, LOCAL_SIGN_IN_IS_IN_APP, PORTS_BUSY,
    SIGN_IN_DENIED,
};

pub const SIGN_IN_FAILED: &str = "sign_in_failed";
pub const SIGN_IN_REJECTED: &str = "sign_in_rejected";
pub const SIGN_IN_TIMED_OUT: &str = "sign_in_timed_out";

const ENTERPRISE_FAILURES: [(&str, &str); 7] = [
    (PORTS_BUSY, "ports_busy"),
    (SIGN_IN_DENIED, SIGN_IN_REJECTED),
    (CODE_EXPIRED, "device_code_expired"),
    (DEVICE_UNSUPPORTED, "device_sign_in_unsupported"),
    (INVALID_SETTING, "invalid_sign_in_setting"),
    (LOCAL_SIGN_IN_IS_IN_APP, "not_configured"),
    (UNAVAILABLE, "sso_unavailable"),
];

pub fn enterprise_failure_code(message: &str) -> &'static str {
    ENTERPRISE_FAILURES
        .iter()
        .find(|(known, _)| *known == message)
        .map_or(SIGN_IN_FAILED, |(_, code)| code)
}

fn local_failures() -> [(String, &'static str); 6] {
    [
        (String::from(UNREACHABLE), "unreachable"),
        (String::from(UNUSABLE_REPLY), "console_invalid_response"),
        (String::from(NOT_LOCAL), "not_configured"),
        (
            outcome_message(&ChallengeOutcome::InvalidCredentials),
            "invalid_credentials",
        ),
        (
            outcome_message(&ChallengeOutcome::TemporaryPasswordExpired),
            "temporary_password_expired",
        ),
        (
            outcome_message(&ChallengeOutcome::NotAvailable),
            "password_sign_in_unavailable",
        ),
    ]
}

pub fn local_failure_code(outcome: &LocalOutcome) -> Option<&'static str> {
    match outcome {
        LocalOutcome::SignedIn(_)
        | LocalOutcome::PasswordChangeRequired { .. }
        | LocalOutcome::InvalidNewPassword { .. } => None,
        LocalOutcome::Restart(_) => Some(SIGN_IN_TIMED_OUT),
        LocalOutcome::Failed(message) => Some(
            local_failures()
                .iter()
                .find(|(known, _)| known == message)
                .map_or(SIGN_IN_REJECTED, |(_, code)| code),
        ),
    }
}

#[cfg(test)]
#[path = "sign_in_failure_tests.rs"]
mod tests;
