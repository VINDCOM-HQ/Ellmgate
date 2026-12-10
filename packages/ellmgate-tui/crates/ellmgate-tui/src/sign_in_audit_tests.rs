use desktop_oidc::refresh::RefreshNext;
use ellmgate_client::SessionBearerError;
use ellmgate_engine_api::client_audit::{ClientAuditKind, ClientAuditReason};
use ellmgate_tui_core::state::AuthState;

use super::*;
use crate::state::AppState;

fn valid(entry: Entry) -> Entry {
    assert!(ClientAuditReason::parse(entry.1).is_ok(), "{}", entry.1);
    entry
}

#[test]
fn a_first_sign_in_is_interactive_and_a_sign_in_after_expiry_is_a_reauthentication() {
    let mut app = AppState::new();
    app.auth_state = AuthState::InitialAuthInProgress;
    assert_eq!(SignInKind::of(&app), SignInKind::Interactive);
    app.auth_state = AuthState::ReauthInProgress {
        reason: String::from("session expired"),
    };
    assert_eq!(SignInKind::of(&app), SignInKind::Reauthentication);
}

#[test]
fn sign_ins_use_the_same_reason_codes_as_desktop() {
    assert_eq!(
        valid(signed_in(SignInKind::Interactive)),
        (ClientAuditKind::LoginSuccess, "interactive")
    );
    assert_eq!(
        valid(signed_in(SignInKind::Reauthentication)),
        (ClientAuditKind::LoginSuccess, "reauthentication")
    );
    assert_eq!(
        valid(signed_in(SignInKind::Resumed)),
        (ClientAuditKind::LoginSuccess, "session_resumed")
    );
    assert_eq!(valid(SIGNED_OUT), (ClientAuditKind::Logout, "signed_out"));
}

#[test]
fn failures_carry_a_code_never_the_message() {
    assert_eq!(
        valid(sign_in_failed(CANCELLED)),
        (ClientAuditKind::LoginFailure, "cancelled")
    );
    assert_eq!(
        valid(sign_in_failed(KEYSTORE_UNAVAILABLE)),
        (ClientAuditKind::LoginFailure, "keystore_unavailable")
    );
    let refused = valid(bearer_refused(&SessionBearerError::DeploymentMismatch {
        console_host: Some(String::from("console.example.com")),
    }));
    assert_eq!(
        refused,
        (ClientAuditKind::LoginFailure, "deployment_mismatch")
    );
}

#[test]
fn an_ended_refresh_records_the_session_end_code_and_a_transient_one_records_nothing() {
    assert_eq!(refresh_failed(RefreshNext::RetryLater), None);
    assert_eq!(
        refresh_failed(RefreshNext::SignInAgain).map(valid),
        Some((ClientAuditKind::TokenRefreshFailure, "session_expired"))
    );
    assert_eq!(
        refresh_failed(RefreshNext::AccountRefused).map(valid),
        Some((ClientAuditKind::TokenRefreshFailure, "idp_refused"))
    );
}

#[test]
fn a_refreshed_session_the_engine_turns_down_is_a_refresh_failure_only_when_sign_in_is_needed() {
    assert_eq!(
        refreshed_bearer_refused(&SessionBearerError::ReauthenticationRequired).map(valid),
        Some((
            ClientAuditKind::TokenRefreshFailure,
            "reauthentication_required"
        ))
    );
    assert_eq!(
        refreshed_bearer_refused(&SessionBearerError::SessionExpired).map(valid),
        Some((ClientAuditKind::TokenRefreshFailure, "session_expired"))
    );
    assert_eq!(
        refreshed_bearer_refused(&SessionBearerError::RequestFailed),
        None
    );
}
