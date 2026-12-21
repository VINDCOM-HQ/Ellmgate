use crate::config::AuthConfig;
use crate::enterprise::{EnterpriseAuth, LoginFreshness, SignInPrompt, SignInPromptCallback};
use crate::tokens::UserTokens;
use async_trait::async_trait;
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use desktop_oidc::TokenError;
use desktop_oidc::refresh::RefreshRequest;
use desktop_oidc::revoke::{Revocation, RevokeRequest};
use desktop_oidc::token_exchange::{ExchangeRequest, exchange_for_api_token};

use crate::oidc_sign_in::device::{Pacer, SystemPacer, device_login};
use crate::oidc_sign_in::flow::{
    DeviceReason, FlowSetting, Selected, Surroundings, after_binding, device_before_binding,
    falls_back_when_browser_fails, parse_setting,
};
use crate::oidc_sign_in::loopback::{BoundCallback, candidate_ports, parse_loopback};

mod device;
#[cfg(test)]
#[cfg(debug_assertions)]
#[path = "fake_idp_tests.rs"]
mod fake_idp;
mod flow;
mod loopback;

pub use device::{CODE_EXPIRED, DEVICE_UNSUPPORTED, SIGN_IN_DENIED};
pub use flow::{FLOW_ENV, INVALID_SETTING};
pub use loopback::PORTS_BUSY;

pub struct OidcSignIn;

pub const LOCAL_SIGN_IN_IS_IN_APP: &str =
    "The admin console signs you in here with your email and password, not in a browser.";

pub(crate) async fn with_api_token(
    config: &AuthConfig,
    tokens: desktop_oidc::OidcTokens,
) -> Result<desktop_oidc::OidcTokens, TokenError> {
    match config.token_exchange.as_deref() {
        Some(token_endpoint) => {
            exchange_for_api_token(
                &ExchangeRequest {
                    token_endpoint,
                    client_id: &config.client_id,
                },
                tokens,
            )
            .await
        }
        None => Ok(tokens),
    }
}

pub fn provider_for(
    config: &AuthConfig,
    enterprise: &std::sync::Arc<dyn EnterpriseAuth>,
) -> std::sync::Arc<dyn EnterpriseAuth> {
    match config.idp_type {
        crate::config::IdpType::Local => std::sync::Arc::new(OidcSignIn),
        crate::config::IdpType::Oidc => enterprise.clone(),
    }
}

fn random_token(len: usize) -> Result<String, String> {
    let mut buf = vec![0u8; len];
    getrandom::getrandom(&mut buf).map_err(|_| "system CSPRNG unavailable".to_string())?;
    Ok(URL_SAFE_NO_PAD.encode(buf))
}

fn pkce_verifier() -> Result<String, String> {
    random_token(32)
}

fn random_state() -> Result<String, String> {
    random_token(16)
}

struct LoginSecrets {
    verifier: String,
    state: String,
    nonce: String,
}

impl LoginSecrets {
    fn generate() -> Result<Self, String> {
        Ok(Self {
            verifier: pkce_verifier()?,
            state: random_state()?,
            nonce: random_token(16)?,
        })
    }

    fn params<'a>(
        &'a self,
        config: &'a AuthConfig,
        redirect_uri: &'a str,
        freshness: LoginFreshness,
    ) -> desktop_oidc::AuthorizationParams<'a> {
        desktop_oidc::AuthorizationParams {
            client_id: &config.client_id,
            redirect_uri,
            scopes: &config.scopes,
            verifier: &self.verifier,
            state: &self.state,
            nonce: &self.nonce,
            sign_in: sign_in_for(freshness),
        }
    }
}

pub(crate) fn to_user_tokens(tokens: desktop_oidc::OidcTokens) -> UserTokens {
    UserTokens {
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token,
        id_token: tokens.id_token,
        expires_at_ms: tokens.expires_at.saturating_mul(1000),
        scope: None,
    }
}

fn sign_in_for(freshness: LoginFreshness) -> desktop_oidc::SignIn<'static> {
    match freshness {
        LoginFreshness::Fresh => desktop_oidc::SignIn::Fresh,
        LoginFreshness::Standard => desktop_oidc::SignIn::Standard { prompt: None },
    }
}

pub(crate) fn sign_in_checks(
    config: &AuthConfig,
    freshness: LoginFreshness,
    started_ms: u64,
) -> desktop_oidc::SignInChecks<'_> {
    desktop_oidc::SignInChecks {
        tenant: config
            .tenant_id
            .as_deref()
            .filter(|tenant| !tenant.is_empty()),
        authenticated_after_secs: (freshness == LoginFreshness::Fresh).then_some(started_ms / 1000),
    }
}

pub(crate) fn discovery_url(config: &AuthConfig) -> Result<&str, String> {
    config
        .discovery_url
        .as_deref()
        .filter(|url| !url.is_empty())
        .ok_or_else(|| "enterprise sign-in is missing a discovery URL".to_string())
}

pub async fn revoke(config: &AuthConfig, tokens: &UserTokens) -> Revocation {
    let (Ok(discovery), Some(refresh_token)) =
        (discovery_url(config), tokens.refresh_token.as_deref())
    else {
        return Revocation::NotOffered;
    };
    desktop_oidc::revoke::revoke_refresh_token(&RevokeRequest {
        discovery_url: discovery,
        client_id: &config.client_id,
        refresh_token,
    })
    .await
}

pub(crate) struct LoginEnvironment<'a> {
    pub setting: Option<String>,
    pub surroundings: Surroundings,
    pub ports: &'a [u16],
    pub pacer: &'a dyn Pacer,
    pub open_browser: &'a (dyn Fn(&str) -> bool + Send + Sync),
}

enum LoopbackOutcome {
    Signed(UserTokens),
    BrowserFailed,
}

async fn loopback_login(
    config: &AuthConfig,
    freshness: LoginFreshness,
    bound: BoundCallback,
    on_prompt: &SignInPromptCallback,
    environment: &LoginEnvironment<'_>,
    setting: FlowSetting,
) -> Result<LoopbackOutcome, String> {
    let discovery = discovery_url(config)?;
    let started_ms = environment.pacer.now_ms();
    let secrets = LoginSecrets::generate()?;
    let redirect_uri = bound.redirect_uri.clone();
    let params = secrets.params(config, &redirect_uri, freshness);
    let url = desktop_oidc::build_auth_url(discovery, &params).await?;

    on_prompt(SignInPrompt::Browser { url: url.clone() });
    if !(environment.open_browser)(&url) && falls_back_when_browser_fails(setting) {
        return Ok(LoopbackOutcome::BrowserFailed);
    }

    let callback = loopback::wait_for_callback(bound).await?;

    if let Some(error) = callback.error {
        let detail = callback.error_description.unwrap_or(error);
        return Err(format!("sign-in was rejected: {detail}"));
    }

    if callback.state.as_deref() != Some(secrets.state.as_str()) {
        return Err("sign-in state mismatch; please try again".to_string());
    }

    let code = callback
        .code
        .ok_or_else(|| "sign-in did not return an authorization code".to_string())?;

    let checks = sign_in_checks(config, freshness, started_ms);
    let signed = desktop_oidc::exchange_code(discovery, &params, &code, checks)
        .await
        .map_err(|error| error.to_string())?;
    let tokens = with_api_token(config, signed)
        .await
        .map_err(|error| error.to_string())?;

    Ok(LoopbackOutcome::Signed(to_user_tokens(tokens)))
}

async fn bind_for(config: &AuthConfig, ports: &[u16]) -> Result<BoundCallback, String> {
    parse_loopback(&config.redirect_uri)?;
    loopback::bind_callback_on(&config.redirect_uri, ports).await
}

pub(crate) async fn login_with(
    config: &AuthConfig,
    freshness: LoginFreshness,
    on_prompt: SignInPromptCallback,
    environment: LoginEnvironment<'_>,
) -> Result<UserTokens, String> {
    let setting = parse_setting(environment.setting.as_deref())?;
    discovery_url(config)?;
    let device = |reason: DeviceReason| {
        device_login(config, freshness, reason, &on_prompt, environment.pacer)
    };
    if let Some(reason) = device_before_binding(setting, environment.surroundings) {
        return device(reason).await;
    }
    let bound = bind_for(config, environment.ports).await;
    match after_binding(setting, bound)? {
        Selected::Device(reason) => device(reason).await,
        Selected::Loopback(bound) => {
            match loopback_login(config, freshness, bound, &on_prompt, &environment, setting)
                .await?
            {
                LoopbackOutcome::Signed(tokens) => Ok(tokens),
                LoopbackOutcome::BrowserFailed => device(DeviceReason::BrowserFailed).await,
            }
        }
    }
}

fn configured_ports(config: &AuthConfig) -> Result<Vec<u16>, String> {
    let (port, _path) = parse_loopback(&config.redirect_uri)?;
    Ok(candidate_ports(port))
}

#[async_trait]
impl EnterpriseAuth for OidcSignIn {
    fn available(&self) -> bool {
        true
    }

    async fn login(
        &self,
        config: &AuthConfig,
        freshness: LoginFreshness,
        on_prompt: SignInPromptCallback,
    ) -> Result<UserTokens, String> {
        if crate::local_sign_in::uses_local_sign_in(config) {
            return Err(String::from(LOCAL_SIGN_IN_IS_IN_APP));
        }
        let ports = configured_ports(config)?;
        let environment = LoginEnvironment {
            setting: flow::setting_from_env(),
            surroundings: Surroundings::detect(),
            ports: &ports,
            pacer: &SystemPacer,
            open_browser: &crate::browser::open_url,
        };
        login_with(config, freshness, on_prompt, environment).await
    }

    async fn refresh(
        &self,
        config: &AuthConfig,
        tokens: &UserTokens,
    ) -> Result<UserTokens, TokenError> {
        let discovery = discovery_url(config).map_err(|_| TokenError::NotSent)?;
        let refresh_token = tokens.refresh_token.as_deref().ok_or(TokenError::NotSent)?;
        let refreshed = desktop_oidc::refresh::refresh_tokens(&RefreshRequest {
            discovery_url: discovery,
            client_id: &config.client_id,
            scopes: &config.scopes,
            refresh_token,
            previous_id_token: tokens.id_token.as_deref(),
        })
        .await?;
        Ok(to_user_tokens(with_api_token(config, refreshed).await?))
    }
}

#[cfg(test)]
#[cfg(debug_assertions)]
#[path = "auth_flow_tests.rs"]
mod flow_tests;

#[cfg(test)]
#[cfg(debug_assertions)]
#[path = "loopback_flow_tests.rs"]
mod loopback_flow_tests;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_forced_login_asks_for_a_fresh_sign_in() {
        assert_eq!(
            sign_in_for(LoginFreshness::Fresh),
            desktop_oidc::SignIn::Fresh
        );
        assert_eq!(
            sign_in_for(LoginFreshness::Standard),
            desktop_oidc::SignIn::Standard { prompt: None }
        );
    }

    #[tokio::test]
    async fn the_local_issuer_never_opens_a_browser_or_starts_a_device_sign_in() {
        let config = AuthConfig {
            admin_console_url: "https://console.example.com".to_string(),
            idp_type: crate::config::IdpType::Local,
            client_id: "ellmgate-tui".to_string(),
            discovery_url: Some(
                "https://console.example.com/.well-known/openid-configuration".to_string(),
            ),
            tenant_id: None,
            scopes: vec!["openid".to_string()],
            redirect_uri: crate::config::DEFAULT_REDIRECT_URI.to_string(),
            token_exchange: None,
        };
        let prompted = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let seen = prompted.clone();
        let on_prompt: SignInPromptCallback = std::sync::Arc::new(move |_| {
            seen.store(true, std::sync::atomic::Ordering::SeqCst);
        });
        let result = OidcSignIn
            .login(&config, LoginFreshness::Standard, on_prompt)
            .await;
        assert_eq!(result, Err(String::from(LOCAL_SIGN_IN_IS_IN_APP)));
        assert!(!prompted.load(std::sync::atomic::Ordering::SeqCst));
    }

    #[test]
    fn pkce_verifier_is_unique() -> Result<(), String> {
        assert_ne!(pkce_verifier()?, pkce_verifier()?);
        Ok(())
    }

    #[test]
    fn every_login_sends_its_own_nonce() -> Result<(), String> {
        let config = AuthConfig {
            admin_console_url: "https://console.example.com".to_string(),
            idp_type: crate::config::IdpType::Oidc,
            client_id: "tui".to_string(),
            discovery_url: None,
            tenant_id: None,
            scopes: vec!["openid".to_string()],
            redirect_uri: "http://localhost:19284/auth/callback".to_string(),
            token_exchange: None,
        };
        let first = LoginSecrets::generate()?;
        let second = LoginSecrets::generate()?;
        let params = first.params(&config, &config.redirect_uri, LoginFreshness::Fresh);
        assert_eq!(params.nonce, first.nonce);
        assert!(!params.nonce.is_empty());
        assert_ne!(first.nonce, first.state);
        assert_ne!(first.nonce, second.nonce);
        assert_eq!(params.sign_in, desktop_oidc::SignIn::Fresh);
        Ok(())
    }

    #[test]
    fn state_is_url_safe() -> Result<(), String> {
        let state = random_state()?;
        assert!(
            state
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        );
        Ok(())
    }

    #[test]
    fn tokens_convert_seconds_to_ms() {
        let tokens = to_user_tokens(desktop_oidc::OidcTokens {
            access_token: "a".to_string(),
            refresh_token: Some("r".to_string()),
            id_token: Some("i".to_string()),
            expires_at: 1_700_000_000,
        });
        assert_eq!(tokens.expires_at_ms, 1_700_000_000_000);
        assert_eq!(desktop_oidc::bearer_for(&tokens), "a");
    }
}
