use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use std::sync::{Mutex, MutexGuard, PoisonError};

use desktop_oidc::OidcTokens;
use serde_json::Value;

use super::SignInState;

const REFRESH_LEAD_SECS: u64 = 5 * 60;
const MAX_CLAIM_LEN: usize = 320;

#[derive(Default)]
pub(crate) struct SessionVault {
    held: Mutex<Option<OidcTokens>>,
}

impl SessionVault {
    pub(crate) const fn new() -> Self {
        Self {
            held: Mutex::new(None),
        }
    }

    fn slot(&self) -> MutexGuard<'_, Option<OidcTokens>> {
        self.held.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(crate) fn keep(&self, tokens: &OidcTokens) {
        *self.slot() = Some(tokens.clone());
    }

    pub(crate) fn current(&self) -> Option<OidcTokens> {
        self.slot().clone()
    }

    pub(crate) fn replace(&self, previous: &OidcTokens, next: &OidcTokens) -> bool {
        let mut slot = self.slot();
        let still_held = slot
            .as_ref()
            .is_some_and(|held| same_tokens(held, previous));
        if still_held {
            *slot = Some(next.clone());
        }
        still_held
    }

    pub(crate) fn take(&self) -> Option<OidcTokens> {
        self.slot().take()
    }
}

fn same_tokens(left: &OidcTokens, right: &OidcTokens) -> bool {
    left.access_token == right.access_token
        && left.refresh_token == right.refresh_token
        && left.id_token == right.id_token
        && left.expires_at == right.expires_at
}

pub(crate) fn vault() -> &'static SessionVault {
    static PROCESS: SessionVault = SessionVault::new();
    &PROCESS
}

pub(crate) fn discard_saved() {
    if crate::credential_store::discard_saved_sign_in().is_err() {
        tracing::warn!(
            event = "sign_in",
            outcome = "saved_sign_in_not_discarded",
            "a sign-in saved by an earlier version could not be removed"
        );
    }
}

pub(crate) use desktop_oidc::bearer_for;

fn claims(token: &str) -> Option<Value> {
    let segment = token.split('.').nth(1)?;
    let bytes = URL_SAFE_NO_PAD.decode(segment.trim_end_matches('=')).ok()?;
    serde_json::from_slice(&bytes).ok()
}

fn claim(claims: &Value, keys: &[&str]) -> Option<String> {
    keys.iter()
        .filter_map(|key| claims.get(*key).and_then(Value::as_str))
        .map(str::trim)
        .find(|value| {
            !value.is_empty()
                && value.len() <= MAX_CLAIM_LEN
                && !value.chars().any(char::is_control)
        })
        .map(String::from)
}

pub(crate) fn expires_at(tokens: &OidcTokens) -> u64 {
    tokens.expires_at
}

fn rfc3339_utc(epoch_secs: u64) -> Option<String> {
    let secs = i64::try_from(epoch_secs).ok()?;
    time::OffsetDateTime::from_unix_timestamp(secs)
        .ok()?
        .format(&time::format_description::well_known::Rfc3339)
        .ok()
}

pub(crate) fn refresh_due_at(tokens: &OidcTokens) -> u64 {
    expires_at(tokens).saturating_sub(REFRESH_LEAD_SECS)
}

pub(crate) fn state_of(tokens: &OidcTokens) -> SignInState {
    let identity = tokens
        .id_token
        .as_deref()
        .and_then(claims)
        .unwrap_or(Value::Null);
    SignInState {
        signed_in: true,
        expires_at: rfc3339_utc(expires_at(tokens)),
        subject: claim(&identity, &["sub", "oid"]),
        email: claim(&identity, &["email", "preferred_username", "upn"]),
        display_name: claim(&identity, &["name"]),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn jwt(payload: &str) -> String {
        format!("e30.{}.sig", URL_SAFE_NO_PAD.encode(payload.as_bytes()))
    }

    fn tokens(id_token: Option<String>, expires_at: u64) -> OidcTokens {
        OidcTokens {
            access_token: String::from("access"),
            refresh_token: Some(String::from("refresh")),
            id_token,
            expires_at,
        }
    }

    #[test]
    fn the_session_lives_only_in_the_vault_of_this_process() {
        let first = SessionVault::new();
        first.keep(&tokens(None, 1_900_000_000));
        assert_eq!(
            first.current().map(|held| held.access_token),
            Some(String::from("access"))
        );
        let second = SessionVault::new();
        assert!(second.current().is_none());
    }

    #[test]
    fn signing_out_takes_the_session_and_a_late_refresh_cannot_restore_it() {
        let vault = SessionVault::new();
        let signed = tokens(None, 1_900_000_000);
        let renewed = tokens(None, 1_900_000_600);
        vault.keep(&signed);
        assert!(vault.replace(&signed, &renewed));
        assert_eq!(
            vault.current().map(|held| held.expires_at),
            Some(1_900_000_600)
        );
        assert!(vault.take().is_some());
        assert!(!vault.replace(&renewed, &signed));
        assert!(vault.current().is_none());
    }

    #[test]
    fn the_webview_state_carries_identity_and_expiry_but_never_a_token() {
        let id = jwt(r#"{"sub":"u1","email":"a@example.com","name":"Ada","exp":1800000000}"#);
        let state = state_of(&tokens(Some(id.clone()), 1_900_000_000));
        assert_eq!(
            state,
            SignInState {
                signed_in: true,
                expires_at: Some(String::from("2030-03-17T17:46:40Z")),
                subject: Some(String::from("u1")),
                email: Some(String::from("a@example.com")),
                display_name: Some(String::from("Ada")),
            }
        );
        let wire = serde_json::to_string(&state).unwrap_or_default();
        assert!(!wire.contains(&id));
        assert!(!wire.contains("refresh"));
        assert!(!wire.contains("access"));
        assert!(wire.contains("\"expiresAt\":\"2030-03-17T17:46:40Z\""));
    }

    #[test]
    fn an_expiry_outside_the_calendar_range_is_not_shown() {
        assert_eq!(state_of(&tokens(None, u64::MAX)).expires_at, None);
    }

    #[test]
    fn hostile_claims_are_not_shown() {
        let id = jwt(r#"{"sub":"u1","email":"a@example.com\u001b[2J","name":""}"#);
        let state = state_of(&tokens(Some(id), 10));
        assert_eq!(state.email, None);
        assert_eq!(state.display_name, None);
    }

    #[test]
    fn the_engine_bearer_is_always_the_access_token() {
        assert_eq!(bearer_for(&tokens(Some(String::from("id")), 0)), "access");
        assert_eq!(bearer_for(&tokens(None, 0)), "access");
    }

    #[test]
    fn identity_is_read_from_the_id_token_never_the_access_token() {
        let mut signed = tokens(None, 10);
        let identity_shaped_access = jwt(r#"{"sub":"from-access","email":"x@example.com"}"#);
        signed.access_token = identity_shaped_access;
        let state = state_of(&signed);
        assert_eq!(state.subject, None);
        assert_eq!(state.email, None);
    }

    #[test]
    fn a_refresh_is_due_five_minutes_before_the_access_token_expires() {
        let id = jwt(r#"{"exp":2000}"#);
        assert_eq!(refresh_due_at(&tokens(Some(id), 5000)), 4700);
        assert_eq!(refresh_due_at(&tokens(None, 5000)), 4700);
        assert_eq!(refresh_due_at(&tokens(None, 10)), 0);
    }
}
