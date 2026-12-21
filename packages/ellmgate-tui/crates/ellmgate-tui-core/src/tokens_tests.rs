use super::*;
use std::sync::{Mutex, MutexGuard};

const DEPLOYMENT: &str = "https://admin.example.test";

fn store_guard() -> MutexGuard<'static, ()> {
    static LOCK: Mutex<()> = Mutex::new(());
    LOCK.lock().unwrap_or_else(|poison| poison.into_inner())
}

fn scratch(name: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!("{name}-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn sample() -> UserTokens {
    UserTokens {
        access_token: "access-value".to_string(),
        refresh_token: Some("refresh-value".to_string()),
        id_token: Some("id-value".to_string()),
        expires_at_ms: 1_700_000_000_000,
        scope: Some("openid".to_string()),
    }
}

fn renewed() -> UserTokens {
    UserTokens {
        access_token: "renewed-access".to_string(),
        ..sample()
    }
}

fn save_legacy_sign_in(dir: &Path) {
    secure_store(dir, DEPLOYMENT)
        .unwrap()
        .write_json(
            &["tokens", SAVED_SIGN_IN_KEY],
            &serde_json::json!({
                "accessToken": "access-value",
                "refreshToken": "refresh-value",
                "expiresAt": u64::MAX,
            }),
        )
        .unwrap();
}

#[test]
fn the_session_is_held_only_for_its_own_deployment() {
    let session = SessionTokens::new();
    session.keep(DEPLOYMENT, &sample());
    assert_eq!(session.current(DEPLOYMENT), Some(sample()));
    assert_eq!(session.current("https://other.example.test"), None);
}

#[test]
fn a_new_process_starts_with_no_session_even_while_another_holds_one() {
    let first = SessionTokens::new();
    first.keep(DEPLOYMENT, &sample());
    let second = SessionTokens::new();
    assert_eq!(second.current(DEPLOYMENT), None);
    assert_eq!(first.current(DEPLOYMENT), Some(sample()));
}

#[test]
fn signing_out_takes_the_session_away() {
    let session = SessionTokens::new();
    session.keep(DEPLOYMENT, &sample());
    assert_eq!(session.take(), Some(sample()));
    assert_eq!(session.current(DEPLOYMENT), None);
    assert_eq!(session.take(), None);
}

#[test]
fn a_refresh_that_lands_after_sign_out_never_brings_the_session_back() {
    let session = SessionTokens::new();
    session.keep(DEPLOYMENT, &sample());
    assert!(session.replace(DEPLOYMENT, &sample(), &renewed()));
    assert_eq!(session.current(DEPLOYMENT), Some(renewed()));
    session.take();
    assert!(!session.replace(DEPLOYMENT, &renewed(), &sample()));
    assert_eq!(session.current(DEPLOYMENT), None);
}

#[test]
fn a_saved_sign_in_from_an_earlier_version_is_discarded_unread() {
    let _g = store_guard();
    let dir = scratch("ellmgate-tok-discard");
    save_legacy_sign_in(&dir);
    let saved = dir.join("secure/tokens/sign-in.json");
    assert!(saved.exists());
    discard_saved(&dir, DEPLOYMENT).unwrap();
    assert!(!saved.exists());
    discard_saved(&dir, DEPLOYMENT).unwrap();
}

#[test]
fn nothing_is_written_to_the_secure_store_when_a_session_is_kept() {
    let _g = store_guard();
    let dir = scratch("ellmgate-tok-memory");
    discard_saved(&dir, DEPLOYMENT).unwrap();
    let session = SessionTokens::new();
    session.keep(DEPLOYMENT, &sample());
    assert!(!dir.join("secure/tokens/sign-in.json").exists());
}

#[test]
fn the_api_bearer_is_always_the_access_token() {
    assert_eq!(desktop_oidc::bearer_for(&sample()), "access-value");
}

#[test]
fn needs_refresh_within_skew() {
    let tokens = sample();
    assert!(tokens.needs_refresh(1_700_000_000_000));
    assert!(!tokens.needs_refresh(1_600_000_000_000));
}
