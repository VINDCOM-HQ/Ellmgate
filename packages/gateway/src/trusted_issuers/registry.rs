use std::sync::Arc;
use std::time::{Duration, Instant};

use jsonwebtoken::jwk::{Jwk, JwkSet};

use super::jwks_cache::JwksCache;
use crate::config::OidcConfig;
use crate::device_policy::DevicePolicy;
use crate::error::{GatewayError, TokenRejection};
use crate::session_policy::SessionPolicy;
use gateway_core::auth::{EllmgateClaims, IdentityClaimConfig};

#[derive(Debug)]
pub enum KeySource {
    Inline(JwkSet),
    Remote(Arc<JwksCache>),
}

#[derive(Clone, Copy, Debug, Default)]
pub enum AccessTokenProfile {
    #[default]
    Jwt,
    Entra,
    Keycloak,
    Okta,
    Auth0,
}

impl AccessTokenProfile {
    pub fn for_provider(provider: &str) -> Self {
        match provider {
            "entra" => Self::Entra,
            "keycloak" => Self::Keycloak,
            "okta" => Self::Okta,
            "auth0" => Self::Auth0,
            _ => Self::Jwt,
        }
    }

    fn accepts_legacy(self, claims: &EllmgateClaims) -> bool {
        match self {
            Self::Jwt => false,
            Self::Entra => claims.claim_value("scp").is_some(),
            Self::Keycloak => claims.claim_value("typ") == Some("Bearer"),
            Self::Okta => claims
                .extra("scp")
                .and_then(serde_json::Value::as_array)
                .is_some_and(|scopes| {
                    !scopes.is_empty()
                        && scopes.iter().all(|scope| {
                            scope.as_str().is_some_and(|value| !value.trim().is_empty())
                        })
                }),
            Self::Auth0 => claims.claim_value("scope").is_some(),
        }
    }
}

#[derive(Debug)]
pub struct TrustedIssuer {
    issuer: Option<Arc<str>>,
    audiences: Vec<String>,
    identity: Arc<IdentityClaimConfig>,
    allowed_client_ids: Option<Vec<String>>,
    required_claims: Vec<(String, String)>,
    discovery_url: Option<String>,
    keys: KeySource,
    require_auth_time: bool,
    console: bool,
    access_token_profile: AccessTokenProfile,
}

impl TrustedIssuer {
    #[must_use]
    pub fn inline(
        issuer: &str,
        audiences: Vec<String>,
        identity: IdentityClaimConfig,
        keys: JwkSet,
    ) -> Self {
        Self::build(Some(issuer), audiences, identity, KeySource::Inline(keys))
    }

    #[must_use]
    pub fn remote(
        issuer: &str,
        audiences: Vec<String>,
        identity: IdentityClaimConfig,
        jwks_uri: String,
    ) -> Self {
        Self::build(
            Some(issuer),
            audiences,
            identity,
            KeySource::Remote(JwksCache::direct(jwks_uri)),
        )
    }

    #[must_use]
    pub fn remote_with_cache(
        issuer: &str,
        audiences: Vec<String>,
        identity: IdentityClaimConfig,
        cache: Arc<JwksCache>,
    ) -> Self {
        Self::build(Some(issuer), audiences, identity, KeySource::Remote(cache))
    }

    #[must_use]
    pub fn from_oidc_config(oidc: &OidcConfig) -> Self {
        let keys = match &oidc.discovery_url {
            Some(url) => KeySource::Remote(JwksCache::discovered(url.clone(), oidc.issuer.clone())),
            None => KeySource::Inline(JwkSet { keys: Vec::new() }),
        };
        Self::build(
            oidc.issuer.as_deref(),
            oidc.audiences(),
            oidc.identity.clone(),
            keys,
        )
        .with_access_token_profile(oidc.access_token_profile)
    }

    fn build(
        issuer: Option<&str>,
        audiences: Vec<String>,
        identity: IdentityClaimConfig,
        keys: KeySource,
    ) -> Self {
        Self {
            issuer: issuer.map(Arc::from),
            audiences,
            identity: Arc::new(identity),
            allowed_client_ids: None,
            required_claims: Vec::new(),
            discovery_url: None,
            keys,
            require_auth_time: false,
            console: false,
            access_token_profile: AccessTokenProfile::default(),
        }
    }

    #[must_use]
    pub fn as_console_issuer(self) -> Self {
        Self {
            console: matches!(self.keys, KeySource::Inline(_)),
            ..self
        }
    }

    #[must_use]
    pub fn is_console_issuer(&self) -> bool {
        self.console
    }

    #[must_use]
    pub fn with_access_token_profile(self, profile: AccessTokenProfile) -> Self {
        Self {
            access_token_profile: profile,
            ..self
        }
    }

    pub fn admits_external_access_token(
        &self,
        token_type: Option<&str>,
        claims: &EllmgateClaims,
    ) -> bool {
        if crate::auth::is_access_token_type(token_type) {
            claims.iat.is_some()
                && claims.claim_value("client_id").is_some()
                && claims.claim_value("jti").is_some()
        } else {
            token_type.is_none_or(|value| value.eq_ignore_ascii_case("JWT"))
                && self.access_token_profile.accepts_legacy(claims)
        }
    }

    #[must_use]
    pub fn requiring_auth_time(self, require_auth_time: bool) -> Self {
        Self {
            require_auth_time,
            ..self
        }
    }

    #[must_use]
    pub fn requires_auth_time(&self) -> bool {
        self.require_auth_time
    }

    #[must_use]
    pub fn with_allowed_client_ids(self, allowed_client_ids: Vec<String>) -> Self {
        Self {
            allowed_client_ids: Some(allowed_client_ids),
            ..self
        }
    }

    #[must_use]
    pub fn with_required_claims(self, required_claims: Vec<(String, String)>) -> Self {
        Self {
            required_claims,
            ..self
        }
    }

    #[must_use]
    pub fn with_discovery_url(self, discovery_url: String) -> Self {
        Self {
            discovery_url: Some(discovery_url),
            ..self
        }
    }

    #[must_use]
    pub fn discovery_url(&self) -> Option<&str> {
        self.discovery_url.as_deref()
    }

    #[must_use]
    pub fn satisfies_required_claims(&self, claims: &EllmgateClaims) -> bool {
        self.required_claims
            .iter()
            .all(|(name, expected)| claims.claim_value(name) == Some(expected.as_str()))
    }

    #[must_use]
    pub fn issuer(&self) -> Option<&str> {
        self.issuer.as_deref()
    }

    #[must_use]
    pub fn audiences(&self) -> &[String] {
        &self.audiences
    }

    #[must_use]
    pub fn identity(&self) -> &Arc<IdentityClaimConfig> {
        &self.identity
    }

    #[must_use]
    pub fn remote_cache(&self) -> Option<&Arc<JwksCache>> {
        match &self.keys {
            KeySource::Remote(cache) => Some(cache),
            KeySource::Inline(_) => None,
        }
    }

    #[must_use]
    pub fn admits_client(&self, client_id: Option<&str>) -> bool {
        match &self.allowed_client_ids {
            None => true,
            Some(allowed) => client_id.is_some_and(|id| allowed.iter().any(|entry| entry == id)),
        }
    }

    pub async fn find_key(
        &self,
        http: &reqwest::Client,
        kid: &str,
    ) -> Result<Option<Jwk>, GatewayError> {
        match &self.keys {
            KeySource::Inline(set) => set
                .find(kid)
                .cloned()
                .map(Some)
                .ok_or(GatewayError::TokenRejected(TokenRejection::Untrusted)),
            KeySource::Remote(cache) => cache.find(http, kid).await,
        }
    }
}

#[derive(Debug)]
pub struct TrustedIssuerSet {
    revision: String,
    entries: Vec<Arc<TrustedIssuer>>,
    complete: bool,
    confirmed_at: std::sync::RwLock<Instant>,
    session_policy: SessionPolicy,
    device_policy: DevicePolicy,
    console_assertion_keys: JwkSet,
}

impl TrustedIssuerSet {
    #[must_use]
    pub fn new(revision: impl Into<String>, entries: Vec<TrustedIssuer>) -> Self {
        Self {
            revision: revision.into(),
            entries: entries.into_iter().map(Arc::new).collect(),
            complete: true,
            confirmed_at: std::sync::RwLock::new(Instant::now()),
            session_policy: SessionPolicy::default(),
            device_policy: DevicePolicy::off(),
            console_assertion_keys: JwkSet { keys: Vec::new() },
        }
    }

    #[must_use]
    pub fn with_console_assertion_keys(self, console_assertion_keys: JwkSet) -> Self {
        Self {
            console_assertion_keys,
            ..self
        }
    }

    #[must_use]
    pub fn console_assertion_key(&self, kid: &str) -> Option<&Jwk> {
        self.console_assertion_keys.find(kid)
    }

    #[must_use]
    pub fn is_console_assertion_kid(&self, kid: &str) -> bool {
        kid.starts_with(crate::console_assertion::CONSOLE_ASSERTION_KID_PREFIX)
            || self.console_assertion_key(kid).is_some()
    }

    #[must_use]
    pub fn with_device_policy(self, device_policy: DevicePolicy) -> Self {
        Self {
            device_policy,
            ..self
        }
    }

    #[must_use]
    pub fn device_policy(&self) -> &DevicePolicy {
        &self.device_policy
    }

    #[must_use]
    pub fn with_session_policy(self, session_policy: SessionPolicy) -> Self {
        Self {
            session_policy,
            ..self
        }
    }

    #[must_use]
    pub fn session_policy(&self) -> SessionPolicy {
        self.session_policy
    }

    #[must_use]
    pub fn incomplete(self) -> Self {
        Self {
            complete: false,
            ..self
        }
    }

    #[must_use]
    pub fn is_complete(&self) -> bool {
        self.complete
    }

    pub fn mark_confirmed(&self) {
        match self.confirmed_at.write() {
            Ok(mut at) => *at = Instant::now(),
            Err(poisoned) => *poisoned.into_inner() = Instant::now(),
        }
    }

    #[must_use]
    pub fn since_confirmed(&self) -> Duration {
        match self.confirmed_at.read() {
            Ok(at) => at.elapsed(),
            Err(poisoned) => poisoned.into_inner().elapsed(),
        }
    }

    #[must_use]
    pub fn revision(&self) -> &str {
        &self.revision
    }

    #[must_use]
    pub fn entries(&self) -> &[Arc<TrustedIssuer>] {
        &self.entries
    }

    #[must_use]
    pub fn select(&self, presented_issuer: Option<&str>) -> Option<Arc<TrustedIssuer>> {
        let exact = presented_issuer.and_then(|presented| {
            self.entries
                .iter()
                .find(|entry| entry.issuer() == Some(presented))
        });
        exact
            .or_else(|| self.entries.iter().find(|entry| entry.issuer().is_none()))
            .cloned()
    }
}
