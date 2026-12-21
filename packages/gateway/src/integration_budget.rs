use std::sync::Arc;

use uuid::Uuid;

use crate::admin::{AdminClient, BudgetDecision, IntegrationBudgetReserve, ModelInfo};
use crate::auth_context::AuthContext;
use crate::error::{GatewayError, Result};
use crate::providers::{ChatMessage, ToolDefinition};

pub(crate) const DEFAULT_BUDGET_OUTPUT_LIMIT: u32 = 4096;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct IntegrationBudgetReservation {
    pub id: Uuid,
    pub requires_output_bound: bool,
}

pub(crate) fn estimate_chat_input(
    history: &[ChatMessage],
    tools: &Option<Vec<ToolDefinition>>,
    has_binary_attachments: bool,
) -> Option<u64> {
    if has_binary_attachments {
        return None;
    }
    let encoded = serde_json::to_vec(&(history, tools)).ok()?;
    let reasoning_bytes = history.iter().try_fold(0u64, |total, message| {
        let Some(reasoning) = message.reasoning.as_ref() else {
            return Some(total);
        };
        let encoded = serde_json::to_vec(reasoning.as_str()).ok()?;
        total.checked_add(u64::try_from(encoded.len()).ok()?.checked_add(32)?)
    })?;
    u64::try_from(encoded.len())
        .ok()?
        .checked_add(reasoning_bytes)?
        .checked_add(1024)
}

pub(crate) fn output_limit_after_reservation(
    existing_limit: Option<u32>,
    conservative_limit: u32,
    reservation: Option<IntegrationBudgetReservation>,
) -> Option<u32> {
    if reservation.is_some_and(|reservation| reservation.requires_output_bound) {
        Some(existing_limit.unwrap_or(conservative_limit))
    } else {
        existing_limit
    }
}

fn reservation_from_decision(
    decision: BudgetDecision,
) -> Result<Option<IntegrationBudgetReservation>> {
    match decision {
        BudgetDecision::NoPolicy => Ok(None),
        BudgetDecision::Reserved(reservation) => {
            if let Some(warning) = reservation.budget_warning {
                crate::budget_warning::record(&warning);
            }
            Ok(Some(IntegrationBudgetReservation {
                id: reservation.reservation_id,
                requires_output_bound: reservation.requires_output_bound,
            }))
        }
        BudgetDecision::Refused(refusal) => Err(GatewayError::from(refusal)),
    }
}

pub(crate) async fn reserve(
    admin: &Arc<dyn AdminClient>,
    auth: &AuthContext,
    model: &ModelInfo,
    input_tokens: Option<u64>,
    output_tokens: Option<u64>,
) -> Result<Option<IntegrationBudgetReservation>> {
    let request = IntegrationBudgetReserve {
        idempotency_key: Uuid::now_v7(),
        provider: model.provider_id.clone(),
        model: model.model_id.clone(),
        estimated_input_tokens: input_tokens,
        estimated_output_tokens: output_tokens,
    };
    reservation_from_decision(admin.reserve_integration_budget(auth, &request).await?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::admin::{BudgetRefusal, BudgetReservation};
    use crate::providers::MessageRole;

    #[test]
    fn budget_estimates_bound_text_and_refuse_unknown_media() {
        let history = vec![ChatMessage::text(MessageRole::User, "hello 世界".into())];
        assert!(estimate_chat_input(&history, &None, false).unwrap() > 1024);
        assert_eq!(estimate_chat_input(&history, &None, true), None);
    }

    #[test]
    fn no_policy_reserves_nothing() {
        assert!(
            reservation_from_decision(BudgetDecision::NoPolicy)
                .unwrap()
                .is_none()
        );
    }

    #[test]
    fn refusals_keep_their_specific_errors() {
        let exceeded =
            reservation_from_decision(BudgetDecision::Refused(BudgetRefusal::BudgetExceeded))
                .unwrap_err();
        assert_eq!(exceeded.status().as_u16(), 429);
        assert_eq!(exceeded.openai_error_code(), Some("budget_exceeded"));
        let suspended =
            reservation_from_decision(BudgetDecision::Refused(BudgetRefusal::AccountSuspended))
                .unwrap_err();
        assert_eq!(suspended.status().as_u16(), 403);
        let unestimated =
            reservation_from_decision(BudgetDecision::Refused(BudgetRefusal::InsufficientEstimate))
                .unwrap_err();
        assert_eq!(unestimated.status().as_u16(), 400);
    }

    #[test]
    fn request_only_reservation_does_not_require_an_output_cap() {
        let id = Uuid::now_v7();
        let reservation = reservation_from_decision(BudgetDecision::Reserved(BudgetReservation {
            reservation_id: id,
            requires_output_bound: false,
            budget_warning: None,
        }))
        .expect("reservation")
        .expect("active policy");
        assert_eq!(reservation.id, id);
        assert!(!reservation.requires_output_bound);
        assert_eq!(
            output_limit_after_reservation(None, DEFAULT_BUDGET_OUTPUT_LIMIT, Some(reservation)),
            None
        );
    }

    #[test]
    fn token_or_cost_reservation_adds_a_conservative_default_output_cap() {
        let reservation = IntegrationBudgetReservation {
            id: Uuid::now_v7(),
            requires_output_bound: true,
        };
        assert_eq!(
            output_limit_after_reservation(None, DEFAULT_BUDGET_OUTPUT_LIMIT, Some(reservation)),
            Some(DEFAULT_BUDGET_OUTPUT_LIMIT)
        );
        assert_eq!(
            output_limit_after_reservation(
                Some(128),
                DEFAULT_BUDGET_OUTPUT_LIMIT,
                Some(reservation)
            ),
            Some(128)
        );
    }
}

#[cfg(test)]
mod reasoning_budget_tests {
    use super::*;
    #[test]
    fn ephemeral_reasoning_is_charged_to_the_input_estimate() {
        let mut message =
            ChatMessage::text(crate::providers::MessageRole::Assistant, "answer".into());
        let baseline = estimate_chat_input(&[message.clone()], &None, false).unwrap();
        message.reasoning =
            Some(crate::providers::ReasoningHistory::try_from("x".repeat(4096)).unwrap());
        assert_eq!(
            estimate_chat_input(&[message], &None, false),
            Some(baseline + 4096 + 34)
        );
    }
}
