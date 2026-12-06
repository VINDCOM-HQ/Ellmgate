use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, State};
use ellmgate_gateway_api::common::Data;
use ellmgate_gateway_api::sessions::{SessionSummary, UpdateSessionRequest};
use uuid::Uuid;

use super::sessions::{SESSION_COLUMNS, SessionRow, row_to_summary};
use crate::admin::AdminClient;
use crate::auth::AuthedUser;
use crate::crypto::{self, RootKek};
use crate::db::{Db, ScopedDb};
use crate::error::{BadRequestInfo, ForbiddenReason, GatewayError, Result};
use crate::routes::chat::{enforce_active, enforce_license};
use crate::routes::house_reply::data;

const MAX_TITLE_CHARS: usize = 200;
const MAX_TAGS: usize = 20;
const MAX_TAG_CHARS: usize = 64;

fn invalid(detail: &str, param: &str) -> GatewayError {
    GatewayError::BadRequest(BadRequestInfo::with_param(detail, param))
}

pub(super) fn refuse_bot_folder_move(
    authed: &AuthedUser,
    body: &UpdateSessionRequest,
) -> Result<()> {
    if authed.delegation().is_some() && body.folder_id.is_some() {
        return Err(GatewayError::Forbidden(ForbiddenReason::BotScope));
    }
    Ok(())
}

pub(super) fn checked_title(raw: &str) -> Result<String> {
    let title = raw.trim();
    if title.is_empty() {
        return Err(invalid("title must not be empty", "title"));
    }
    if title.chars().count() > MAX_TITLE_CHARS {
        return Err(invalid("title too long (max 200 chars)", "title"));
    }
    Ok(title.to_string())
}

pub(super) fn checked_tags(raw: &[String]) -> Result<Vec<String>> {
    let trimmed: Vec<&str> = raw
        .iter()
        .map(|tag| tag.trim())
        .filter(|tag| !tag.is_empty())
        .collect();
    if trimmed
        .iter()
        .any(|tag| tag.chars().count() > MAX_TAG_CHARS)
    {
        return Err(invalid("tag too long (max 64 chars)", "tags"));
    }
    let tags = trimmed
        .iter()
        .enumerate()
        .filter(|(index, tag)| {
            !trimmed[..*index]
                .iter()
                .any(|earlier| earlier.to_lowercase() == tag.to_lowercase())
        })
        .map(|(_, tag)| (*tag).to_string())
        .collect::<Vec<String>>();
    if tags.len() > MAX_TAGS {
        return Err(invalid("too many tags (max 20)", "tags"));
    }
    Ok(tags)
}

async fn exists(scoped: &mut ScopedDb<'_>, sql: &str, binds: &[Uuid]) -> Result<bool> {
    let query = binds
        .iter()
        .fold(sqlx::query_as::<_, (Uuid,)>(sql), |query, id| {
            query.bind(*id)
        });
    Ok(query.fetch_optional(scoped.tx().as_mut()).await?.is_some())
}

async fn apply(
    scoped: &mut ScopedDb<'_>,
    kek: &RootKek,
    authed: &AuthedUser,
    session_id: Uuid,
    body: &UpdateSessionRequest,
) -> Result<()> {
    let locked = exists(
        scoped,
        "SELECT id FROM chat_sessions WHERE id = $1 FOR UPDATE",
        &[session_id],
    )
    .await?;
    if !locked {
        return Err(GatewayError::NotFound);
    }
    if let Some(title) = body.title.as_deref() {
        let title = checked_title(title)?;
        let sealed = crypto::seal(
            kek,
            authed.tenant(),
            authed.user(),
            crypto::aad::SESSION_TITLE,
            title.as_bytes(),
        )
        .map_err(GatewayError::Internal)?;
        sqlx::query(
            "UPDATE chat_sessions SET title_ct = $1, title_nonce = $2, updated_at = now() WHERE id = $3",
        )
        .bind(&sealed.ciphertext)
        .bind(sealed.nonce.to_vec())
        .bind(session_id)
        .execute(scoped.tx().as_mut())
        .await?;
    }
    if let Some(tags) = body.tags.as_deref() {
        let tags = checked_tags(tags)?;
        let json = serde_json::to_vec(&tags)
            .map_err(|e| GatewayError::Internal(anyhow::anyhow!("tags json: {e}")))?;
        let sealed = crypto::seal(
            kek,
            authed.tenant(),
            authed.user(),
            crypto::aad::SESSION_TAGS,
            &json,
        )
        .map_err(GatewayError::Internal)?;
        sqlx::query("UPDATE chat_sessions SET tags_ct = $1, tags_nonce = $2 WHERE id = $3")
            .bind(&sealed.ciphertext)
            .bind(sealed.nonce.to_vec())
            .bind(session_id)
            .execute(scoped.tx().as_mut())
            .await?;
    }
    if let Some(leaf) = body.active_leaf_id {
        let belongs = exists(
            scoped,
            "SELECT id FROM chat_messages WHERE id = $1 AND session_id = $2",
            &[leaf, session_id],
        )
        .await?;
        if !belongs {
            return Err(GatewayError::NotFound);
        }
        sqlx::query("UPDATE chat_sessions SET active_leaf_id = $1 WHERE id = $2")
            .bind(leaf)
            .bind(session_id)
            .execute(scoped.tx().as_mut())
            .await?;
    }
    if let Some(archived) = body.archived {
        sqlx::query(
            "UPDATE chat_sessions SET archived_at = CASE WHEN $1 THEN COALESCE(archived_at, now()) ELSE NULL END WHERE id = $2",
        )
        .bind(archived)
        .bind(session_id)
        .execute(scoped.tx().as_mut())
        .await?;
    }
    if let Some(folder) = body.folder_id {
        if let Some(folder_id) = folder {
            let owned = exists(
                scoped,
                "SELECT id FROM chat_folders WHERE id = $1",
                &[folder_id],
            )
            .await?;
            if !owned {
                return Err(GatewayError::NotFound);
            }
        }
        sqlx::query("UPDATE chat_sessions SET folder_id = $1 WHERE id = $2")
            .bind(folder)
            .bind(session_id)
            .execute(scoped.tx().as_mut())
            .await?;
    }
    Ok(())
}

pub async fn update(
    authed: AuthedUser,
    State(db): State<Db>,
    State(kek): State<Arc<RootKek>>,
    State(admin): State<Arc<dyn AdminClient>>,
    Path(session_id): Path<Uuid>,
    Json(body): Json<UpdateSessionRequest>,
) -> Result<Json<Data<SessionSummary>>> {
    if body.is_empty() {
        return Err(invalid("the update names no field", "body"));
    }
    refuse_bot_folder_move(&authed, &body)?;
    enforce_active(&admin, &authed).await?;
    enforce_license(&admin, &authed).await?;

    let mut scoped = db.scope(&authed).await?;
    if let Err(error) = apply(&mut scoped, &kek, &authed, session_id, &body).await {
        scoped.rollback().await?;
        return Err(error);
    }
    let row: SessionRow = sqlx::query_as(&format!(
        "SELECT {SESSION_COLUMNS} FROM chat_sessions WHERE id = $1"
    ))
    .bind(session_id)
    .fetch_one(scoped.tx().as_mut())
    .await?;
    scoped.commit().await?;
    Ok(data(row_to_summary(row, &kek, &authed)))
}

#[cfg(test)]
#[path = "session_update_tests.rs"]
mod tests;
