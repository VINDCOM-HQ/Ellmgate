use ellmgate_engine_api::Data;
use ellmgate_engine_api::enrollment::{
    SignInCredential, SignInEndReason, SignInSettings, SignInStatus,
};

use crate::client::{Client, EngineError, refusal_of};

const DEPLOYMENT_MISMATCH_CODE: &str = "deployment_mismatch";
const DEVICE_NOT_RECOGNISED_CODE: &str = "device_not_recognised";
const ENROLLMENT_REVOKED_CODE: &str = "enrollment_revoked";
const ENROLLED_DEVICE_REQUIRED_CODE: &str = "enrolled_device_required";
const MAX_CONSOLE_HOST_LEN: usize = 260;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SessionEnd {
    SignedOut,
    IdpRefused,
}

impl SessionEnd {
    pub fn reason(self) -> SignInEndReason {
        match self {
            Self::SignedOut => SignInEndReason::SignedOut,
            Self::IdpRefused => SignInEndReason::IdpRefused,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SessionBearerError {
    Invalid,
    UntrustedConsole,
    IdentityMismatch,
    DeploymentMismatch { console_host: Option<String> },
    DeviceNotRecognised { console_host: Option<String> },
    EnrollmentRevoked,
    EnrolledDeviceRequired,
    SessionExpired,
    ReauthenticationRequired,
    StorageUnavailable,
    RequestFailed,
}

impl std::fmt::Display for SessionBearerError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let message = match self {
            Self::Invalid => "the sign-in credential was rejected",
            Self::UntrustedConsole => "the admin console signing key is not trusted on this device",
            Self::IdentityMismatch => "restart Ellmgate to sign in with a different account",
            Self::DeploymentMismatch {
                console_host: Some(host),
            } => {
                return write!(
                    f,
                    "This device is enrolled with a different Ellmgate deployment ({host})"
                );
            }
            Self::DeploymentMismatch { console_host: None } => {
                "This device is enrolled with a different Ellmgate deployment"
            }
            Self::DeviceNotRecognised {
                console_host: Some(host),
            } => {
                return write!(
                    f,
                    "The admin console at {host} does not recognise this device's enrolment; the device may have been unenrolled, or the console was replaced by a different deployment"
                );
            }
            Self::DeviceNotRecognised { console_host: None } => {
                "Your organisation's admin console does not recognise this device's enrolment; the device may have been unenrolled, or the console was replaced by a different deployment"
            }
            Self::EnrollmentRevoked => "This device's enrolment was revoked by your administrator",
            Self::EnrolledDeviceRequired => "This organisation requires an enrolled device",
            Self::SessionExpired => "Your session has expired",
            Self::ReauthenticationRequired => "A fresh sign-in is needed",
            Self::StorageUnavailable => "secure session storage is unavailable",
            Self::RequestFailed => "could not update the runtime sign-in",
        };
        f.write_str(message)
    }
}

impl SessionBearerError {
    pub fn remedy(&self) -> &'static str {
        match self {
            Self::UntrustedConsole => {
                "Ask your administrator to re-enrol this device with the console's current signing key."
            }
            Self::DeploymentMismatch { .. } | Self::DeviceNotRecognised { .. } => {
                "Ask your IT administrator to re-enrol it for this organisation."
            }
            Self::EnrollmentRevoked => "Ask IT to re-enrol it.",
            Self::EnrolledDeviceRequired => "Ask IT to enrol this device.",
            Self::SessionExpired | Self::ReauthenticationRequired => "Sign in again to continue.",
            _ => "Restart Ellmgate and sign in again.",
        }
    }

    pub fn audit_code(&self) -> &'static str {
        match self {
            Self::Invalid => "sign_in_rejected",
            Self::UntrustedConsole => "untrusted_console",
            Self::IdentityMismatch => "identity_changed",
            Self::DeploymentMismatch { .. } => "deployment_mismatch",
            Self::DeviceNotRecognised { .. } => "device_not_recognised",
            Self::EnrollmentRevoked => "enrollment_revoked",
            Self::EnrolledDeviceRequired => "enrolled_device_required",
            Self::SessionExpired => "session_expired",
            Self::ReauthenticationRequired => "reauthentication_required",
            Self::StorageUnavailable => "keystore_unavailable",
            Self::RequestFailed => "engine_unavailable",
        }
    }

    pub fn requires_sign_in(&self) -> bool {
        matches!(self, Self::SessionExpired | Self::ReauthenticationRequired)
    }

    pub fn message(&self) -> String {
        format!("{self}. {}", self.remedy())
    }
}

impl std::error::Error for SessionBearerError {}

fn displayable_console_host(value: &str) -> Option<String> {
    let safe = !value.is_empty()
        && value.len() <= MAX_CONSOLE_HOST_LEN
        && value.bytes().all(|byte| {
            byte.is_ascii_lowercase()
                || byte.is_ascii_digit()
                || matches!(byte, b'.' | b'-' | b':' | b'[' | b']')
        });
    safe.then(|| value.to_string())
}

fn console_host(error: &EngineError) -> Option<String> {
    error
        .detail("consoleHost")
        .and_then(serde_json::Value::as_str)
        .and_then(displayable_console_host)
}

const CONFIG_UNVERIFIED_CODE: &str = "config_unverified";

pub(crate) fn enrolment_refusal_text(error: &EngineError) -> Option<String> {
    let host = console_host(error);
    match error.code.as_str() {
        DEPLOYMENT_MISMATCH_CODE => {
            Some(SessionBearerError::DeploymentMismatch { console_host: host }.message())
        }
        DEVICE_NOT_RECOGNISED_CODE => {
            Some(SessionBearerError::DeviceNotRecognised { console_host: host }.message())
        }
        ENROLLMENT_REVOKED_CODE => Some(SessionBearerError::EnrollmentRevoked.message()),
        CONFIG_UNVERIFIED_CODE => Some(match host {
            Some(host) => format!(
                "This device could not verify your organisation's configuration from {host}. If that admin console was replaced or reinstalled, this device is still enrolled with the old one. Ask your IT administrator to re-enrol it for this organisation."
            ),
            None => String::from(
                "This device could not verify your organisation's configuration. If the admin console was replaced or reinstalled, this device is still enrolled with the old one. Ask your IT administrator to re-enrol it for this organisation.",
            ),
        }),
        _ => None,
    }
}

pub(crate) fn bearer_failure(error: &EngineError) -> SessionBearerError {
    match (error.status, error.code.as_str()) {
        (401, crate::session_expiry::REAUTHENTICATION_REQUIRED_CODE) => {
            SessionBearerError::ReauthenticationRequired
        }
        (401, crate::session_expiry::SESSION_EXPIRED_CODE) => SessionBearerError::SessionExpired,
        (401, _) => SessionBearerError::Invalid,
        (502, _) => SessionBearerError::UntrustedConsole,
        (409, DEPLOYMENT_MISMATCH_CODE) => SessionBearerError::DeploymentMismatch {
            console_host: console_host(error),
        },
        (409, DEVICE_NOT_RECOGNISED_CODE) => SessionBearerError::DeviceNotRecognised {
            console_host: console_host(error),
        },
        (409, _) => SessionBearerError::IdentityMismatch,
        (403, ENROLLMENT_REVOKED_CODE) => SessionBearerError::EnrollmentRevoked,
        (403, ENROLLED_DEVICE_REQUIRED_CODE) => SessionBearerError::EnrolledDeviceRequired,
        (503, _) => SessionBearerError::StorageUnavailable,
        _ => SessionBearerError::RequestFailed,
    }
}

impl Client {
    async fn send_session_change(
        &self,
        request: crate::transport::ReqBuilder,
        expected: reqwest::StatusCode,
    ) -> Result<crate::transport::Resp, SessionBearerError> {
        let response = request
            .send()
            .await
            .map_err(|_| SessionBearerError::RequestFailed)?;
        if response.status() == expected {
            return Ok(response);
        }
        Err(bearer_failure(&refusal_of(response).await))
    }

    pub async fn set_session_bearer(
        &self,
        bearer: &str,
        interactive: bool,
        authenticated_at_secs: Option<u64>,
    ) -> Result<(), SessionBearerError> {
        let body = SignInCredential {
            bearer: bearer.to_string(),
            agent_type: Some(ellmgate_engine_api::enrollment::AgentType::Tui),
            agent_version: Some(ellmgate_product_version::current().to_string()),
            interactive: interactive.then_some(true),
            authenticated_at: authenticated_at_secs.map(|seconds| {
                ellmgate_engine_api::Timestamp::from_millis(seconds.saturating_mul(1000))
            }),
        };
        let response = self
            .send_session_change(
                self.request(reqwest::Method::PUT, "/sign-in").json(&body),
                reqwest::StatusCode::OK,
            )
            .await?;
        let bytes = response
            .bytes()
            .await
            .map_err(|_| SessionBearerError::RequestFailed)?;
        serde_json::from_slice::<Data<SignInStatus>>(&bytes)
            .map(|_| ())
            .map_err(|_| SessionBearerError::RequestFailed)
    }

    pub async fn end_session(&self, end: SessionEnd) -> Result<(), SessionBearerError> {
        let reason = match end.reason() {
            SignInEndReason::SignedOut => "signed_out",
            SignInEndReason::IdpRefused => "idp_refused",
        };
        self.send_session_change(
            self.request(reqwest::Method::DELETE, "/sign-in")
                .query(&[("endReason", reason)]),
            reqwest::StatusCode::NO_CONTENT,
        )
        .await
        .map(|_| ())
    }

    pub async fn sign_in_settings(&self) -> anyhow::Result<SignInSettings> {
        crate::client::decode_reply(
            self.request(reqwest::Method::GET, "/sign-in/settings"),
            "getSignInSettings",
        )
        .await
    }

    pub async fn session_status(&self) -> anyhow::Result<SignInStatus> {
        crate::client::decode_reply(
            self.request(reqwest::Method::GET, "/sign-in"),
            "getSignInStatus",
        )
        .await
    }
}

#[cfg(test)]
#[path = "session_bearer_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "sign_in_settings_tests.rs"]
mod sign_in_settings_tests;
