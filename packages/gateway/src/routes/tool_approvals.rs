use axum::Json;
use axum::extract::{Path, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use ellmgate_gateway_api::approvals::ToolApprovalDecision;
use uuid::Uuid;

use crate::auth_context::{AuthContext, AuthMethod};
use crate::error::{GatewayError, Result};
use crate::ratelimit::RateLimiter;
use crate::tool_approval::store::{ApprovalStore, RedisApprovalStore};
use crate::tool_approval::{APPROVAL_NOT_PENDING, DecisionCaller, decide};

#[must_use]
pub fn may_answer(authed: &AuthContext) -> bool {
    authed.auth_method() == AuthMethod::Oidc && !authed.claims_delegation()
}

pub async fn answer(
    store: &dyn ApprovalStore,
    authed: &AuthContext,
    session_id: Uuid,
    approval_id: Uuid,
    body: ToolApprovalDecision,
) -> Result<Response> {
    if !may_answer(authed) {
        return Err(GatewayError::Refused(APPROVAL_NOT_PENDING));
    }
    let caller = DecisionCaller {
        tenant: authed.tenant(),
        user: authed.user(),
        session_id,
    };
    decide(store, caller, approval_id, body.decision).await?;
    tracing::info!(
        event = "tool_approval_decision",
        decision = body.decision.as_str(),
        "a tool approval was answered"
    );
    let mut response = StatusCode::NO_CONTENT.into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

pub async fn decide_approval(
    authed: AuthContext,
    State(rate_limiter): State<RateLimiter>,
    Path((session_id, approval_id)): Path<(Uuid, Uuid)>,
    Json(body): Json<ToolApprovalDecision>,
) -> Result<Response> {
    let store = RedisApprovalStore::new(rate_limiter.redis().clone());
    answer(&store, &authed, session_id, approval_id, body).await
}

#[cfg(test)]
#[path = "tool_approvals_tests.rs"]
mod tests;
