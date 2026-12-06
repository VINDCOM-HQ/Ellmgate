use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use gateway_core::advisor::ADVISOR_BLOCKED;

use super::StartStreamParams;
use super::request_log::{
    self, REQUEST_LOG_ERROR_CLASS_CONTENT_POLICY, REQUEST_LOG_ERROR_CLASS_RATE_LIMIT,
    REQUEST_LOG_OUTCOME_POLICY_DENIED, REQUEST_LOG_OUTCOME_RATE_LIMITED, RequestLogResult,
    RequestLogScope,
};
use crate::admin::AdminClient;
use crate::advisor::{AdvisorEvaluator, HighRiskTools};
use crate::auth_context::AuthContext;
use crate::error::{ForbiddenReason, GatewayError, Result};
use crate::providers::ToolCall;

pub(crate) fn advisor_reviews(
    advisor_entitled: bool,
    high_risk: &HighRiskTools,
    tool: &str,
) -> bool {
    advisor_entitled && high_risk.contains(tool)
}

pub(crate) fn advisor_refusal(error: &GatewayError) -> GatewayError {
    match error {
        GatewayError::Refused(refusal) => GatewayError::Refused(*refusal),
        GatewayError::Forbidden(reason) => GatewayError::Forbidden(reason.clone()),
        _ => GatewayError::Refused(ADVISOR_BLOCKED),
    }
}

pub(crate) async fn advise_tool_calls(
    advisor: &dyn AdvisorEvaluator,
    advisor_entitled: bool,
    authed: &AuthContext,
    tool_calls: &[ToolCall],
) -> Result<()> {
    if !advisor_entitled || tool_calls.is_empty() {
        return Ok(());
    }
    let high_risk = advisor.high_risk_tools(authed).await;
    for tool_call in tool_calls {
        if advisor_reviews(advisor_entitled, &high_risk, &tool_call.function.name) {
            advisor
                .evaluate(
                    authed,
                    &tool_call.function.name,
                    &tool_call.function.arguments,
                )
                .await
                .map_err(|error| advisor_refusal(&error))?;
        }
    }
    Ok(())
}

#[derive(Clone, Default)]
pub(crate) struct AdvisorReview {
    refusal: Arc<Mutex<Option<GatewayError>>>,
}

impl AdvisorReview {
    pub(crate) fn watch(&self, params: StartStreamParams) -> StartStreamParams {
        let advisor: Arc<dyn AdvisorEvaluator> = Arc::new(WatchedAdvisor {
            inner: Arc::clone(&params.advisor),
            review: self.clone(),
        });
        StartStreamParams { advisor, ..params }
    }

    pub(crate) fn refused(&self) -> bool {
        self.refusal
            .lock()
            .map(|slot| slot.is_some())
            .unwrap_or(true)
    }

    pub(crate) fn take_refusal(&self) -> Option<GatewayError> {
        match self.refusal.lock() {
            Ok(mut slot) => slot.take(),
            Err(_) => Some(GatewayError::Refused(ADVISOR_BLOCKED)),
        }
    }

    fn record(&self, error: &GatewayError) {
        if let Ok(mut slot) = self.refusal.lock()
            && slot.is_none()
        {
            *slot = Some(advisor_refusal(error));
        }
    }
}

struct WatchedAdvisor {
    inner: Arc<dyn AdvisorEvaluator>,
    review: AdvisorReview,
}

#[async_trait]
impl AdvisorEvaluator for WatchedAdvisor {
    async fn evaluate(&self, auth: &AuthContext, tool: &str, arguments: &str) -> Result<()> {
        let verdict = self.inner.evaluate(auth, tool, arguments).await;
        if let Err(error) = &verdict {
            self.review.record(error);
        }
        verdict
    }

    async fn evaluate_destructive_mcp(
        &self,
        auth: &AuthContext,
        tool: &str,
        arguments: &str,
    ) -> Result<()> {
        let verdict = self
            .inner
            .evaluate_destructive_mcp(auth, tool, arguments)
            .await;
        if let Err(error) = &verdict {
            self.review.record(error);
        }
        verdict
    }

    async fn high_risk_tools(&self, auth: &AuthContext) -> HighRiskTools {
        self.inner.high_risk_tools(auth).await
    }
}

fn refusal_log_class(refusal: &GatewayError) -> (&'static str, &'static str) {
    match refusal {
        GatewayError::Forbidden(ForbiddenReason::Quota(_)) => (
            REQUEST_LOG_OUTCOME_RATE_LIMITED,
            REQUEST_LOG_ERROR_CLASS_RATE_LIMIT,
        ),
        other if other.status().is_server_error() => ("gateway_error", "internal"),
        _ => (
            REQUEST_LOG_OUTCOME_POLICY_DENIED,
            REQUEST_LOG_ERROR_CLASS_CONTENT_POLICY,
        ),
    }
}

pub(crate) fn enqueue_refusal_request_log(
    admin: Arc<dyn AdminClient>,
    scope: RequestLogScope<'_>,
    refusal: &GatewayError,
    tokens: (u32, u32),
    latency_ms: u64,
    failover_used: Option<bool>,
) {
    let (outcome, error_class) = refusal_log_class(refusal);
    let (input_tokens, output_tokens) = super::usage_cost_policy::token_fields_for_safe_request_log(
        &scope.selected.provider_id,
        scope.surface,
        tokens.0,
        tokens.1,
    );
    let record = request_log::build_safe_provider_request_log(
        scope,
        RequestLogResult {
            outcome,
            error_class,
            error_code: Some(refusal.house_code()),
            latency_ms: Some(latency_ms),
            input_tokens,
            output_tokens,
        },
        failover_used,
    );
    request_log::enqueue_safe_provider_request_log(admin, record);
}

#[cfg(test)]
#[path = "advisor_gate_tests.rs"]
mod advisor_gate_tests;

#[cfg(test)]
#[path = "advisor_refusal_tests.rs"]
mod advisor_refusal_tests;
