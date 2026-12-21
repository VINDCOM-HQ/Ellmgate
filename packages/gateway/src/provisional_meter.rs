use std::sync::Arc;
use std::time::Duration;

use uuid::Uuid;

use crate::admin::{AdminClient, ModelInfo};
use crate::auth_context::AuthContext;
use crate::error::Result;
use crate::integration_budget::IntegrationBudgetReservation;
use crate::provisional_usage::ProvisionalUsage;

pub(crate) const PROVISIONAL_CHECKPOINT_EVERY: Duration = Duration::from_secs(30);

pub(crate) struct ProvisionalScope<'a> {
    pub admin: &'a Arc<dyn AdminClient>,
    pub authed: &'a AuthContext,
    pub selected: &'a ModelInfo,
    pub session_id: Option<Uuid>,
    pub request_id: Uuid,
    pub persona_name: Option<&'a str>,
    pub reservation: Option<IntegrationBudgetReservation>,
}

pub(crate) async fn open(
    scope: ProvisionalScope<'_>,
    estimated_input_tokens: u32,
) -> Result<ProvisionalUsage> {
    crate::provisional_usage::open_provisional(
        scope.admin.as_ref(),
        crate::provisional_usage::ProvisionalRequest {
            authed: scope.authed,
            model: scope.selected,
            session_id: scope.session_id,
            request_id: scope.request_id,
            persona_name: scope.persona_name,
            reservation_id: scope.reservation.map(|reservation| reservation.id),
            estimated_input_tokens,
        },
    )
    .await
}

pub(crate) async fn resolve_unopened(
    admin: &Arc<dyn AdminClient>,
    authed: &AuthContext,
    usage: &ProvisionalUsage,
    error: &crate::providers::ProviderError,
) {
    crate::provisional_usage::resolve_unopened(
        admin.as_ref(),
        authed,
        usage,
        crate::provisional_usage::provider_may_have_billed(error),
    )
    .await;
}
