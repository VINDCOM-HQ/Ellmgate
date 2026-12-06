use std::sync::{Arc, LazyLock};
use std::time::Duration;

use moka::future::Cache;

use crate::admin::{AdminClient, ContextPolicyManaged};
use crate::ids::TenantId;

pub const POLICY_TTL: Duration = Duration::from_secs(30);
pub const FAILURE_BACKOFF: Duration = Duration::from_secs(5);
const CAPACITY: u64 = 1024;

#[derive(Clone)]
pub struct ContextPolicyCache {
    fresh: Cache<TenantId, Arc<ContextPolicyManaged>>,
    last_good: Cache<TenantId, Arc<ContextPolicyManaged>>,
    failing: Cache<TenantId, ()>,
}

impl Default for ContextPolicyCache {
    fn default() -> Self {
        Self::with_timings(POLICY_TTL, FAILURE_BACKOFF)
    }
}

impl ContextPolicyCache {
    pub fn with_timings(ttl: Duration, failure_backoff: Duration) -> Self {
        Self {
            fresh: Cache::builder()
                .max_capacity(CAPACITY)
                .time_to_live(ttl)
                .build(),
            last_good: Cache::builder().max_capacity(CAPACITY).build(),
            failing: Cache::builder()
                .max_capacity(CAPACITY)
                .time_to_live(failure_backoff)
                .build(),
        }
    }

    pub async fn resolve(
        &self,
        admin: &dyn AdminClient,
        tenant: TenantId,
    ) -> Option<Arc<ContextPolicyManaged>> {
        if let Some(policy) = self.fresh.get(&tenant).await {
            return Some(policy);
        }
        if self.failing.contains_key(&tenant) {
            return self.last_good.get(&tenant).await;
        }
        let loaded = self
            .fresh
            .try_get_with(tenant, async {
                admin.context_policy(tenant).await.map(Arc::new)
            })
            .await;
        match loaded {
            Ok(policy) => {
                self.last_good.insert(tenant, Arc::clone(&policy)).await;
                Some(policy)
            }
            Err(error) => {
                self.failing.insert(tenant, ()).await;
                let fallback = self.last_good.get(&tenant).await;
                if fallback.is_some() {
                    tracing::warn!(
                        tenant = %tenant,
                        error = %error,
                        "context policy refresh failed; using the last loaded policy"
                    );
                } else {
                    tracing::warn!(
                        tenant = %tenant,
                        error = %error,
                        "context policy could not be loaded; using the built-in defaults"
                    );
                }
                fallback
            }
        }
    }
}

static SHARED: LazyLock<ContextPolicyCache> = LazyLock::new(ContextPolicyCache::default);

pub fn shared() -> &'static ContextPolicyCache {
    &SHARED
}
