use std::borrow::Cow;
use std::cell::RefCell;
use std::future::Future;
use std::ops::Deref;
use std::sync::Arc;
use std::time::Duration;

use ellmgate_web_category_pack::{
    Enforcement, Mode, Pack, PolicyInput, Reason, SafetyNet, decide, normalise_category_ids,
};
pub use ellmgate_web_category_pack::{host_matches, to_ascii_host, url_hostname};
use moka::future::Cache;

use crate::admin::{AdminClient, WebAccessMode, WebAccessPolicy};
use crate::ids::TenantId;
use crate::web::category_pack::{CategoryPacks, LOAD_FAILURE_TTL, category_pack_unavailable};
use crate::web::error::WebError;

const POLICY_CACHE_TTL: Duration = Duration::from_secs(30);
const POLICY_CACHE_CAPACITY: u64 = 1024;

#[derive(Debug, Clone)]
pub struct WebPolicy {
    policy: Arc<WebAccessPolicy>,
    categories: Vec<String>,
    pack: Option<Arc<Pack>>,
    threat_feed: Option<Arc<Pack>>,
    safety_net: Arc<SafetyNet>,
}

impl Deref for WebPolicy {
    type Target = WebAccessPolicy;

    fn deref(&self) -> &WebAccessPolicy {
        &self.policy
    }
}

impl From<WebAccessPolicy> for WebPolicy {
    fn from(policy: WebAccessPolicy) -> Self {
        Self::domains_only(Arc::new(policy))
    }
}

impl WebPolicy {
    pub fn domains_only(policy: Arc<WebAccessPolicy>) -> Self {
        Self {
            categories: normalise_category_ids(&policy.blocked_categories)
                .into_iter()
                .map(str::to_string)
                .collect(),
            policy,
            pack: None,
            threat_feed: None,
            safety_net: Arc::new(SafetyNet::empty()),
        }
    }

    pub fn with_lists(
        self,
        pack: Option<Arc<Pack>>,
        threat_feed: Option<Arc<Pack>>,
        safety_net: Arc<SafetyNet>,
    ) -> Self {
        Self {
            pack,
            threat_feed,
            safety_net,
            ..self
        }
    }

    pub fn policy(&self) -> &WebAccessPolicy {
        &self.policy
    }

    pub fn enabled_categories(&self) -> &[String] {
        &self.categories
    }

    pub fn blocks_category(&self, id: &str) -> bool {
        self.policy.enabled && self.categories.iter().any(|enabled| enabled == id)
    }

    #[cfg(test)]
    pub fn has_threat_feed(&self) -> bool {
        self.threat_feed.is_some()
    }

    fn input(&self) -> PolicyInput<'_> {
        PolicyInput {
            enabled: self.policy.enabled,
            mode: match self.policy.mode {
                WebAccessMode::Blocklist => Mode::Blocklist,
                WebAccessMode::Allowlist => Mode::Allowlist,
            },
            enforcement: Enforcement::Enforce,
            allowed_domains: &self.policy.allowed_domains,
            blocked_domains: &self.policy.blocked_domains,
            enabled_categories: &self.categories,
            safety_net: &self.safety_net,
            pack: self.pack.as_deref(),
            threat_feed: self.threat_feed.as_deref(),
        }
    }

    pub fn denial(&self, hostname: &str) -> Option<Reason> {
        decide(&self.input(), hostname).reason().cloned()
    }

    pub fn url_denial(&self, raw_url: &str) -> Option<Reason> {
        url_hostname(raw_url).and_then(|host| self.denial(&host))
    }

    fn inert(&self) -> Self {
        Self {
            policy: Arc::new(WebAccessPolicy {
                enabled: false,
                ..self.policy.as_ref().clone()
            }),
            ..self.clone()
        }
    }
}

pub fn url_is_blocked(policy: &WebPolicy, raw_url: &str) -> bool {
    policy.url_denial(raw_url).is_some()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ObservedDenial {
    pub host: String,
    pub detail: crate::web::event_detail::EventDetail,
}

tokio::task_local! {
    static OBSERVED_DENIALS: RefCell<Vec<ObservedDenial>>;
}

fn unbracket(value: &str) -> &str {
    value
        .strip_prefix('[')
        .and_then(|inner| inner.strip_suffix(']'))
        .unwrap_or(value)
}

pub fn enforce_url(policy: &WebPolicy, url: &reqwest::Url) -> Result<(), WebError> {
    let host = url
        .host_str()
        .map(|host| unbracket(host).trim_end_matches('.').to_ascii_lowercase())
        .unwrap_or_default();
    let Some(reason) = policy.denial(&host) else {
        return Ok(());
    };
    if policy.is_observing() {
        let denial = ObservedDenial {
            host: host.clone(),
            detail: crate::web::event_detail::EventDetail::from_reason(&reason),
        };
        let recorded = OBSERVED_DENIALS.try_with(|observed| observed.borrow_mut().push(denial));
        if recorded.is_err() {
            tracing::debug!("observe-mode denial outside an observing scope");
        }
        return Ok(());
    }
    Err(WebError::denied_for(&host, &reason))
}

pub async fn observing_denials<F, T>(future: F) -> (T, Vec<ObservedDenial>)
where
    F: Future<Output = T>,
{
    OBSERVED_DENIALS
        .scope(RefCell::new(Vec::new()), async move {
            let output = future.await;
            let observed = OBSERVED_DENIALS.with(RefCell::take);
            (output, observed)
        })
        .await
}

pub fn filtering_view(policy: &WebPolicy) -> Cow<'_, WebPolicy> {
    if policy.is_observing() {
        return Cow::Owned(policy.inert());
    }
    Cow::Borrowed(policy)
}

pub fn blocked_count(policy: &WebPolicy, urls: &[&str]) -> usize {
    urls.iter()
        .filter(|raw| url_is_blocked(policy, raw))
        .count()
}

#[derive(Clone)]
pub struct PolicyCache {
    entries: Cache<TenantId, Arc<WebPolicy>>,
    failures: Cache<TenantId, WebError>,
    packs: CategoryPacks,
}

impl Default for PolicyCache {
    fn default() -> Self {
        Self::new()
    }
}

impl PolicyCache {
    pub fn new() -> Self {
        Self::with_packs(CategoryPacks::unavailable())
    }

    pub fn with_packs(packs: CategoryPacks) -> Self {
        Self {
            entries: Cache::builder()
                .max_capacity(POLICY_CACHE_CAPACITY)
                .time_to_live(POLICY_CACHE_TTL)
                .build(),
            failures: Cache::builder()
                .max_capacity(POLICY_CACHE_CAPACITY)
                .time_to_live(LOAD_FAILURE_TTL)
                .build(),
            packs,
        }
    }

    pub async fn load(
        &self,
        admin: &dyn AdminClient,
        tenant: TenantId,
    ) -> Result<Arc<WebPolicy>, WebError> {
        if let Some(failure) = self.failures.get(&tenant).await {
            return Err(failure);
        }
        let loaded = self
            .entries
            .try_get_with(tenant, async {
                let policy = admin.web_access_policy(tenant).await.map_err(|error| {
                    tracing::warn!(error = %error, "web access policy could not be loaded; failing closed");
                    WebError::policy_unavailable()
                })?;
                resolve(Arc::new(policy), &self.packs, admin)
                    .await
                    .map(Arc::new)
            })
            .await
            .map_err(|error| error.as_ref().clone());
        if let Err(failure) = &loaded {
            self.failures.insert(tenant, failure.clone()).await;
        }
        loaded
    }
}

pub fn pack_mismatch(policy: &WebAccessPolicy, loaded_sha256: &str) -> bool {
    policy
        .category_pack
        .as_ref()
        .is_some_and(|expected| !expected.sha256.trim().eq_ignore_ascii_case(loaded_sha256))
}

fn warn_on_pack_mismatch(policy: &WebAccessPolicy, loaded_version: &str, loaded_sha256: &str) {
    let Some(expected) = &policy.category_pack else {
        return;
    };
    if pack_mismatch(policy, loaded_sha256) {
        tracing::warn!(
            policy_pack_version = %expected.version,
            policy_pack_sha256 = %expected.sha256,
            loaded_pack_version = %loaded_version,
            loaded_pack_sha256 = %loaded_sha256,
            "web category pack named by the policy differs from the pack bundled with the gateway; using the bundled pack"
        );
    }
}

pub async fn resolve(
    policy: Arc<WebAccessPolicy>,
    packs: &CategoryPacks,
    admin: &dyn AdminClient,
) -> Result<WebPolicy, WebError> {
    let base = WebPolicy::domains_only(policy);
    if !base.enabled {
        return Ok(base);
    }
    let enforcing = !base.is_observing();
    let pack = match (base.enabled_categories().is_empty(), packs.base()) {
        (true, _) => None,
        (false, Ok(loaded)) => {
            warn_on_pack_mismatch(&base, &loaded.version, &loaded.sha256);
            Some(loaded.pack.clone())
        }
        (false, Err(error)) if enforcing => {
            tracing::warn!(error = %error, "category blocking requested without a usable pack; failing closed");
            return Err(category_pack_unavailable());
        }
        (false, Err(error)) => {
            tracing::warn!(error = %error, "category blocking requested without a usable pack; observing without categories");
            None
        }
    };
    let threat_feed = match &base.threat_feed_pack {
        None => None,
        Some(reference) => match packs.threat_feed(admin, reference).await {
            Ok(feed) => Some(feed),
            Err(error) if enforcing => return Err(error),
            Err(_) => None,
        },
    };
    Ok(base.with_lists(pack, threat_feed, packs.safety_net()))
}

#[cfg(test)]
#[path = "policy_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "category_policy_tests.rs"]
mod category_tests;
