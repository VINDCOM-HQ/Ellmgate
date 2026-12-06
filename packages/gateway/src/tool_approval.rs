pub mod audit;
pub mod gate;
pub mod store;

use std::time::Duration;

use axum::http::StatusCode;
use ellmgate_gateway_api::approvals::ToolApprovalDecisionKind;
use ellmgate_gateway_api::turn_failure::TurnFailureCode;
use gateway_core::service_refusal::ServiceRefusal;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::error::GatewayError;
use crate::ids::{TenantId, UserId};
use store::{ApprovalStore, Recorded};

pub const TIMEOUT_ENV: &str = "GATEWAY_TOOL_APPROVAL_TIMEOUT_SECONDS";
pub const DEFAULT_TIMEOUT_SECONDS: u64 = 120;
pub const MIN_TIMEOUT_SECONDS: u64 = 5;
pub const MAX_TIMEOUT_SECONDS: u64 = 300;
pub const SESSION_APPROVAL_TTL_SECONDS: u64 = 12 * 60 * 60;
pub const DECISION_GRACE_SECONDS: u64 = 30;
pub const POLL_INTERVAL: Duration = Duration::from_millis(250);

pub const APPROVAL_REQUIRED: ServiceRefusal = ServiceRefusal::new(
    StatusCode::FORBIDDEN,
    TurnFailureCode::ApprovalRequired.as_str(),
    TurnFailureCode::ApprovalRequired.message(),
);

pub const APPROVAL_NOT_PENDING: ServiceRefusal = ServiceRefusal::new(
    StatusCode::NOT_FOUND,
    "approval_not_pending",
    "This approval request is no longer waiting for an answer.",
);

pub const ALLOW_ALWAYS_NOT_PERMITTED: ServiceRefusal = ServiceRefusal::new(
    StatusCode::CONFLICT,
    "allow_always_not_permitted",
    "Your administrator requires approval every time.",
);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ApprovalRequired;

impl std::fmt::Display for ApprovalRequired {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(APPROVAL_REQUIRED.message())
    }
}

impl std::error::Error for ApprovalRequired {}

#[must_use]
pub fn requires_approval(error: &anyhow::Error) -> bool {
    error.downcast_ref::<ApprovalRequired>().is_some()
}

#[must_use]
pub fn timeout_from(raw: Option<&str>) -> Duration {
    let seconds = raw
        .map(str::trim)
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(DEFAULT_TIMEOUT_SECONDS)
        .clamp(MIN_TIMEOUT_SECONDS, MAX_TIMEOUT_SECONDS);
    Duration::from_secs(seconds)
}

#[must_use]
pub fn approval_timeout() -> Duration {
    timeout_from(std::env::var(TIMEOUT_ENV).ok().as_deref())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PendingApproval {
    pub tenant_id: Uuid,
    pub user_id: Uuid,
    pub session_id: Uuid,
    pub session_approval: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DecisionCaller {
    pub tenant: TenantId,
    pub user: UserId,
    pub session_id: Uuid,
}

impl PendingApproval {
    #[must_use]
    pub fn awaits(&self, caller: &DecisionCaller) -> bool {
        self.tenant_id == caller.tenant.as_uuid()
            && self.user_id == caller.user.as_uuid()
            && self.session_id == caller.session_id
    }
}

pub async fn decide(
    store: &dyn ApprovalStore,
    caller: DecisionCaller,
    approval_id: Uuid,
    decision: ToolApprovalDecisionKind,
) -> Result<(), GatewayError> {
    let pending = store
        .pending(approval_id)
        .await
        .filter(|pending| pending.awaits(&caller))
        .ok_or(GatewayError::Refused(APPROVAL_NOT_PENDING))?;
    if decision == ToolApprovalDecisionKind::AllowAlways && !pending.session_approval {
        return Err(GatewayError::Refused(ALLOW_ALWAYS_NOT_PERMITTED));
    }
    let lifetime = Duration::from_secs(MAX_TIMEOUT_SECONDS + DECISION_GRACE_SECONDS);
    match store.record_decision(approval_id, decision, lifetime).await {
        Recorded::Fresh => Ok(()),
        Recorded::AlreadyAnswered | Recorded::NotPending => {
            Err(GatewayError::Refused(APPROVAL_NOT_PENDING))
        }
        Recorded::Unavailable => Err(GatewayError::ServiceUnavailable),
    }
}

#[cfg(test)]
#[path = "tool_approval_tests.rs"]
mod tests;
