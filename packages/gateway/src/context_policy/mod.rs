pub mod cache;

#[cfg(test)]
mod cache_tests;

use crate::admin::{AdminClient, ContextPolicyManaged};
use crate::ids::TenantId;

pub use cache::{ContextPolicyCache, shared};

pub async fn for_turn(
    cache: &ContextPolicyCache,
    admin: &dyn AdminClient,
    tenant: TenantId,
) -> ContextPolicyManaged {
    match cache.resolve(admin, tenant).await {
        Some(policy) => (*policy).clone(),
        None => ContextPolicyManaged::default(),
    }
}
