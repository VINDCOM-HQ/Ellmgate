use std::time::Duration;

use crate::config::AuthConfig;
use crate::enterprise::{DeviceCodePrompt, LoginFreshness, SignInPrompt, SignInPromptCallback};
use crate::tokens::UserTokens;
use async_trait::async_trait;
use desktop_oidc::device::{
    DeviceAuthorization, DevicePoll, MAX_INTERVAL_SECS, poll_device_token,
    request_device_authorization,
};
use desktop_oidc::{OidcTokens, expectations_for, verify_id_token_claims};

use crate::oidc_sign_in::flow::DeviceReason;
use crate::oidc_sign_in::{discovery_url, sign_in_checks, to_user_tokens};

pub const DEVICE_UNSUPPORTED: &str = "Your identity provider does not offer device sign-in. Ask IT to enable the device authorization grant for the Ellmgate agent app, or sign in on a machine with a browser.";
pub const CODE_EXPIRED: &str =
    "The sign-in code expired before it was approved. Start again for a new code.";
pub const SIGN_IN_DENIED: &str = "Sign-in was declined at your identity provider.";

const SLOW_DOWN_STEP_SECS: u64 = 5;

#[async_trait]
pub trait Pacer: Send + Sync {
    fn now_ms(&self) -> u64;
    async fn pause(&self, duration: Duration);
}

pub struct SystemPacer;

#[async_trait]
impl Pacer for SystemPacer {
    fn now_ms(&self) -> u64 {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64
    }

    async fn pause(&self, duration: Duration) {
        tokio::time::sleep(duration).await;
    }
}

fn host_of(address: &str) -> String {
    reqwest::Url::parse(address)
        .ok()
        .and_then(|url| url.host_str().map(str::to_string))
        .unwrap_or_default()
}

fn prompt_for(
    authorization: &DeviceAuthorization,
    reason: DeviceReason,
    now_ms: u64,
) -> DeviceCodePrompt {
    DeviceCodePrompt {
        verification_uri: authorization.verification_uri.clone(),
        verification_uri_complete: authorization.verification_uri_complete.clone(),
        user_code: authorization.user_code.clone(),
        idp_host: host_of(&authorization.verification_uri),
        expires_at_ms: now_ms.saturating_add(authorization.expires_in.saturating_mul(1000)),
        reason: reason.explanation().to_string(),
    }
}

async fn await_grant(
    token_endpoint: &str,
    client_id: &str,
    authorization: &DeviceAuthorization,
    expires_at_ms: u64,
    pacer: &dyn Pacer,
) -> Result<OidcTokens, String> {
    let mut interval = authorization.interval;
    loop {
        pacer.pause(Duration::from_secs(interval)).await;
        if pacer.now_ms() >= expires_at_ms {
            return Err(String::from(CODE_EXPIRED));
        }
        match poll_device_token(token_endpoint, client_id, &authorization.device_code).await? {
            DevicePoll::Granted(tokens) => return Ok(tokens),
            DevicePoll::Pending => {}
            DevicePoll::SlowDown => {
                interval = interval
                    .saturating_add(SLOW_DOWN_STEP_SECS)
                    .min(MAX_INTERVAL_SECS);
            }
            DevicePoll::Expired => return Err(String::from(CODE_EXPIRED)),
            DevicePoll::Denied => return Err(String::from(SIGN_IN_DENIED)),
        }
    }
}

pub async fn device_login(
    config: &AuthConfig,
    freshness: LoginFreshness,
    reason: DeviceReason,
    on_prompt: &SignInPromptCallback,
    pacer: &dyn Pacer,
) -> Result<UserTokens, String> {
    let discovery = desktop_oidc::discovery::discover(discovery_url(config)?).await?;
    let endpoint = discovery
        .device_authorization_endpoint
        .as_deref()
        .ok_or_else(|| String::from(DEVICE_UNSUPPORTED))?;
    let started_ms = pacer.now_ms();
    let authorization =
        request_device_authorization(endpoint, &config.client_id, &config.scopes).await?;
    let prompt = prompt_for(&authorization, reason, started_ms);
    let expires_at_ms = prompt.expires_at_ms;
    on_prompt(SignInPrompt::DeviceCode(prompt));
    let tokens = await_grant(
        &discovery.token_endpoint,
        &config.client_id,
        &authorization,
        expires_at_ms,
        pacer,
    )
    .await?;
    let expected = expectations_for(
        discovery.issuer.as_deref(),
        &config.client_id,
        sign_in_checks(config, freshness, started_ms),
        pacer.now_ms() / 1000,
    )?;
    verify_id_token_claims(tokens.id_token.as_deref(), &expected)?;
    let tokens = super::with_api_token(config, tokens)
        .await
        .map_err(|error| error.to_string())?;
    Ok(to_user_tokens(tokens))
}

#[cfg(test)]
#[cfg(debug_assertions)]
#[path = "device_tests.rs"]
pub(crate) mod tests;

#[cfg(all(test, not(debug_assertions)))]
#[path = "device_release_tests.rs"]
mod release_tests;
