use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;

use ellmgate_platform_log::LevelHandle;
use futures::future::join_all;
use jsonwebtoken::jwk::JwkSet;
use rand::Rng;
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;
use tracing::{error, info, warn};

use super::anchor::ConsoleAnchor;
use super::discovery::{ResolvedDiscovery, resolve};
use super::error::TrustSyncError;
use super::jwks_cache::JwksCache;
use super::model::{TrustedIssuersDocument, WireIssuer};
use super::registry::{TrustedIssuer, TrustedIssuerSet};
use super::source::TrustedIssuerSource;
use crate::auth::{IdentityClaimConfig, JwtVerifier};

const MAX_STARTUP_BACKOFF: Duration = Duration::from_secs(30);
const FIRST_STARTUP_BACKOFF: Duration = Duration::from_secs(1);
pub(crate) const STALE_TRUST_THRESHOLD: Duration = Duration::from_secs(60 * 60);

#[must_use]
pub(crate) fn requested_wait(wait: Duration) -> Duration {
    wait.min(crate::retry_after::MAX_RETRY_AFTER)
}

#[must_use]
pub(crate) fn trust_is_stale(since_confirmed: Duration) -> bool {
    since_confirmed > STALE_TRUST_THRESHOLD
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SyncOutcome {
    Unchanged,
    Installed,
    Degraded,
}

pub struct TrustSync {
    verifier: JwtVerifier,
    source: Arc<dyn TrustedIssuerSource>,
    http: reqwest::Client,
    refreshes: Option<ConsoleAnchor>,
    log_level: LevelHandle,
}

struct EnterpriseSettings<'a> {
    provider: &'a str,
    discovery_url: &'a str,
    audiences: &'a [String],
    tenant_directory_id: Option<&'a str>,
    tenant_claim: &'a str,
    user_id_claim: Option<&'a str>,
    required_claims: Vec<(String, String)>,
    require_auth_time: bool,
}

fn identity_config(
    user_id_claim: Option<&str>,
    tenant_claim: &str,
    tenant_directory_id: Option<&str>,
    issuer: &str,
) -> Result<IdentityClaimConfig, TrustSyncError> {
    IdentityClaimConfig::new(
        user_id_claim,
        Some(tenant_claim),
        tenant_directory_id,
        Some(issuer),
    )
    .map_err(|_| TrustSyncError::Invalid("identity claim settings".to_string()))
}

fn previous_entry(
    current: Option<&TrustedIssuerSet>,
    discovery_url: &str,
) -> Option<Arc<TrustedIssuer>> {
    current?
        .entries()
        .iter()
        .find(|entry| entry.discovery_url() == Some(discovery_url))
        .cloned()
}

fn reusable_cache(current: Option<&TrustedIssuerSet>, jwks_uri: &str) -> Option<Arc<JwksCache>> {
    current?
        .entries()
        .iter()
        .filter_map(|entry| entry.remote_cache())
        .find(|cache| cache.same_source(jwks_uri))
        .cloned()
}

fn jittered(interval: Duration) -> Duration {
    interval.mul_f64(rand::thread_rng().gen_range(0.8..1.2))
}

fn local_entry(wire: &WireIssuer) -> Result<Option<TrustedIssuer>, TrustSyncError> {
    let WireIssuer::Local {
        issuer,
        audiences,
        jwks,
        tenant_directory_id,
        tenant_claim,
        user_id_claim,
        allowed_client_ids,
        require_auth_time,
    } = wire
    else {
        return Ok(None);
    };
    let identity = identity_config(
        user_id_claim.as_deref(),
        tenant_claim,
        tenant_directory_id.as_deref(),
        issuer,
    )?;
    let keys: JwkSet = serde_json::from_value(serde_json::json!({ "keys": jwks.keys }))
        .map_err(|_| TrustSyncError::Invalid("console signing keys".to_string()))?;
    let entry = TrustedIssuer::inline(issuer, audiences.clone(), identity, keys)
        .requiring_auth_time(*require_auth_time)
        .as_console_issuer();
    Ok(Some(match allowed_client_ids {
        Some(ids) => entry.with_allowed_client_ids(ids.clone()),
        None => entry,
    }))
}

fn enterprise_settings(wire: &WireIssuer) -> Option<EnterpriseSettings<'_>> {
    let WireIssuer::Enterprise {
        provider,
        discovery_url,
        audiences,
        tenant_directory_id,
        tenant_claim,
        user_id_claim,
        required_claims,
        ..
    } = wire
    else {
        return None;
    };
    Some(EnterpriseSettings {
        provider,
        discovery_url,
        audiences,
        tenant_directory_id: tenant_directory_id.as_deref(),
        tenant_claim,
        user_id_claim: user_id_claim.as_deref(),
        required_claims: required_claims
            .iter()
            .map(|(name, value)| (name.clone(), value.clone()))
            .collect(),
        require_auth_time: wire.require_auth_time(),
    })
}

fn enterprise_entry(
    settings: &EnterpriseSettings<'_>,
    issuer: &str,
    cache: Arc<JwksCache>,
) -> Result<TrustedIssuer, TrustSyncError> {
    let identity = identity_config(
        settings.user_id_claim,
        settings.tenant_claim,
        settings.tenant_directory_id,
        issuer,
    )?;
    Ok(
        TrustedIssuer::remote_with_cache(issuer, settings.audiences.to_vec(), identity, cache)
            .with_access_token_profile(super::registry::AccessTokenProfile::for_provider(
                settings.provider,
            ))
            .with_required_claims(settings.required_claims.clone())
            .with_discovery_url(settings.discovery_url.to_string())
            .requiring_auth_time(settings.require_auth_time),
    )
}

fn without_duplicate_issuers(entries: Vec<TrustedIssuer>) -> (Vec<TrustedIssuer>, bool) {
    let mut seen = HashSet::new();
    let total = entries.len();
    let unique: Vec<TrustedIssuer> = entries
        .into_iter()
        .filter(|entry| seen.insert(entry.issuer().map(str::to_string)))
        .collect();
    let dropped = unique.len() != total;
    if dropped {
        warn!("an identity provider resolved to an issuer that is already trusted; it was skipped");
    }
    (unique, dropped)
}

impl TrustSync {
    pub fn new(
        verifier: JwtVerifier,
        source: Arc<dyn TrustedIssuerSource>,
    ) -> Result<Self, reqwest::Error> {
        Ok(Self {
            verifier,
            source,
            http: crate::auth::identity_http_client()?,
            refreshes: None,
            log_level: ellmgate_platform_log::active_level(),
        })
    }

    #[must_use]
    pub fn applying_log_level_to(self, log_level: LevelHandle) -> Self {
        Self { log_level, ..self }
    }

    #[must_use]
    pub fn refreshing_on_request_from(self, anchor: ConsoleAnchor) -> Self {
        anchor.attach_refresher();
        Self {
            refreshes: Some(anchor),
            ..self
        }
    }

    async fn refresh_requested(&self) {
        match &self.refreshes {
            Some(anchor) => anchor.refresh_requested().await,
            None => std::future::pending().await,
        }
    }

    fn finished_attempt(&self) {
        if let Some(anchor) = &self.refreshes {
            anchor.sync_finished();
        }
    }

    pub async fn sync_once(&self) -> Result<SyncOutcome, TrustSyncError> {
        let document = self.source.fetch().await?;
        crate::log_level::apply_trusted(&self.log_level, document.logging.as_ref());
        let current = self.verifier.trust();
        if current.as_ref().is_some_and(|set| {
            set.revision() == document.revision
                && set.session_policy() == document.session_policy()
                && *set.device_policy() == document.device_policy()
                && set.is_complete()
        }) {
            if let Some(set) = current.as_ref() {
                set.mark_confirmed();
            }
            return Ok(SyncOutcome::Unchanged);
        }
        let (entries, complete) = self.build_entries(&document, current.as_deref()).await?;
        let (entries, duplicated) = without_duplicate_issuers(entries);
        let complete = complete && !duplicated;
        let issuers: Vec<&str> = entries.iter().filter_map(TrustedIssuer::issuer).collect();
        info!(revision = %document.revision, ?issuers, complete, "trusted issuers installed");
        let set = TrustedIssuerSet::new(document.revision.clone(), entries)
            .with_session_policy(document.session_policy())
            .with_device_policy(document.device_policy())
            .with_console_assertion_keys(document.console_assertion_key_set()?);
        self.verifier
            .install(if complete { set } else { set.incomplete() });
        Ok(if complete {
            SyncOutcome::Installed
        } else {
            SyncOutcome::Degraded
        })
    }

    async fn build_entries(
        &self,
        document: &TrustedIssuersDocument,
        current: Option<&TrustedIssuerSet>,
    ) -> Result<(Vec<TrustedIssuer>, bool), TrustSyncError> {
        let mut entries = Vec::with_capacity(document.issuers.len());
        for wire in &document.issuers {
            if let Some(entry) = local_entry(wire)? {
                entries.push(entry);
            }
        }
        let settings: Vec<EnterpriseSettings<'_>> = document
            .issuers
            .iter()
            .filter_map(enterprise_settings)
            .collect();
        let resolved = join_all(
            settings
                .iter()
                .map(|settings| resolve(&self.http, settings.discovery_url)),
        )
        .await;
        let mut complete = true;
        for (settings, resolution) in settings.iter().zip(resolved) {
            match self.enterprise_from(settings, resolution, current) {
                Some(entry) => entries.push(entry),
                None => complete = false,
            }
        }
        Ok((entries, complete))
    }

    fn enterprise_from(
        &self,
        settings: &EnterpriseSettings<'_>,
        resolution: Result<ResolvedDiscovery, TrustSyncError>,
        current: Option<&TrustedIssuerSet>,
    ) -> Option<TrustedIssuer> {
        let (issuer, cache) = match resolution {
            Ok(resolved) => {
                let cache = reusable_cache(current, &resolved.jwks_uri)
                    .unwrap_or_else(|| JwksCache::direct(resolved.jwks_uri.clone()));
                (resolved.issuer, cache)
            }
            Err(error) => {
                let previous = previous_entry(current, settings.discovery_url);
                let Some((issuer, cache)) = previous.as_ref().and_then(|entry| {
                    Some((entry.issuer()?.to_string(), entry.remote_cache()?.clone()))
                }) else {
                    warn!(%error, "identity provider skipped until its discovery document can be fetched");
                    return None;
                };
                warn!(%error, "identity provider discovery failed; keeping its previous resolution");
                (issuer, cache)
            }
        };
        enterprise_entry(settings, &issuer, cache)
            .map_err(|error| warn!(%error, "identity provider skipped"))
            .ok()
    }

    pub async fn run(self, interval: Duration, cancel: CancellationToken) {
        let ceiling = interval.min(MAX_STARTUP_BACKOFF);
        let mut backoff = interval.min(FIRST_STARTUP_BACKOFF);
        loop {
            let result = tokio::select! {
                _ = cancel.cancelled() => break,
                result = self.sync_once() => result,
            };
            self.finished_attempt();
            let console_deferred = matches!(result, Err(TrustSyncError::RetryAfter(_)));
            let delay = match result {
                Ok(SyncOutcome::Degraded) => jittered(ceiling),
                Ok(_) => jittered(interval),
                Err(TrustSyncError::RetryAfter(wait)) => {
                    warn!(
                        retry_after_seconds = wait.as_secs(),
                        "trusted issuer sync deferred by the admin console"
                    );
                    requested_wait(wait)
                }
                Err(error) if self.verifier.trust().is_none() => {
                    warn!(%error, "trusted issuers not loaded yet; retrying");
                    let delay = jittered(backoff);
                    backoff = (backoff * 2).min(ceiling);
                    delay
                }
                Err(error) => {
                    let since_confirmed = self
                        .verifier
                        .trust()
                        .map_or(Duration::ZERO, |set| set.since_confirmed());
                    if trust_is_stale(since_confirmed) {
                        error!(
                            %error,
                            unconfirmed_secs = since_confirmed.as_secs(),
                            "token trust has not been confirmed by the admin console for over an hour; SSO changes are not reaching this gateway"
                        );
                    } else {
                        warn!(%error, "trusted issuer sync failed; keeping the last known good set");
                    }
                    jittered(interval)
                }
            };
            tokio::select! {
                _ = cancel.cancelled() => break,
                _ = tokio::time::sleep(delay) => {}
                _ = self.refresh_requested(), if !console_deferred => {
                    info!("refreshing trusted issuers early for a device certificate or a token the current trust snapshot refused");
                }
            }
        }
        info!("trusted issuer sync stopped");
    }

    #[must_use]
    pub fn spawn(self, interval: Duration, cancel: CancellationToken) -> JoinHandle<()> {
        tokio::spawn(self.run(interval, cancel))
    }
}
