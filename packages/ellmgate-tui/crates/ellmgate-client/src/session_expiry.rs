use ellmgate_engine_api::event_data::{SessionExpiryReason, SignInExpiredEvent};
use serde_json::Value;

use crate::client::EngineError;

pub const SESSION_EXPIRED_CODE: &str = "session_expired";
pub const REAUTHENTICATION_REQUIRED_CODE: &str = "reauthentication_required";
const UNAUTHORIZED: u16 = 401;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExpiryReason {
    Idle,
    Absolute,
    InteractiveSignInRequired,
    Unknown,
}

impl ExpiryReason {
    fn from_value(value: Option<&Value>) -> Self {
        match value.and_then(Value::as_str) {
            Some("idle") => Self::Idle,
            Some("absolute") => Self::Absolute,
            _ => Self::Unknown,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SessionExpired {
    pub reason: ExpiryReason,
}

impl std::fmt::Display for SessionExpired {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self.reason {
            ExpiryReason::Idle => {
                "Your session has expired after a period of inactivity. Sign in again to continue."
            }
            ExpiryReason::Absolute => {
                "Your session reached its maximum length. Sign in again to continue."
            }
            ExpiryReason::InteractiveSignInRequired => {
                "A fresh sign-in is needed. Sign in again to continue."
            }
            ExpiryReason::Unknown => "Your session has expired. Sign in again to continue.",
        })
    }
}

impl std::error::Error for SessionExpired {}

pub(crate) fn session_expired_from(error: &EngineError) -> Option<SessionExpired> {
    if error.status != UNAUTHORIZED {
        return None;
    }
    match error.code.as_str() {
        SESSION_EXPIRED_CODE => Some(SessionExpired {
            reason: ExpiryReason::from_value(error.detail("reason")),
        }),
        REAUTHENTICATION_REQUIRED_CODE => Some(SessionExpired {
            reason: ExpiryReason::InteractiveSignInRequired,
        }),
        _ => None,
    }
}

pub fn from_event(event: &SignInExpiredEvent) -> SessionExpired {
    let reason = match event.reason {
        SessionExpiryReason::Idle => ExpiryReason::Idle,
        SessionExpiryReason::Absolute => ExpiryReason::Absolute,
    };
    SessionExpired { reason }
}

pub fn is_session_expired(error: &anyhow::Error) -> bool {
    error.downcast_ref::<SessionExpired>().is_some()
}

#[cfg(test)]
#[path = "session_expiry_tests.rs"]
mod tests;
