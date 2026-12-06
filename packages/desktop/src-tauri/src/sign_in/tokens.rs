use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use desktop_oidc::OidcTokens;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{SignInFailure, SignInState};

const REFRESH_LEAD_SECS: u64 = 5 * 60;
const MAX_CLAIM_LEN: usize = 320;

#[derive(Serialize, Deserialize)]
struct StoredTokens {
    access_token: String,
    refresh_token: Option<String>,
    id_token: Option<String>,
    expires_at: u64,
}

pub(crate) fn encode(tokens: &OidcTokens) -> Result<Vec<u8>, SignInFailure> {
    serde_json::to_vec(&StoredTokens {
        access_token: tokens.access_token.clone(),
        refresh_token: tokens.refresh_token.clone(),
        id_token: tokens.id_token.clone(),
        expires_at: tokens.expires_at,
    })
    .map_err(|_| SignInFailure::KeystoreUnavailable)
}

pub(crate) fn decode(bytes: &[u8]) -> Option<OidcTokens> {
    let stored: StoredTokens = serde_json::from_slice(bytes).ok()?;
    Some(OidcTokens {
        access_token: stored.access_token,
        refresh_token: stored.refresh_token,
        id_token: stored.id_token,
        expires_at: stored.expires_at,
    })
}

pub(crate) fn store(tokens: &OidcTokens) -> Result<(), SignInFailure> {
    crate::credential_store::store_sign_in(&encode(tokens)?)
        .map_err(|_| SignInFailure::KeystoreUnavailable)
}

pub(crate) fn load() -> Result<Option<OidcTokens>, SignInFailure> {
    crate::credential_store::read_sign_in()
        .map(|stored| stored.as_deref().and_then(decode))
        .map_err(|_| SignInFailure::KeystoreUnavailable)
}

pub(crate) fn forget() {
    let _ = crate::credential_store::delete_sign_in();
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
    fn stored_tokens_round_trip_through_the_keystore_encoding() -> Result<(), SignInFailure> {
        let original = tokens(Some(jwt(r#"{"sub":"u1"}"#)), 1_900_000_000);
        let decoded = decode(&encode(&original)?).ok_or(SignInFailure::KeystoreUnavailable)?;
        assert_eq!(decoded.access_token, "access");
        assert_eq!(decoded.refresh_token.as_deref(), Some("refresh"));
        assert_eq!(decoded.id_token, original.id_token);
        assert_eq!(decoded.expires_at, 1_900_000_000);
        assert!(decode(b"not json").is_none());
        Ok(())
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
