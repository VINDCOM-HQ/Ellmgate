use std::path::Path;

#[cfg(test)]
use ellmgate_local_storage::Binding;
use ellmgate_local_storage::SecureStore;
use std::sync::{Mutex, MutexGuard, PoisonError};

pub const REFRESH_SKEW_MS: u64 = 5 * 60 * 1000;

const SAVED_SIGN_IN_KEY: &str = "sign-in";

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

#[derive(Default)]
pub struct SessionTokens {
    held: Mutex<Option<HeldTokens>>,
}

struct HeldTokens {
    deployment: String,
    tokens: UserTokens,
}

impl SessionTokens {
    pub const fn new() -> Self {
        Self {
            held: Mutex::new(None),
        }
    }

    fn slot(&self) -> MutexGuard<'_, Option<HeldTokens>> {
        self.held.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn keep(&self, deployment: &str, tokens: &UserTokens) {
        *self.slot() = Some(HeldTokens {
            deployment: deployment.to_string(),
            tokens: tokens.clone(),
        });
    }

    pub fn current(&self, deployment: &str) -> Option<UserTokens> {
        self.slot()
            .as_ref()
            .filter(|held| held.deployment == deployment)
            .map(|held| held.tokens.clone())
    }

    pub fn replace(&self, deployment: &str, previous: &UserTokens, next: &UserTokens) -> bool {
        let mut slot = self.slot();
        let still_held = slot
            .as_ref()
            .is_some_and(|held| held.deployment == deployment && held.tokens == *previous);
        if still_held {
            *slot = Some(HeldTokens {
                deployment: deployment.to_string(),
                tokens: next.clone(),
            });
        }
        still_held
    }

    pub fn take(&self) -> Option<UserTokens> {
        self.slot().take().map(|held| held.tokens)
    }
}

pub fn process() -> &'static SessionTokens {
    static PROCESS: SessionTokens = SessionTokens::new();
    &PROCESS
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

pub fn discard_saved(dir: &Path, deployment: &str) -> anyhow::Result<()> {
    secure_store(dir, deployment)?.remove(&["tokens", SAVED_SIGN_IN_KEY])
}

#[cfg(test)]
#[path = "tokens_tests.rs"]
mod tests;
