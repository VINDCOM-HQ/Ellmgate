use ellmgate_engine_api::client_audit::ClientAuditKind;
use serde::{Deserialize, Serialize};

use crate::ipc_error::{IpcError, IpcErrorCode};
use crate::sign_in::{IdentityProvider, SessionEndCode, SignInFailure};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum SignInKind {
    Interactive,
    Reauthentication,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize, specta::Type)]
#[serde(
    tag = "action",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum AuditEvent {
    LoginSuccess {
        kind: SignInKind,
        provider: Option<IdentityProvider>,
    },
    LoginFailure {
        failure: Option<SignInFailure>,
    },
    Logout {},
    TokenRejected {},
    TokenRefreshFailed {
        code: SessionEndCode,
    },
}

const TOKEN_REJECTED: &str = "token_rejected";
const SIGNED_OUT: &str = "signed_out";

fn code_of<T: Serialize>(value: &T) -> Option<String> {
    serde_json::to_value(value)
        .ok()
        .and_then(|value| value.as_str().map(str::to_string))
}

impl AuditEvent {
    pub(crate) fn client_event(&self) -> (ClientAuditKind, Option<String>) {
        match self {
            Self::LoginSuccess { kind, .. } => (ClientAuditKind::LoginSuccess, code_of(kind)),
            Self::LoginFailure { failure } => (
                ClientAuditKind::LoginFailure,
                failure.as_ref().and_then(code_of),
            ),
            Self::TokenRejected {} => (
                ClientAuditKind::LoginFailure,
                Some(String::from(TOKEN_REJECTED)),
            ),
            Self::Logout {} => (ClientAuditKind::Logout, Some(String::from(SIGNED_OUT))),
            Self::TokenRefreshFailed { code } => {
                (ClientAuditKind::TokenRefreshFailure, code_of(code))
            }
        }
    }
}

#[tauri::command]
#[specta::specta]
pub fn record_audit_event(event: AuditEvent) -> Result<(), IpcError> {
    let (kind, reason) = event.client_event();
    if crate::engine_audit::record(kind, reason.as_deref()) {
        Ok(())
    } else {
        Err(IpcError::new(IpcErrorCode::AuditUnavailable))
    }
}

#[cfg(test)]
#[path = "audit_event_tests.rs"]
mod tests;
