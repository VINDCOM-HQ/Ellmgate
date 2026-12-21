use desktop_oidc::refusal::Source;
use ellmgate_engine_api::enrollment::{SignInProvider, SignInSettings};
use tauri::AppHandle;

use crate::remote_url::secure_remote_url_for;

use super::{IdentityProvider, SignInFailure};

pub(crate) const REDIRECT_URI: &str = "https://127.0.0.1:19284/auth/callback";
const DISCOVERY_SUFFIX: &str = "/.well-known/openid-configuration";

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct SsoSettings {
    pub(crate) discovery_url: String,
    pub(crate) client_id: String,
    pub(crate) scopes: Vec<String>,
    pub(crate) tenant_id: Option<String>,
    pub(crate) provider: Option<IdentityProvider>,
    pub(crate) source: Source,
    pub(crate) token_exchange: Option<String>,
}

fn identity_provider(provider: SignInProvider) -> Option<IdentityProvider> {
    match provider {
        SignInProvider::Local => None,
        SignInProvider::Entra => Some(IdentityProvider::Entra),
        SignInProvider::Google => Some(IdentityProvider::Google),
        SignInProvider::Okta => Some(IdentityProvider::Okta),
        SignInProvider::Auth0 => Some(IdentityProvider::Auth0),
        SignInProvider::Keycloak => Some(IdentityProvider::Keycloak),
        SignInProvider::Oidc => Some(IdentityProvider::Oidc),
    }
}

pub(crate) fn settings_from(
    settings: SignInSettings,
    allow_loopback_http: bool,
) -> Result<SsoSettings, SignInFailure> {
    let issuer = secure_remote_url_for(&settings.issuer, allow_loopback_http)
        .map_err(|_| SignInFailure::NotConfigured)?;
    let token_exchange = settings
        .token_exchange
        .map(|exchange| {
            secure_remote_url_for(&exchange.token_endpoint, allow_loopback_http)
                .map(|_| exchange.token_endpoint)
                .map_err(|_| SignInFailure::NotConfigured)
        })
        .transpose()?;
    let source = if settings.provider == SignInProvider::Local {
        Source::Community
    } else {
        Source::Enterprise
    };
    Ok(SsoSettings {
        discovery_url: format!(
            "{}{DISCOVERY_SUFFIX}",
            issuer.as_str().trim_end_matches('/')
        ),
        client_id: settings.client_ids.desktop,
        scopes: settings.scopes,
        tenant_id: None,
        provider: identity_provider(settings.provider),
        source,
        token_exchange,
    })
}

pub(crate) fn issuer_of(settings: &SsoSettings) -> String {
    settings
        .discovery_url
        .strip_suffix(DISCOVERY_SUFFIX)
        .unwrap_or(&settings.discovery_url)
        .to_string()
}

pub(crate) async fn resolve(app: &AppHandle) -> Result<SsoSettings, SignInFailure> {
    settings_from(
        crate::sign_in_settings::fetch(app).await?,
        ellmgate_engine_api::launch::development_transport(),
    )
}

#[cfg(test)]
#[path = "method_tests.rs"]
mod tests;
