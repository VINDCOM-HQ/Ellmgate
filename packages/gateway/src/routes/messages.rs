use std::sync::Arc;

use axum::extract::{Path, State};
use axum::http::StatusCode;
use uuid::Uuid;

use crate::admin::AdminClient;
use crate::auth::AuthedUser;
use crate::db::Db;
use crate::error::{GatewayError, Result};
use crate::routes::chat::{enforce_active, enforce_license};

pub async fn delete_one(
    authed: AuthedUser,
    State(db): State<Db>,
    State(admin): State<Arc<dyn AdminClient>>,
    Path((session_id, message_id)): Path<(Uuid, Uuid)>,
) -> Result<StatusCode> {
    enforce_active(&admin, &authed).await?;
    enforce_license(&admin, &authed).await?;

    let mut scoped = db.scope(&authed).await?;

    let target: Option<(Option<Uuid>,)> =
        sqlx::query_as("SELECT parent_id FROM chat_messages WHERE id = $1 AND session_id = $2")
            .bind(message_id)
            .bind(session_id)
            .fetch_optional(scoped.tx().as_mut())
            .await?;
    let Some((parent_id,)) = target else {
        scoped.rollback().await?;
        return Err(GatewayError::NotFound);
    };

    let leaf_in_subtree: Option<(bool,)> = sqlx::query_as(
        "WITH RECURSIVE subtree AS (
             SELECT id FROM chat_messages WHERE id = $1
             UNION ALL
             SELECT m.id FROM chat_messages m JOIN subtree s ON m.parent_id = s.id
         )
         SELECT EXISTS (
             SELECT 1 FROM chat_sessions
             WHERE id = $2 AND active_leaf_id IN (SELECT id FROM subtree)
         )",
    )
    .bind(message_id)
    .bind(session_id)
    .fetch_optional(scoped.tx().as_mut())
    .await?;
    if matches!(leaf_in_subtree, Some((true,))) {
        sqlx::query("UPDATE chat_sessions SET active_leaf_id = $1 WHERE id = $2")
            .bind(parent_id)
            .bind(session_id)
            .execute(scoped.tx().as_mut())
            .await?;
    }

    let result = sqlx::query("DELETE FROM chat_messages WHERE id = $1 AND session_id = $2")
        .bind(message_id)
        .bind(session_id)
        .execute(scoped.tx().as_mut())
        .await?;
    scoped.commit().await?;

    if result.rows_affected() == 0 {
        return Err(GatewayError::NotFound);
    }
    Ok(StatusCode::NO_CONTENT)
}
