use std::path::Path;

#[cfg(test)]
use ellmgate_local_storage::Binding;
use ellmgate_local_storage::SecureStore;
use serde::{Deserialize, Serialize};

pub const REFRESH_SKEW_MS: u64 = 5 * 60 * 1000;

const SIGN_IN_STORAGE_KEY: &str = "sign-in";

fn mask_token(token: &str) -> String {
    let len = token.chars().count();
    if len == 0 {
        return "<empty>".to_string();
    }
    if len >= 8 {
        let tail: String = token.chars().skip(len - 4).collect();
        format!("<len={len} \u{2026}{tail}>")
    } else {
        format!("<len={len}>")
    }
}

fn mask_optional(token: Option<&str>) -> String {
    match token {
        Some(value) => mask_token(value),
        None => "<none>".to_string(),
    }
}

#[derive(Clone, PartialEq, Eq)]
pub struct UserTokens {
    pub access_token: String,
    pub refresh_token: Option<String>,
    pub id_token: Option<String>,
    pub expires_at_ms: u64,
    pub scope: Option<String>,
}

impl std::fmt::Debug for UserTokens {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("UserTokens")
            .field("access_token", &mask_token(&self.access_token))
            .field(
                "refresh_token",
                &mask_optional(self.refresh_token.as_deref()),
            )
            .field("id_token", &mask_optional(self.id_token.as_deref()))
            .field("expires_at_ms", &self.expires_at_ms)
            .field("scope", &self.scope)
            .finish()
    }
}

impl desktop_oidc::BearerTokens for UserTokens {
    fn access_token(&self) -> &str {
        &self.access_token
    }

    fn id_token(&self) -> Option<&str> {
        self.id_token.as_deref()
    }
}

impl UserTokens {
    pub fn needs_refresh(&self, now_ms: u64) -> bool {
        self.expires_at_ms <= now_ms.saturating_add(REFRESH_SKEW_MS)
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TokenFile {
    access_token: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    refresh_token: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    id_token: Option<String>,
    expires_at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    scope: Option<String>,
}

impl std::fmt::Debug for TokenFile {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TokenFile")
            .field("access_token", &mask_token(&self.access_token))
            .field(
                "refresh_token",
                &mask_optional(self.refresh_token.as_deref()),
            )
            .field("id_token", &mask_optional(self.id_token.as_deref()))
            .field("expires_at", &self.expires_at)
            .field("scope", &self.scope)
            .finish()
    }
}

fn secure_store(_dir: &Path, _deployment: &str) -> anyhow::Result<SecureStore> {
    #[cfg(test)]
    {
        SecureStore::open_with_key(
            _dir.join("secure"),
            Binding::local("test-user".to_string())?,
            [7; 32],
        )
    }
    #[cfg(not(test))]
    {
        crate::user_storage::open_user_store(_deployment)
    }
}

fn store_tokens(
    dir: &Path,
    deployment: &str,
    storage_key: &str,
    file: &TokenFile,
) -> anyhow::Result<()> {
    secure_store(dir, deployment)?.write_json(&["tokens", storage_key], file)
}

fn load_tokens(
    dir: &Path,
    deployment: &str,
    storage_key: &str,
) -> anyhow::Result<Option<TokenFile>> {
    secure_store(dir, deployment)?.read_json(&["tokens", storage_key])
}

fn clear_tokens(dir: &Path, deployment: &str, storage_key: &str) -> anyhow::Result<()> {
    secure_store(dir, deployment)?.remove(&["tokens", storage_key])
}

pub fn write(dir: &Path, deployment: &str, tokens: &UserTokens) -> anyhow::Result<()> {
    let file = TokenFile {
        access_token: tokens.access_token.clone(),
        refresh_token: tokens.refresh_token.clone(),
        id_token: tokens.id_token.clone(),
        expires_at: tokens.expires_at_ms,
        scope: tokens.scope.clone(),
    };
    store_tokens(dir, deployment, SIGN_IN_STORAGE_KEY, &file)
}

pub fn read(dir: &Path, deployment: &str) -> anyhow::Result<Option<UserTokens>> {
    Ok(
        load_tokens(dir, deployment, SIGN_IN_STORAGE_KEY)?.map(|file| UserTokens {
            access_token: file.access_token,
            refresh_token: file.refresh_token,
            id_token: file.id_token,
            expires_at_ms: file.expires_at,
            scope: file.scope,
        }),
    )
}

pub fn clear(dir: &Path, deployment: &str) -> anyhow::Result<()> {
    clear_tokens(dir, deployment, SIGN_IN_STORAGE_KEY)
}

#[cfg(test)]
mod tests {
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

    #[test]
    fn a_round_trip_preserves_every_field() {
        let _g = store_guard();
        let dir = scratch("ellmgate-tok-roundtrip");
        write(&dir, DEPLOYMENT, &sample()).unwrap();
        let back = read(&dir, DEPLOYMENT).unwrap().unwrap();
        assert_eq!(back, sample());
        clear(&dir, DEPLOYMENT).unwrap();
    }

    #[test]
    fn every_token_is_kept_encrypted_in_the_secure_credential_store() {
        let _g = store_guard();
        let dir = scratch("ellmgate-tok-secure");
        write(&dir, DEPLOYMENT, &sample()).unwrap();
        let stored = std::fs::read(dir.join("secure/tokens/sign-in.json")).unwrap();
        let stored = String::from_utf8_lossy(&stored);
        assert!(!stored.contains("access-value"));
        assert!(!stored.contains("refresh-value"));
        assert!(!stored.contains("id-value"));
        let back = read(&dir, DEPLOYMENT).unwrap().unwrap();
        assert_eq!(back.refresh_token.as_deref(), Some("refresh-value"));
        clear(&dir, DEPLOYMENT).unwrap();
    }

    #[test]
    fn clearing_removes_the_stored_credential() {
        let _g = store_guard();
        let dir = scratch("ellmgate-tok-clear");
        write(&dir, DEPLOYMENT, &sample()).unwrap();
        let secure_path = dir.join("secure/tokens/sign-in.json");
        assert!(secure_path.exists());
        clear(&dir, DEPLOYMENT).unwrap();
        assert!(read(&dir, DEPLOYMENT).unwrap().is_none());
        assert!(!secure_path.exists());
    }

    #[test]
    fn a_plaintext_token_file_beside_the_store_is_never_read() {
        let _g = store_guard();
        let dir = scratch("ellmgate-tok-plaintext");
        clear(&dir, DEPLOYMENT).unwrap();
        std::fs::write(
            dir.join("tokens.json"),
            r#"{"accessToken":"plaintext","expiresAt":1}"#,
        )
        .unwrap();
        assert!(read(&dir, DEPLOYMENT).unwrap().is_none());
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
}
