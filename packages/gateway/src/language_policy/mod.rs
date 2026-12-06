pub mod cache;
pub mod clean;
pub mod render;
pub mod stream;

#[cfg(test)]
mod cache_tests;
#[cfg(test)]
mod clean_tests;
#[cfg(test)]
mod fixture_tests;
#[cfg(test)]
mod render_tests;
#[cfg(test)]
mod stream_tests;

use std::sync::Arc;

use crate::admin::{AdminClient, LanguagePolicyManaged};
use crate::ids::TenantId;

pub use cache::{LanguagePolicyCache, shared};
pub use clean::{CleanupRules, ProseCleaner, clean_text, clean_with_policy};
pub use render::system_prompt_block;
pub use stream::clean_assistant_text;

#[derive(Debug, Clone, Default)]
pub struct TurnLanguagePolicy {
    pub prompt_block: Option<String>,
    pub cleanup: Option<Arc<CleanupRules>>,
}

impl TurnLanguagePolicy {
    pub fn from_policy(policy: &LanguagePolicyManaged) -> Self {
        let block = system_prompt_block(policy);
        Self {
            prompt_block: (!block.is_empty()).then_some(block),
            cleanup: CleanupRules::from_policy(policy),
        }
    }
}

pub async fn for_turn(
    cache: &LanguagePolicyCache,
    admin: &dyn AdminClient,
    tenant: TenantId,
) -> TurnLanguagePolicy {
    match cache.resolve(admin, tenant).await {
        Some(policy) => TurnLanguagePolicy::from_policy(&policy),
        None => TurnLanguagePolicy::default(),
    }
}
