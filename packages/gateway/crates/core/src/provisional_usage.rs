use std::future::Future;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::admin::{
    AdminClient, BudgetSettlement, IntegrationBudgetSettle, ModelInfo, UsageMeasurement,
    UsageRecord,
};
use crate::auth_context::AuthContext;
use crate::error::{GatewayError, Result};
use crate::providers::{ChatRequest, ProviderError};
use crate::usage_estimate::{attachment_tokens, prompt_chars, tokens_for_chars};

pub const PROVISIONAL_HEARTBEAT_EVERY: Duration = Duration::from_secs(30);

pub const AUXILIARY_CALL_TIMEOUT: Duration = Duration::from_secs(120);

pub const TRUE_UP_SUFFIX: &str = "-true-up";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProvisionalSettlement {
    pub reservation_id: Uuid,
    pub integration_key_id: Option<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ProvisionalState {
    #[default]
    Open,
    Finalized {
        input_tokens: u64,
        output_tokens: u64,
    },
    Swept {
        input_tokens: u32,
        output_tokens: u32,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProvisionalUsage {
    pub key: String,
    pub record: UsageRecord,
    pub settlement: Option<ProvisionalSettlement>,
    #[serde(default)]
    pub received_completion_chars: u64,
    #[serde(default)]
    pub budget_settled: bool,
    #[serde(default)]
    pub state: ProvisionalState,
    #[serde(default = "first_version")]
    pub version: u64,
}

fn first_version() -> u64 {
    1
}

#[must_use]
pub fn settle_tokens(record: &UsageRecord) -> (u64, u64) {
    (
        u64::from(record.input_tokens).saturating_add(u64::from(record.cache_write_tokens)),
        u64::from(record.output_tokens),
    )
}

impl ProvisionalUsage {
    #[must_use]
    pub fn new(record: UsageRecord, settlement: Option<ProvisionalSettlement>) -> Self {
        let key = Uuid::now_v7().to_string();
        let reservation_id = settlement
            .as_ref()
            .map(|settlement| settlement.reservation_id);
        Self {
            record: UsageRecord {
                idempotency_key: Some(key.clone()),
                measurement_source: UsageMeasurement::Estimated,
                reservation_id,
                ..record
            },
            key,
            settlement,
            received_completion_chars: 0,
            budget_settled: false,
            state: ProvisionalState::Open,
            version: first_version(),
        }
    }

    #[must_use]
    pub fn estimated_prompt_tokens(request: &ChatRequest) -> u32 {
        tokens_for_chars(prompt_chars(request))
            .saturating_add(attachment_tokens(request))
            .max(1)
    }

    #[must_use]
    pub fn final_estimate(&self, received_completion_chars: u64) -> UsageRecord {
        let received = usize::try_from(received_completion_chars).unwrap_or(usize::MAX);
        UsageRecord {
            output_tokens: tokens_for_chars(received),
            measurement_source: UsageMeasurement::Estimated,
            idempotency_key: Some(self.key.clone()),
            ..self.record.clone()
        }
    }

    #[must_use]
    pub fn settle_request(&self, record: &UsageRecord) -> Option<IntegrationBudgetSettle> {
        let (input_tokens, output_tokens) = settle_tokens(record);
        self.settlement
            .as_ref()
            .map(|settlement| IntegrationBudgetSettle {
                reservation_id: settlement.reservation_id,
                input_tokens: Some(input_tokens),
                output_tokens: Some(output_tokens),
            })
    }

    #[must_use]
    pub fn settlement_pending(&self) -> bool {
        self.settlement.is_some() && !self.budget_settled
    }

    #[must_use]
    pub fn true_up(&self, real: &UsageRecord) -> Option<UsageRecord> {
        let ProvisionalState::Swept {
            input_tokens,
            output_tokens,
        } = self.state
        else {
            return None;
        };
        let record = UsageRecord {
            input_tokens: real.input_tokens.saturating_sub(input_tokens),
            output_tokens: real.output_tokens.saturating_sub(output_tokens),
            reservation_id: None,
            idempotency_key: Some(format!("{}{TRUE_UP_SUFFIX}", self.key)),
            ..real.clone()
        };
        let charges = record.input_tokens > 0
            || record.output_tokens > 0
            || record.reasoning_tokens > 0
            || record.cache_read_tokens > 0
            || record.cache_write_tokens > 0;
        charges.then_some(record)
    }
}

pub struct ProvisionalRequest<'a> {
    pub authed: &'a AuthContext,
    pub model: &'a ModelInfo,
    pub session_id: Option<Uuid>,
    pub request_id: Uuid,
    pub persona_name: Option<&'a str>,
    pub reservation_id: Option<Uuid>,
    pub estimated_input_tokens: u32,
}

impl ProvisionalRequest<'_> {
    fn template(&self) -> UsageRecord {
        UsageRecord {
            tenant_id: self.authed.tenant(),
            user_id: self.authed.user(),
            model_id: self.model.model_id.clone(),
            provider_id: self.model.provider_id.clone(),
            input_tokens: self.estimated_input_tokens.max(1),
            output_tokens: 0,
            reasoning_tokens: 0,
            cache_read_tokens: 0,
            cache_write_tokens: 0,
            agent_id: self.authed.integration_agent_id(),
            session_id: self.session_id.map(|id| id.to_string()),
            request_id: Some(self.request_id.to_string()),
            duration_ms: None,
            client_id: self.authed.client_id().map(str::to_string),
            client_type: self.authed.client_type().map(str::to_string),
            usage_source: self.authed.usage_source().map(str::to_string),
            persona_name: self.persona_name.map(str::to_string),
            occurred_at: crate::clock::now(),
            measurement_source: UsageMeasurement::Estimated,
            reservation_id: None,
            idempotency_key: None,
        }
    }
}

pub async fn open_provisional(
    admin: &dyn AdminClient,
    request: ProvisionalRequest<'_>,
) -> Result<ProvisionalUsage> {
    let settlement = request
        .reservation_id
        .map(|reservation_id| ProvisionalSettlement {
            reservation_id,
            integration_key_id: request.authed.integration_key_id().map(|id| id.to_string()),
        });
    let usage = ProvisionalUsage::new(request.template(), settlement);
    if let Err(open_error) = admin.open_provisional_usage(&usage).await {
        tracing::error!(
            request_id = %request.request_id,
            error = %open_error,
            "usage could not be made durable before the provider call; refusing the call"
        );
        settle(admin, request.authed, &usage, 0, 0).await;
        return Err(GatewayError::AdminConsoleUnavailable);
    }
    Ok(usage)
}

#[must_use]
pub fn settlement_resolved(outcome: BudgetSettlement) -> bool {
    match outcome {
        BudgetSettlement::Settled | BudgetSettlement::AlreadySettled => true,
        BudgetSettlement::Conflict => {
            tracing::error!(
                "budget reservation was already settled with different tokens; the usage records carry the real usage"
            );
            true
        }
        BudgetSettlement::ReservationNotFound => {
            tracing::warn!(
                "budget reservation no longer exists on the admin console; nothing is held for it"
            );
            true
        }
        BudgetSettlement::UsageUnknown | BudgetSettlement::Rejected => {
            tracing::warn!(
                ?outcome,
                "budget settlement was not accepted; it will be retried"
            );
            false
        }
    }
}

async fn settle(
    admin: &dyn AdminClient,
    authed: &AuthContext,
    usage: &ProvisionalUsage,
    input_tokens: u64,
    output_tokens: u64,
) -> bool {
    let Some(settlement) = usage.settlement.as_ref() else {
        return true;
    };
    match admin
        .settle_integration_budget(
            authed,
            &IntegrationBudgetSettle {
                reservation_id: settlement.reservation_id,
                input_tokens: Some(input_tokens),
                output_tokens: Some(output_tokens),
            },
        )
        .await
    {
        Ok(outcome) => settlement_resolved(outcome),
        Err(settle_error) => {
            tracing::warn!(
                error = %settle_error,
                "budget settlement unavailable; the provisional usage entry keeps it for the sweep"
            );
            false
        }
    }
}

pub async fn mark_settled(admin: &dyn AdminClient, usage: &ProvisionalUsage) {
    if usage.settlement.is_none() {
        return;
    }
    if let Err(mark_error) = admin
        .mark_provisional_settled(usage.record.tenant_id, usage.record.user_id, &usage.key)
        .await
    {
        tracing::warn!(error = %mark_error, "settled reservation could not be marked; a later sweep re-settles it with the same tokens");
    }
}

pub async fn discard_provisional(admin: &dyn AdminClient, usage: &ProvisionalUsage) {
    if let Err(discard_error) = admin
        .discard_provisional_usage(usage.record.tenant_id, usage.record.user_id, &usage.key)
        .await
    {
        tracing::warn!(error = %discard_error, "unused provisional usage entry could not be removed; a later sweep charges its prompt estimate");
    }
}

async fn keep_zero_settlement(admin: &dyn AdminClient, usage: &ProvisionalUsage) {
    if let Err(keep_error) = admin
        .finalize_provisional_settlement(
            usage.record.tenant_id,
            usage.record.user_id,
            &usage.key,
            0,
            0,
        )
        .await
    {
        tracing::warn!(error = %keep_error, "zero settlement could not be queued; a later sweep charges the prompt estimate");
    }
}

#[must_use]
pub fn provider_may_have_billed(error: &ProviderError) -> bool {
    matches!(
        error,
        ProviderError::Timeout | ProviderError::Interrupted | ProviderError::Parse(_)
    )
}

pub async fn resolve_unopened(
    admin: &dyn AdminClient,
    authed: &AuthContext,
    usage: &ProvisionalUsage,
    may_have_billed: bool,
) {
    if may_have_billed {
        if let Err(finalize_error) =
            finish_provisional(admin, authed, usage, Some(usage.final_estimate(0))).await
        {
            tracing::warn!(error = %finalize_error, "estimated usage for a failed provider call could not be queued; the sweep records it");
        }
        return;
    }
    if settle(admin, authed, usage, 0, 0).await {
        discard_provisional(admin, usage).await;
    } else {
        keep_zero_settlement(admin, usage).await;
    }
}

pub async fn finish_provisional(
    admin: &dyn AdminClient,
    authed: &AuthContext,
    usage: &ProvisionalUsage,
    record: Option<UsageRecord>,
) -> Result<()> {
    let Some(record) = record else {
        if settle(admin, authed, usage, 0, 0).await {
            discard_provisional(admin, usage).await;
        } else {
            keep_zero_settlement(admin, usage).await;
        }
        return Ok(());
    };
    let record = UsageRecord {
        reservation_id: usage.record.reservation_id,
        idempotency_key: Some(usage.key.clone()),
        ..record
    };
    let (input_tokens, output_tokens) = settle_tokens(&record);
    admin.finalize_usage(record).await?;
    if settle(admin, authed, usage, input_tokens, output_tokens).await {
        mark_settled(admin, usage).await;
    }
    Ok(())
}

pub async fn heartbeat_while<F>(
    admin: &dyn AdminClient,
    usage: &ProvisionalUsage,
    call: F,
) -> F::Output
where
    F: Future,
{
    let mut call = std::pin::pin!(call);
    let mut tick = tokio::time::interval_at(
        tokio::time::Instant::now() + PROVISIONAL_HEARTBEAT_EVERY,
        PROVISIONAL_HEARTBEAT_EVERY,
    );
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            biased;
            output = &mut call => return output,
            _ = tick.tick() => {
                if let Err(beat_error) = admin
                    .checkpoint_provisional_usage(
                        usage.record.tenant_id,
                        usage.record.user_id,
                        &usage.key,
                        0,
                    )
                    .await
                {
                    tracing::warn!(error = %beat_error, "provisional usage heartbeat unavailable");
                }
            }
        }
    }
}

pub async fn bounded_auxiliary_call<F>(
    admin: &dyn AdminClient,
    usage: &ProvisionalUsage,
    call: F,
) -> Option<F::Output>
where
    F: Future,
{
    tokio::time::timeout(AUXILIARY_CALL_TIMEOUT, heartbeat_while(admin, usage, call))
        .await
        .ok()
}

#[cfg(test)]
#[path = "provisional_usage_tests.rs"]
mod tests;
