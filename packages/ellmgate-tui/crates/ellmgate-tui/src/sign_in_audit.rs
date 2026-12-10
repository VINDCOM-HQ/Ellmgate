use desktop_oidc::refresh::RefreshNext;
use ellmgate_client::SessionBearerError;
use ellmgate_engine_api::client_audit::ClientAuditKind;
use ellmgate_tui_core::state::AuthState;

use crate::audit_outbox;
use crate::state::AppState;

pub(crate) type Entry = (ClientAuditKind, &'static str);

pub(crate) const SIGNED_OUT: Entry = (ClientAuditKind::Logout, "signed_out");
pub(crate) const CANCELLED: &str = "cancelled";
pub(crate) const KEYSTORE_UNAVAILABLE: &str = "keystore_unavailable";
const SESSION_EXPIRED: &str = "session_expired";
const IDP_REFUSED: &str = "idp_refused";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SignInKind {
    Interactive,
    Reauthentication,
    Resumed,
}

impl SignInKind {
    pub(crate) fn of(app: &AppState) -> Self {
        if matches!(app.auth_state, AuthState::ReauthInProgress { .. }) {
            Self::Reauthentication
        } else {
            Self::Interactive
        }
    }

    fn code(self) -> &'static str {
        match self {
            Self::Interactive => "interactive",
            Self::Reauthentication => "reauthentication",
            Self::Resumed => "session_resumed",
        }
    }
}

pub(crate) fn signed_in(kind: SignInKind) -> Entry {
    (ClientAuditKind::LoginSuccess, kind.code())
}

pub(crate) fn sign_in_failed(code: &'static str) -> Entry {
    (ClientAuditKind::LoginFailure, code)
}

pub(crate) fn bearer_refused(error: &SessionBearerError) -> Entry {
    sign_in_failed(error.audit_code())
}

pub(crate) fn refresh_failed(next: RefreshNext) -> Option<Entry> {
    match next {
        RefreshNext::RetryLater => None,
        RefreshNext::SignInAgain => Some((ClientAuditKind::TokenRefreshFailure, SESSION_EXPIRED)),
        RefreshNext::AccountRefused => Some((ClientAuditKind::TokenRefreshFailure, IDP_REFUSED)),
    }
}

pub(crate) fn refreshed_bearer_refused(error: &SessionBearerError) -> Option<Entry> {
    error
        .requires_sign_in()
        .then(|| (ClientAuditKind::TokenRefreshFailure, error.audit_code()))
}

pub(crate) fn note(entry: Entry) {
    audit_outbox::record(entry.0, Some(entry.1));
}

#[cfg(test)]
#[path = "sign_in_audit_tests.rs"]
mod tests;
