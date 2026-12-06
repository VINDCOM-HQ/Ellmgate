use std::sync::Arc;

use crate::admin::AdminClient;
use crate::providers::ProviderRegistry;

pub use gateway_core::advisor::{AdvisorEvaluator, HighRiskTools, NoOpAdvisor, is_high_risk_tool};

pub fn build_advisor(
    providers: Arc<ProviderRegistry>,
    admin: Arc<dyn AdminClient>,
) -> Arc<dyn AdvisorEvaluator> {
    (crate::extensions::current().advisor)(providers, admin)
}
