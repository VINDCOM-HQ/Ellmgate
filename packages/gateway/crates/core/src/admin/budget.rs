use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ModelInfo {
    pub provider_id: String,
    pub model_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntegrationBudgetReserve {
    #[serde(skip_serializing)]
    pub idempotency_key: uuid::Uuid,
    pub provider: String,
    pub model: String,
    pub estimated_input_tokens: Option<u64>,
    pub estimated_output_tokens: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BudgetWarning {
    pub policy_id: uuid::Uuid,
    pub scope_type: String,
    pub period_type: String,
    pub period_start: String,
    pub limit_kind: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BudgetReservation {
    pub reservation_id: uuid::Uuid,
    pub requires_output_bound: bool,
    #[serde(default)]
    pub budget_warning: Option<BudgetWarning>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BudgetRefusal {
    BudgetExceeded,
    AccountSuspended,
    InsufficientEstimate,
}

pub const INSUFFICIENT_ESTIMATE_DETAIL: &str =
    "configured budget requires a bounded token estimate and model pricing";

impl From<BudgetRefusal> for crate::error::GatewayError {
    fn from(refusal: BudgetRefusal) -> Self {
        match refusal {
            BudgetRefusal::BudgetExceeded => Self::BudgetExceeded,
            BudgetRefusal::AccountSuspended => {
                Self::Forbidden(crate::error::ForbiddenReason::AccountSuspended)
            }
            BudgetRefusal::InsufficientEstimate => {
                Self::BadRequest(INSUFFICIENT_ESTIMATE_DETAIL.into())
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BudgetDecision {
    NoPolicy,
    Reserved(BudgetReservation),
    Refused(BudgetRefusal),
}

impl BudgetDecision {
    #[must_use]
    pub fn from_reply(status: u16, code: Option<&str>, body: &[u8]) -> Option<Self> {
        match (status, code) {
            (200 | 201, _) => {
                serde_json::from_slice::<super::DataEnvelope<BudgetReservation>>(body)
                    .ok()
                    .map(|envelope| Self::Reserved(envelope.data))
            }
            (204, _) => Some(Self::NoPolicy),
            (429, Some("budget_exceeded")) => Some(Self::Refused(BudgetRefusal::BudgetExceeded)),
            (403, Some("account_suspended")) => {
                Some(Self::Refused(BudgetRefusal::AccountSuspended))
            }
            (422, Some("insufficient_estimate")) => {
                Some(Self::Refused(BudgetRefusal::InsufficientEstimate))
            }
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BudgetSettlement {
    Settled,
    AlreadySettled,
    Conflict,
    ReservationNotFound,
    UsageUnknown,
    Rejected,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Settlement {
    pub idempotent: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SettleResponse {
    pub data: Settlement,
}

impl BudgetSettlement {
    #[must_use]
    pub fn from_reply(status: u16, code: Option<&str>, body: &[u8]) -> Self {
        match (status, code) {
            (200, _) => serde_json::from_slice::<SettleResponse>(body)
                .map(|response| {
                    if response.data.idempotent {
                        Self::AlreadySettled
                    } else {
                        Self::Settled
                    }
                })
                .unwrap_or(Self::Rejected),
            (404, Some("reservation_not_found")) => Self::ReservationNotFound,
            (409, Some("settlement_conflict")) => Self::Conflict,
            (422, Some("actual_usage_unknown")) => Self::UsageUnknown,
            _ => Self::Rejected,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntegrationBudgetSettle {
    pub reservation_id: uuid::Uuid,
    pub input_tokens: Option<u64>,
    pub output_tokens: Option<u64>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct IntegrationRotationDue {
    pub due: bool,
    #[serde(rename = "dueAt")]
    pub due_at: Option<chrono::DateTime<chrono::Utc>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct IntegrationRotationResult {
    #[serde(rename = "plaintextToken")]
    pub plaintext_token: String,
}

#[cfg(test)]
#[path = "budget_tests.rs"]
mod tests;
