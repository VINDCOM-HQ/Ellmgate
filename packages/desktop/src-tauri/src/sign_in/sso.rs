use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use desktop_oidc::refresh::RefreshRequest;
use desktop_oidc::revoke::{Revocation, RevokeRequest};
use desktop_oidc::token_exchange::{ExchangeRequest, exchange_for_api_token};
use desktop_oidc::{AuthorizationParams, OidcTokens, SignIn, SignInChecks, TokenError};
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;

use super::method::{REDIRECT_URI, SsoSettings};
use super::{IdentityProvider, SignInFailure, SignInPrompt};

struct LoginSecrets {
    verifier: String,
    state: String,
    nonce: String,
}

fn random_token() -> Result<String, SignInFailure> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|_| SignInFailure::SignInRejected)?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

impl LoginSecrets {
    fn generate() -> Result<Self, SignInFailure> {
        Ok(Self {
            verifier: random_token()?,
            state: random_token()?,
            nonce: random_token()?,
        })
    }
}

pub(crate) fn sign_in_for(
    prompt: SignInPrompt,
    provider: Option<IdentityProvider>,
) -> SignIn<'static> {
    match prompt {
        SignInPrompt::Fresh => SignIn::Fresh,
        SignInPrompt::Standard if provider == Some(IdentityProvider::Entra) => SignIn::Standard {
            prompt: Some("select_account"),
        },
        SignInPrompt::Standard => SignIn::Standard { prompt: None },
    }
}

pub(crate) fn checks_for(
    settings: &SsoSettings,
    prompt: SignInPrompt,
    started_secs: u64,
) -> SignInChecks<'_> {
    SignInChecks {
        tenant: settings
            .tenant_id
            .as_deref()
            .filter(|tenant| !tenant.is_empty()),
        authenticated_after_secs: (prompt == SignInPrompt::Fresh).then_some(started_secs),
    }
}

fn params<'a>(
    settings: &'a SsoSettings,
    secrets: &'a LoginSecrets,
    redirect_uri: &'a str,
    prompt: SignInPrompt,
) -> AuthorizationParams<'a> {
    AuthorizationParams {
        client_id: &settings.client_id,
        redirect_uri,
        scopes: &settings.scopes,
        verifier: &secrets.verifier,
        state: &secrets.state,
        nonce: &secrets.nonce,
        sign_in: sign_in_for(prompt, settings.provider),
    }
}

pub(crate) async fn with_api_token(
    settings: &SsoSettings,
    tokens: OidcTokens,
) -> Result<OidcTokens, TokenError> {
    match settings.token_exchange.as_deref() {
        Some(token_endpoint) => {
            exchange_for_api_token(
                &ExchangeRequest {
                    token_endpoint,
                    client_id: &settings.client_id,
                },
                tokens,
            )
            .await
        }
        None => Ok(tokens),
    }
}

pub(crate) async fn sign_in(
    app: &AppHandle,
    settings: &SsoSettings,
    prompt: SignInPrompt,
) -> Result<OidcTokens, SignInFailure> {
    let started_secs = desktop_oidc::current_epoch_secs();
    let secrets = LoginSecrets::generate()?;
    let bound = crate::oauth_loopback::bind(REDIRECT_URI)
        .await
        .map_err(|_| SignInFailure::PortsBusy)?;
    let redirect_uri = bound.redirect_uri.clone();
    let request = params(settings, &secrets, &redirect_uri, prompt);
    let url = desktop_oidc::build_auth_url(&settings.discovery_url, &request)
        .await
        .map_err(|_| SignInFailure::Unreachable)?;
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|_| SignInFailure::BrowserUnavailable)?;
    let callback = crate::oauth_loopback::wait_for_callback(bound)
        .await
        .map_err(|_| SignInFailure::Cancelled)?;
    if callback.error.is_some() || callback.state.as_deref() != Some(secrets.state.as_str()) {
        return Err(SignInFailure::Cancelled);
    }
    let code = callback.code.ok_or(SignInFailure::Cancelled)?;
    let signed = desktop_oidc::exchange_code(
        &settings.discovery_url,
        &request,
        &code,
        checks_for(settings, prompt, started_secs),
    )
    .await
    .map_err(|_| SignInFailure::SignInRejected)?;
    with_api_token(settings, signed)
        .await
        .map_err(|_| SignInFailure::SignInRejected)
}

pub(crate) async fn refresh(
    settings: &SsoSettings,
    tokens: &OidcTokens,
) -> Result<OidcTokens, Option<TokenError>> {
    let refresh_token = tokens.refresh_token.as_deref().ok_or(None)?;
    let renewed = desktop_oidc::refresh::refresh_tokens(&RefreshRequest {
        discovery_url: &settings.discovery_url,
        client_id: &settings.client_id,
        scopes: &settings.scopes,
        refresh_token,
        previous_id_token: tokens.id_token.as_deref(),
    })
    .await
    .map_err(Some)?;
    with_api_token(settings, renewed).await.map_err(Some)
}

pub(crate) async fn revoke(settings: &SsoSettings, tokens: &OidcTokens) -> Revocation {
    let Some(refresh_token) = tokens.refresh_token.as_deref() else {
        return Revocation::NotOffered;
    };
    desktop_oidc::revoke::revoke_refresh_token(&RevokeRequest {
        discovery_url: &settings.discovery_url,
        client_id: &settings.client_id,
        refresh_token,
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn settings(tenant: Option<&str>) -> SsoSettings {
        SsoSettings {
            discovery_url: String::from("https://idp.example/.well-known/openid-configuration"),
            client_id: String::from("desktop"),
            scopes: vec![String::from("openid")],
            tenant_id: tenant.map(String::from),
            provider: Some(IdentityProvider::Okta),
            source: desktop_oidc::refusal::Source::Enterprise,
            token_exchange: None,
        }
    }

    #[test]
    fn a_fresh_sign_in_forces_reauthentication_and_entra_offers_account_choice() {
        assert_eq!(
            sign_in_for(SignInPrompt::Fresh, Some(IdentityProvider::Entra)),
            SignIn::Fresh
        );
        assert_eq!(
            sign_in_for(SignInPrompt::Standard, Some(IdentityProvider::Entra)),
            SignIn::Standard {
                prompt: Some("select_account")
            }
        );
        assert_eq!(
            sign_in_for(SignInPrompt::Standard, Some(IdentityProvider::Okta)),
            SignIn::Standard { prompt: None }
        );
    }

    #[test]
    fn the_exchange_checks_carry_the_tenant_and_the_fresh_sign_in_start() {
        let configured = settings(Some("t-1"));
        assert_eq!(
            checks_for(&configured, SignInPrompt::Fresh, 1_800_000_000),
            SignInChecks {
                tenant: Some("t-1"),
                authenticated_after_secs: Some(1_800_000_000),
            }
        );
        let open = settings(Some(""));
        assert_eq!(
            checks_for(&open, SignInPrompt::Standard, 5),
            SignInChecks::default()
        );
    }

    #[test]
    fn every_sign_in_carries_its_own_nonce_and_state() -> Result<(), SignInFailure> {
        let first = LoginSecrets::generate()?;
        let second = LoginSecrets::generate()?;
        assert_ne!(first.nonce, second.nonce);
        assert_ne!(first.state, first.nonce);
        assert!(first.verifier.len() >= 43);
        let configured = settings(None);
        let request = params(&configured, &first, REDIRECT_URI, SignInPrompt::Fresh);
        assert_eq!(request.nonce, first.nonce);
        assert_eq!(request.sign_in, SignIn::Fresh);
        Ok(())
    }
}
