use std::sync::Arc;
use std::time::Instant;

use uuid::Uuid;

use super::request_log::{
    self, PreDispatchDenial, REQUEST_LOG_ERROR_CLASS_CONTENT_POLICY,
    REQUEST_LOG_ERROR_CLASS_ENTITLEMENT, REQUEST_LOG_ERROR_CLASS_RATE_LIMIT,
    REQUEST_LOG_OUTCOME_POLICY_DENIED, REQUEST_LOG_OUTCOME_RATE_LIMITED, RequestLogSurface,
};
use super::{CallerMeta, TurnPolicyOutcome, audit_deny, evaluate_turn_policy};
use crate::admin::{AdminClient, AuditOutcome, ModelInfo};
use crate::auth_context::AuthContext;
use crate::error::{ForbiddenReason, GatewayError, PROMPT_TOO_LARGE_FOR_POLICY_CODE, Result};

pub(crate) const CONTENT_POLICY_DENIED_CODE: &str = "content_policy_denied";

pub(crate) struct TurnDenialAudit<'a> {
    pub admin: &'a Arc<dyn AdminClient>,
    pub authed: &'a AuthContext,
    pub session_id: Option<Uuid>,
    pub request_id: Uuid,
    pub selected: &'a ModelInfo,
    pub caller: &'a CallerMeta,
    pub wire_user_hash: Option<String>,
    pub surface: RequestLogSurface,
    pub started: Instant,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct TurnDenialClassification {
    pub audit: AuditOutcome,
    pub outcome: &'static str,
    pub error_class: &'static str,
    pub safe_code: &'static str,
}

pub(crate) fn classify_turn_denial(error: &GatewayError) -> Option<TurnDenialClassification> {
    match error {
        GatewayError::Forbidden(ForbiddenReason::ContentPolicy) => Some(TurnDenialClassification {
            audit: AuditOutcome::PolicyDenied,
            outcome: REQUEST_LOG_OUTCOME_POLICY_DENIED,
            error_class: REQUEST_LOG_ERROR_CLASS_CONTENT_POLICY,
            safe_code: CONTENT_POLICY_DENIED_CODE,
        }),
        GatewayError::PromptTooLargeForPolicy => Some(TurnDenialClassification {
            audit: AuditOutcome::PolicyDenied,
            outcome: REQUEST_LOG_OUTCOME_POLICY_DENIED,
            error_class: REQUEST_LOG_ERROR_CLASS_CONTENT_POLICY,
            safe_code: PROMPT_TOO_LARGE_FOR_POLICY_CODE,
        }),
        GatewayError::Forbidden(ForbiddenReason::AccountSuspended) => {
            Some(TurnDenialClassification {
                audit: AuditOutcome::PolicyDenied,
                outcome: REQUEST_LOG_OUTCOME_POLICY_DENIED,
                error_class: REQUEST_LOG_ERROR_CLASS_ENTITLEMENT,
                safe_code: crate::quota::ACCOUNT_SUSPENDED_CODE,
            })
        }
        GatewayError::Forbidden(ForbiddenReason::Quota(_)) => Some(TurnDenialClassification {
            audit: AuditOutcome::QuotaExceeded,
            outcome: REQUEST_LOG_OUTCOME_RATE_LIMITED,
            error_class: REQUEST_LOG_ERROR_CLASS_RATE_LIMIT,
            safe_code: crate::quota::QUOTA_EXCEEDED_CODE,
        }),
        _ => None,
    }
}

pub(crate) async fn evaluate_turn_policy_audited(
    audit: TurnDenialAudit<'_>,
    prompt: Option<&str>,
) -> Result<TurnPolicyOutcome> {
    evaluate_turn_policy_audited_with(audit, prompt, request_log::request_log_enabled()).await
}

pub(crate) async fn evaluate_turn_policy_audited_with(
    audit: TurnDenialAudit<'_>,
    prompt: Option<&str>,
    request_log_enabled: bool,
) -> Result<TurnPolicyOutcome> {
    match evaluate_turn_policy(audit.admin, audit.authed, prompt, audit.selected.clone()).await {
        Ok(outcome) => Ok(outcome),
        Err(error) => {
            record_turn_denial(&audit, &error, request_log_enabled).await;
            Err(error)
        }
    }
}

pub(crate) async fn record_turn_denial(
    audit: &TurnDenialAudit<'_>,
    error: &GatewayError,
    request_log_enabled: bool,
) {
    let Some(classification) = classify_turn_denial(error) else {
        return;
    };
    audit_deny(
        audit.admin,
        audit.authed,
        crate::routes::chat::DeniedTurn {
            session_id: audit.session_id,
            request_id: audit.request_id,
            model_id: &audit.selected.model_id,
            provider_id: &audit.selected.provider_id,
            outcome: classification.audit,
        },
        audit.caller,
        audit.started,
        audit.wire_user_hash.clone(),
    )
    .await;
    request_log::enqueue_pre_dispatch_deny_request_log_with(
        audit.admin.clone(),
        audit.authed,
        &PreDispatchDenial {
            selected: audit.selected,
            request_id: audit.request_id,
            surface: audit.surface,
            outcome: classification.outcome,
            error_class: classification.error_class,
            safe_code: classification.safe_code,
            latency_ms: Some(
                u64::try_from(audit.started.elapsed().as_millis()).unwrap_or(u64::MAX),
            ),
        },
        request_log_enabled,
    );
}

#[cfg(test)]
#[path = "turn_denial_audit_tests.rs"]
mod tests;
