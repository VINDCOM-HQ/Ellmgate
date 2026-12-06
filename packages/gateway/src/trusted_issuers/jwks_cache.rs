use std::sync::Arc;
use std::time::{Duration, Instant};

use jsonwebtoken::jwk::{Jwk, JwkSet};
use tokio::sync::{Mutex, RwLock};
use tracing::warn;

use super::discovery;
use super::error::TrustSyncError;
use super::fetch::{MAX_IDENTITY_DOCUMENT_BYTES, bounded_body};
use crate::error::{GatewayError, TokenRejection};

const REFRESH_RATE_LIMIT: Duration = Duration::from_secs(60);
const FAILURE_BACKOFF: Duration = Duration::from_secs(10);
const MAX_KEY_AGE: Duration = Duration::from_secs(60 * 60);

#[derive(Debug)]
enum JwksLocator {
    Discovery { url: String, issuer: Option<String> },
    Direct(String),
}

#[derive(Debug, Clone)]
struct Loaded {
    set: Arc<JwkSet>,
    fetched_at: Instant,
}

impl Loaded {
    fn fresh(&self) -> bool {
        self.fetched_at.elapsed() < MAX_KEY_AGE
    }
}

#[derive(Debug, Default)]
struct Attempts {
    last_load_failure: Option<Instant>,
    last_refresh: Option<Instant>,
    last_refresh_failed: bool,
    not_before: Option<Instant>,
}

impl Attempts {
    fn asked_to_wait(&self) -> bool {
        self.not_before.is_some_and(|at| Instant::now() < at)
    }

    fn note(&mut self, retry_after: Option<Duration>) {
        self.not_before = retry_after.map(|wait| Instant::now() + wait);
    }
}

enum Refresh {
    Fetched(Arc<JwkSet>),
    RateLimited,
    Failed,
}

#[derive(Debug)]
pub struct JwksCache {
    locator: JwksLocator,
    loaded: RwLock<Option<Loaded>>,
    attempts: Mutex<Attempts>,
}

fn within(at: Option<Instant>, window: Duration) -> bool {
    at.is_some_and(|instant| instant.elapsed() < window)
}

impl JwksCache {
    fn new(locator: JwksLocator) -> Self {
        Self {
            locator,
            loaded: RwLock::new(None),
            attempts: Mutex::new(Attempts::default()),
        }
    }

    #[must_use]
    pub fn direct(jwks_uri: String) -> Arc<Self> {
        Arc::new(Self::new(JwksLocator::Direct(jwks_uri)))
    }

    #[must_use]
    pub(crate) fn discovered(discovery_url: String, issuer: Option<String>) -> Arc<Self> {
        Arc::new(Self::new(JwksLocator::Discovery {
            url: discovery_url,
            issuer,
        }))
    }

    #[must_use]
    pub fn same_source(&self, jwks_uri: &str) -> bool {
        matches!(&self.locator, JwksLocator::Direct(uri) if uri == jwks_uri)
    }

    pub(crate) async fn find(
        &self,
        http: &reqwest::Client,
        kid: &str,
    ) -> Result<Option<Jwk>, GatewayError> {
        let set = self.current(http).await?;
        if let Some(jwk) = set.find(kid) {
            return Ok(Some(jwk.clone()));
        }
        match self.refresh(http).await {
            Refresh::Fetched(set) => set
                .find(kid)
                .cloned()
                .map(Some)
                .ok_or(GatewayError::TokenRejected(TokenRejection::Untrusted)),
            Refresh::RateLimited => Ok(None),
            Refresh::Failed => Err(GatewayError::IdentityResolutionUnavailable),
        }
    }

    async fn current(&self, http: &reqwest::Client) -> Result<Arc<JwkSet>, GatewayError> {
        if let Some(loaded) = self.loaded.read().await.clone().filter(Loaded::fresh) {
            return Ok(loaded.set);
        }
        let mut attempts = self.attempts.lock().await;
        let snapshot = self.loaded.read().await.clone();
        if let Some(loaded) = snapshot.clone().filter(Loaded::fresh) {
            return Ok(loaded.set);
        }
        let stale = snapshot.map(|loaded| loaded.set);
        if within(attempts.last_load_failure, FAILURE_BACKOFF) || attempts.asked_to_wait() {
            return stale.ok_or(GatewayError::IdentityResolutionUnavailable);
        }
        match self.fetch(http).await {
            Ok(set) => {
                attempts.last_load_failure = None;
                attempts.note(None);
                Ok(self.store(set).await)
            }
            Err(retry_after) => {
                attempts.last_load_failure = Some(Instant::now());
                attempts.note(retry_after);
                stale.ok_or(GatewayError::IdentityResolutionUnavailable)
            }
        }
    }

    async fn refresh(&self, http: &reqwest::Client) -> Refresh {
        let mut attempts = self.attempts.lock().await;
        if attempts.asked_to_wait() {
            return Refresh::Failed;
        }
        if within(attempts.last_refresh, REFRESH_RATE_LIMIT) {
            return if attempts.last_refresh_failed {
                Refresh::Failed
            } else {
                Refresh::RateLimited
            };
        }
        attempts.last_refresh = Some(Instant::now());
        match self.fetch(http).await {
            Ok(set) => {
                attempts.last_refresh_failed = false;
                attempts.note(None);
                Refresh::Fetched(self.store(set).await)
            }
            Err(retry_after) => {
                attempts.last_refresh_failed = true;
                attempts.note(retry_after);
                Refresh::Failed
            }
        }
    }

    async fn store(&self, set: JwkSet) -> Arc<JwkSet> {
        let set = Arc::new(set);
        *self.loaded.write().await = Some(Loaded {
            set: set.clone(),
            fetched_at: Instant::now(),
        });
        set
    }

    async fn fetch(&self, http: &reqwest::Client) -> Result<JwkSet, Option<Duration>> {
        let jwks_uri = match &self.locator {
            JwksLocator::Direct(uri) => uri.clone(),
            JwksLocator::Discovery { url, issuer } => {
                discovered_jwks_uri(http, url, issuer.as_deref()).await?
            }
        };
        let body = bounded_body(http, &jwks_uri, MAX_IDENTITY_DOCUMENT_BYTES)
            .await
            .map_err(|unavailable| unavailable.retry_after)?;
        serde_json::from_slice(&body).map_err(|_| {
            warn!("identity provider keys are malformed");
            None
        })
    }
}

#[cfg(test)]
impl JwksCache {
    pub(crate) async fn waiting_for(&self) -> Option<Duration> {
        self.attempts
            .lock()
            .await
            .not_before
            .map(|at| at.saturating_duration_since(Instant::now()))
    }
}

async fn discovered_jwks_uri(
    http: &reqwest::Client,
    discovery_url: &str,
    configured_issuer: Option<&str>,
) -> Result<String, Option<Duration>> {
    let resolved = match discovery::resolve(http, discovery_url).await {
        Ok(resolved) => resolved,
        Err(TrustSyncError::RetryAfter(wait)) => {
            warn!(
                retry_after_seconds = wait.as_secs(),
                "oidc discovery asked the gateway to wait"
            );
            return Err(Some(wait));
        }
        Err(error) => {
            warn!(%error, "oidc discovery document was refused");
            return Err(None);
        }
    };
    if configured_issuer.is_some_and(|issuer| issuer != resolved.issuer) {
        warn!("oidc discovery document names a different issuer than the one configured");
        return Err(None);
    }
    Ok(resolved.jwks_uri)
}
