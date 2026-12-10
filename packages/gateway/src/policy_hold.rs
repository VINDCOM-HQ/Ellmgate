use axum::http::StatusCode;
use ellmgate_gateway_api::sessions::{PolicyHold, PolicyHoldReason};
use gateway_core::service_refusal::ServiceRefusal;
use uuid::Uuid;

use crate::auth::AuthedUser;
use crate::db::Db;
use crate::error::{GatewayError, Result};

pub(crate) const POLICY_HOLD_MESSAGE: &str = "Your organisation's policy blocked this session repeatedly. Review what was blocked and acknowledge it before you continue.";

pub(crate) const POLICY_HOLD: ServiceRefusal =
    ServiceRefusal::new(StatusCode::CONFLICT, "policy_hold", POLICY_HOLD_MESSAGE);

#[derive(Debug, Clone, Default, PartialEq, Eq, sqlx::FromRow)]
pub(crate) struct HoldColumns {
    pub policy_hold_reason: Option<String>,
    pub policy_hold_class: Option<String>,
    pub policy_hold_at: Option<chrono::DateTime<chrono::Utc>>,
}

impl HoldColumns {
    #[must_use]
    pub(crate) fn hold(&self) -> Option<PolicyHold> {
        let reason = PolicyHoldReason::from_name(self.policy_hold_reason.as_deref()?)?;
        Some(PolicyHold::new(
            self.policy_hold_class.clone()?,
            self.policy_hold_at?,
            reason,
        ))
    }
}

const SESSION_LIMIT: &str = "session_limit";

pub(crate) async fn record(
    db: &Db,
    authed: &AuthedUser,
    session_id: Uuid,
    hold: &PolicyHold,
) -> Result<bool> {
    let mut scoped = db.scope(authed).await?;
    let written = sqlx::query(
        "UPDATE chat_sessions
         SET policy_hold_reason = $1, policy_hold_class = $2, policy_hold_at = $3
         WHERE id = $4
           AND (policy_hold_reason IS DISTINCT FROM $5 OR $1 = $5)",
    )
    .bind(hold.reason.as_str())
    .bind(&hold.class)
    .bind(hold.held_at)
    .bind(session_id)
    .bind(SESSION_LIMIT)
    .execute(scoped.tx().as_mut())
    .await?
    .rows_affected();
    scoped.commit().await?;
    Ok(written > 0)
}

pub(crate) async fn begin_turn(db: &Db, authed: &AuthedUser, session_id: Uuid) -> Result<()> {
    let mut scoped = db.scope(authed).await?;
    sqlx::query(
        "UPDATE chat_sessions
         SET policy_hold_reason = NULL, policy_hold_class = NULL, policy_hold_at = NULL
         WHERE id = $1 AND policy_hold_reason IS NOT NULL AND policy_hold_reason <> $2",
    )
    .bind(session_id)
    .bind(SESSION_LIMIT)
    .execute(scoped.tx().as_mut())
    .await?;
    let reason: Option<Option<String>> =
        sqlx::query_scalar("SELECT policy_hold_reason FROM chat_sessions WHERE id = $1")
            .bind(session_id)
            .fetch_optional(scoped.tx().as_mut())
            .await?;
    scoped.commit().await?;
    if reason.flatten().as_deref() == Some(SESSION_LIMIT) {
        tracing::info!(
            event = "policy_hold_refused_turn",
            "a turn was refused because the session is on policy hold until the person acknowledges it"
        );
        return Err(GatewayError::Refused(POLICY_HOLD));
    }
    Ok(())
}

pub(crate) async fn acknowledge(
    db: &Db,
    authed: &AuthedUser,
    session_id: Uuid,
) -> Result<Option<PolicyHold>> {
    let mut scoped = db.scope(authed).await?;
    let held: Option<HoldColumns> = sqlx::query_as(
        "SELECT policy_hold_reason, policy_hold_class, policy_hold_at
         FROM chat_sessions
         WHERE id = $1
         FOR UPDATE",
    )
    .bind(session_id)
    .fetch_optional(scoped.tx().as_mut())
    .await?;
    let Some(held) = held else {
        scoped.rollback().await?;
        return Err(GatewayError::NotFound);
    };
    sqlx::query(
        "UPDATE chat_sessions
         SET policy_hold_reason = NULL, policy_hold_class = NULL, policy_hold_at = NULL
         WHERE id = $1 AND policy_hold_reason IS NOT NULL",
    )
    .bind(session_id)
    .execute(scoped.tx().as_mut())
    .await?;
    scoped.commit().await?;
    Ok(held.hold())
}

#[cfg(test)]
#[path = "policy_hold_tests.rs"]
pub(crate) mod tests;
