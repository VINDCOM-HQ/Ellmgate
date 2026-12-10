use std::sync::Arc;

use axum::extract::{Path, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use ellmgate_gateway_api::sessions::{PolicyHold, PolicyHoldReason};
use uuid::Uuid;

use crate::admin::AdminClient;
use crate::auth_context::AuthContext;
use crate::db::Db;
use crate::error::Result;
use crate::ratelimit::RateLimiter;
use crate::routes::chat::enforce_active;
use crate::tool_approval::audit::hold_acknowledged_event;

async fn audit_acknowledgement(
    admin: &Arc<dyn AdminClient>,
    authed: &AuthContext,
    session_id: Uuid,
    refusal_class: String,
) {
    let event = hold_acknowledged_event(
        authed,
        crate::tool_policy_gate::request_id(),
        session_id,
        refusal_class,
    );
    if let Err(error) = admin.post_tool_approval_audit(event).await {
        tracing::warn!(
            event = "policy_hold_acknowledged_audit",
            error = %error,
            "a policy hold acknowledgement could not be audited"
        );
    }
}

pub(crate) async fn acknowledge_session(
    db: &Db,
    admin: &Arc<dyn AdminClient>,
    redis: &redis::aio::ConnectionManager,
    authed: &AuthContext,
    session_id: Uuid,
) -> Result<Response> {
    enforce_active(admin, authed).await?;
    let cleared = crate::policy_hold::acknowledge(db, authed, session_id).await?;
    if !clears_session_limit(cleared.as_ref()) {
        return Ok(no_store(StatusCode::NO_CONTENT.into_response()));
    }
    crate::policy_block::reset_session_blocks(redis, authed.tenant(), session_id).await;
    if let Some(hold) = cleared {
        tracing::info!(
            event = "policy_hold_acknowledged",
            refusal_class = %hold.class,
            "the person acknowledged the policy hold"
        );
        audit_acknowledgement(admin, authed, session_id, hold.class).await;
    }
    Ok(no_store(StatusCode::NO_CONTENT.into_response()))
}

fn no_store(mut response: Response) -> Response {
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

#[must_use]
pub(crate) fn clears_session_limit(cleared: Option<&PolicyHold>) -> bool {
    cleared.is_some_and(|hold| {
        hold.reason == PolicyHoldReason::SessionLimit && hold.acknowledgement_required
    })
}

pub async fn acknowledge(
    authed: AuthContext,
    State(db): State<Db>,
    State(admin): State<Arc<dyn AdminClient>>,
    State(rate_limiter): State<RateLimiter>,
    Path(session_id): Path<Uuid>,
) -> Result<Response> {
    acknowledge_session(&db, &admin, rate_limiter.redis(), &authed, session_id).await
}

#[cfg(test)]
#[path = "session_policy_hold_tests.rs"]
mod tests;
