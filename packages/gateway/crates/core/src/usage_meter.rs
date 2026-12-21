use tracing::warn;

use crate::admin::{AdminClient, ModelInfo, UsageRecord};
use crate::auth_context::AuthContext;
use crate::providers::{ChatEvent, ChatRequest};
use crate::provisional_usage::{
    ProvisionalRequest, ProvisionalUsage, finish_provisional, open_provisional,
    provider_may_have_billed, resolve_unopened,
};
use crate::usage_estimate::estimate_unreported_usage;

async fn reserve_auxiliary_budget(
    admin: &dyn AdminClient,
    authed: &AuthContext,
    model: &ModelInfo,
    request: &ChatRequest,
) -> crate::error::Result<Option<uuid::Uuid>> {
    let input = serde_json::to_vec(&(&request.messages, &request.tools))
        .ok()
        .and_then(|bytes| u64::try_from(bytes.len()).ok())
        .and_then(|length| length.checked_add(1024));
    let decision = admin
        .reserve_integration_budget(
            authed,
            &crate::admin::IntegrationBudgetReserve {
                idempotency_key: uuid::Uuid::now_v7(),
                provider: model.provider_id.clone(),
                model: model.model_id.clone(),
                estimated_input_tokens: if !request.has_attachments() {
                    input
                } else {
                    None
                },
                estimated_output_tokens: request.max_tokens.map(u64::from),
            },
        )
        .await?;
    match decision {
        crate::admin::BudgetDecision::NoPolicy => Ok(None),
        crate::admin::BudgetDecision::Reserved(reservation)
            if !reservation.requires_output_bound || request.max_tokens.is_some() =>
        {
            Ok(Some(reservation.reservation_id))
        }
        crate::admin::BudgetDecision::Reserved(_) => {
            Err(crate::error::GatewayError::AdminConsoleUnavailable)
        }
        crate::admin::BudgetDecision::Refused(refusal) => {
            Err(crate::error::GatewayError::from(refusal))
        }
    }
}

pub struct AuxiliaryReservation {
    pub reservation_id: Option<uuid::Uuid>,
    pub provisional: ProvisionalUsage,
}

pub async fn reserve_auxiliary_usage(
    admin: &dyn AdminClient,
    authed: &AuthContext,
    model: &ModelInfo,
    session_id: Option<uuid::Uuid>,
    request: &ChatRequest,
) -> crate::error::Result<AuxiliaryReservation> {
    let reservation_id = reserve_auxiliary_budget(admin, authed, model, request).await?;
    let provisional = open_provisional(
        admin,
        ProvisionalRequest {
            authed,
            model,
            session_id,
            request_id: uuid::Uuid::now_v7(),
            persona_name: None,
            reservation_id,
            estimated_input_tokens: ProvisionalUsage::estimated_prompt_tokens(request),
        },
    )
    .await?;
    Ok(AuxiliaryReservation {
        reservation_id,
        provisional,
    })
}

pub async fn record_reserved_auxiliary_usage(
    admin: &dyn AdminClient,
    call: &AuxiliaryCall<'_>,
    usage: &MeteredUsage,
    reservation: &AuxiliaryReservation,
) -> crate::error::Result<()> {
    finish_provisional(
        admin,
        call.authed,
        &reservation.provisional,
        auxiliary_usage_record(call, usage),
    )
    .await
}

pub async fn release_unopened_auxiliary_usage(
    admin: &dyn AdminClient,
    authed: &AuthContext,
    reservation: &AuxiliaryReservation,
    error: &crate::providers::ProviderError,
) {
    resolve_unopened(
        admin,
        authed,
        &reservation.provisional,
        provider_may_have_billed(error),
    )
    .await;
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct MeteredUsage {
    pub prompt_tokens: u32,
    pub completion_tokens: u32,
    pub reasoning_tokens: u32,
    pub cache_read_tokens: u32,
    pub cache_write_tokens: u32,
    pub reported: bool,
}

impl MeteredUsage {
    pub fn observe(&mut self, event: &ChatEvent) {
        if let ChatEvent::Usage {
            prompt_tokens,
            completion_tokens,
            reasoning_tokens,
            cache_read_tokens,
            cache_write_tokens,
        } = event
        {
            *self = Self {
                prompt_tokens: *prompt_tokens,
                completion_tokens: *completion_tokens,
                reasoning_tokens: reasoning_tokens.unwrap_or(0),
                cache_read_tokens: cache_read_tokens.unwrap_or(0),
                cache_write_tokens: cache_write_tokens.unwrap_or(0),
                reported: true,
            };
        }
    }

    #[must_use]
    pub fn has_tokens(&self) -> bool {
        self.prompt_tokens > 0 || self.completion_tokens > 0 || self.cache_write_tokens > 0
    }
}

pub struct AuxiliaryCall<'a> {
    pub authed: &'a AuthContext,
    pub model: &'a ModelInfo,
    pub session_id: Option<uuid::Uuid>,
    pub request: &'a ChatRequest,
    pub completion_chars: usize,
    pub failed: bool,
    pub duration_ms: u64,
}

#[must_use]
pub fn auxiliary_usage_record(
    call: &AuxiliaryCall<'_>,
    usage: &MeteredUsage,
) -> Option<UsageRecord> {
    let reported = usage.reported && usage.has_tokens();
    let tokens = if reported {
        *usage
    } else {
        let estimate = estimate_unreported_usage(false, call.request, call.completion_chars)?;
        MeteredUsage {
            prompt_tokens: estimate.prompt_tokens,
            completion_tokens: estimate.completion_tokens,
            ..MeteredUsage::default()
        }
    };
    Some(UsageRecord {
        tenant_id: call.authed.tenant(),
        user_id: call.authed.user(),
        model_id: call.model.model_id.clone(),
        provider_id: call.model.provider_id.clone(),
        input_tokens: tokens.prompt_tokens,
        output_tokens: tokens.completion_tokens,
        reasoning_tokens: tokens.reasoning_tokens,
        cache_read_tokens: tokens.cache_read_tokens,
        cache_write_tokens: tokens.cache_write_tokens,
        agent_id: call.authed.integration_agent_id(),
        session_id: call.session_id.map(|id| id.to_string()),
        request_id: Some(uuid::Uuid::now_v7().to_string()),
        duration_ms: Some(call.duration_ms),
        client_id: call.authed.client_id().map(str::to_string),
        client_type: call.authed.client_type().map(str::to_string),
        usage_source: call.authed.usage_source().map(str::to_string),
        persona_name: None,
        occurred_at: crate::clock::now()
            - chrono::Duration::milliseconds(call.duration_ms.min(i64::MAX as u64) as i64),
        measurement_source: if reported {
            crate::admin::UsageMeasurement::Reported
        } else {
            crate::admin::UsageMeasurement::Estimated
        },
        reservation_id: None,
        idempotency_key: UsageRecord::new_idempotency_key(),
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuxiliaryQuota {
    Allowed,
    Denied,
    Unknown,
}

pub async fn auxiliary_quota(
    admin: &dyn AdminClient,
    authed: &AuthContext,
    model_id: &str,
    surface: &'static str,
) -> AuxiliaryQuota {
    match admin.check_quota(authed, model_id).await {
        Ok(quota) if quota.allowed => AuxiliaryQuota::Allowed,
        Ok(_) => AuxiliaryQuota::Denied,
        Err(error) => {
            warn!(error = %error, surface, "auxiliary quota check unavailable");
            AuxiliaryQuota::Unknown
        }
    }
}

pub async fn record_auxiliary_usage(
    admin: &dyn AdminClient,
    surface: &'static str,
    call: &AuxiliaryCall<'_>,
    usage: &MeteredUsage,
) {
    let Some(record) = auxiliary_usage_record(call, usage) else {
        return;
    };
    if let Err(error) = admin.record_usage(record).await {
        warn!(error = %error, surface, "auxiliary usage record failed");
    }
}

#[cfg(test)]
#[path = "usage_meter_tests.rs"]
mod tests;
