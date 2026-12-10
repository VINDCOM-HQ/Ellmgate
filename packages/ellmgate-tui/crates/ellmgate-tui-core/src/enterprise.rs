use std::sync::Arc;

use async_trait::async_trait;

use crate::config::AuthConfig;
use crate::tokens::UserTokens;
use desktop_oidc::TokenError;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DeviceCodePrompt {
    pub verification_uri: String,
    pub verification_uri_complete: Option<String>,
    pub user_code: String,
    pub idp_host: String,
    pub expires_at_ms: u64,
    pub reason: String,
}

impl DeviceCodePrompt {
    pub fn copy_target(&self) -> &str {
        self.verification_uri_complete
            .as_deref()
            .unwrap_or(&self.verification_uri)
    }

    pub fn remaining_secs(&self, now_ms: u64) -> u64 {
        self.expires_at_ms.saturating_sub(now_ms).div_ceil(1000)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SignInPrompt {
    Browser { url: String },
    DeviceCode(DeviceCodePrompt),
}

pub type SignInPromptCallback = Arc<dyn Fn(SignInPrompt) + Send + Sync>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LoginFreshness {
    Standard,
    Fresh,
}

#[async_trait]
pub trait EnterpriseAuth: Send + Sync {
    fn available(&self) -> bool;

    async fn login(
        &self,
        config: &AuthConfig,
        freshness: LoginFreshness,
        on_prompt: SignInPromptCallback,
    ) -> Result<UserTokens, String>;

    async fn refresh(
        &self,
        config: &AuthConfig,
        tokens: &UserTokens,
    ) -> Result<UserTokens, TokenError>;
}

pub struct NoOpEnterpriseAuth;

pub(crate) const UNAVAILABLE: &str = "Enterprise single sign-on is not available in this edition";

#[async_trait]
impl EnterpriseAuth for NoOpEnterpriseAuth {
    fn available(&self) -> bool {
        false
    }

    async fn login(
        &self,
        _config: &AuthConfig,
        _freshness: LoginFreshness,
        _on_prompt: SignInPromptCallback,
    ) -> Result<UserTokens, String> {
        Err(UNAVAILABLE.to_string())
    }

    async fn refresh(
        &self,
        _config: &AuthConfig,
        _tokens: &UserTokens,
    ) -> Result<UserTokens, TokenError> {
        Err(TokenError::NotSent)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn noop_reports_unavailable() {
        let auth = NoOpEnterpriseAuth;
        assert!(!auth.available());
        let config = AuthConfig {
            admin_console_url: "http://localhost:5000".to_string(),
            idp_type: crate::config::IdpType::Oidc,
            client_id: "x".to_string(),
            discovery_url: None,
            tenant_id: None,
            scopes: vec![],
            redirect_uri: crate::config::DEFAULT_REDIRECT_URI.to_string(),
            token_exchange: None,
        };
        let sink: SignInPromptCallback = Arc::new(|_| {});
        assert!(
            auth.login(&config, LoginFreshness::Standard, sink)
                .await
                .is_err()
        );
    }

    fn prompt(complete: Option<&str>) -> DeviceCodePrompt {
        DeviceCodePrompt {
            verification_uri: "https://idp.example/device".to_string(),
            verification_uri_complete: complete.map(str::to_string),
            user_code: "WDJB-MJHT".to_string(),
            idp_host: "idp.example".to_string(),
            expires_at_ms: 10_000,
            reason: "This is an SSH session.".to_string(),
        }
    }

    #[test]
    fn the_copy_action_prefers_the_complete_link() {
        assert_eq!(
            prompt(Some("https://idp.example/device?user_code=WDJB-MJHT")).copy_target(),
            "https://idp.example/device?user_code=WDJB-MJHT"
        );
        assert_eq!(prompt(None).copy_target(), "https://idp.example/device");
    }

    #[test]
    fn the_countdown_rounds_up_and_stops_at_zero() {
        let code = prompt(None);
        assert_eq!(code.remaining_secs(0), 10);
        assert_eq!(code.remaining_secs(9_001), 1);
        assert_eq!(code.remaining_secs(10_000), 0);
        assert_eq!(code.remaining_secs(99_000), 0);
    }
}
