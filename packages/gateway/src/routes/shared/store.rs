use chrono::{DateTime, Utc};
use uuid::Uuid;

use crate::audit_outbox::{AuditOutbox, AuditRecord};
use crate::auth::AuthedUser;
use crate::db::Db;
use crate::error::{GatewayError, Result};
use crate::ids::{TenantId, UserId};

pub(super) struct OwnedSession {
    pub title_ct: Vec<u8>,
    pub title_nonce: Vec<u8>,
    pub leaf_message_id: Option<Uuid>,
    pub existing_export_id: Option<Uuid>,
}

#[derive(sqlx::FromRow)]
pub(super) struct ShareRow {
    pub session_id: Uuid,
    pub owner_user_id: Uuid,
    pub export_id: Uuid,
    pub leaf_message_id: Option<Uuid>,
    pub expires_at: DateTime<Utc>,
    pub revoked_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
}

impl ShareRow {
    pub(super) fn is_live(&self, now: DateTime<Utc>) -> bool {
        self.revoked_at.is_none() && self.expires_at > now
    }
}

#[derive(sqlx::FromRow)]
pub(super) struct TranscriptRow {
    pub id: Uuid,
    pub role: String,
    pub content_ct: Vec<u8>,
    pub content_nonce: Vec<u8>,
    pub created_at: DateTime<Utc>,
}

pub(super) struct SharedTitle {
    pub title_ct: Vec<u8>,
    pub title_nonce: Vec<u8>,
}

#[derive(Debug, Clone, Copy)]
pub(super) struct TranscriptWindow {
    pub before: Option<crate::routes::house_reply::Cursor>,
    pub take: i64,
}

pub(super) struct NewShare {
    pub session_id: Uuid,
    pub export_id: Uuid,
    pub leaf_message_id: Option<Uuid>,
    pub expires_at: DateTime<Utc>,
}

#[derive(sqlx::FromRow)]
pub(super) struct OwnedShare {
    pub id: Uuid,
    pub export_id: Uuid,
    pub expires_at: DateTime<Utc>,
    pub created_at: DateTime<Utc>,
}

pub(super) async fn owned_live_share(
    db: &Db,
    authed: &AuthedUser,
    session_id: Uuid,
    now: DateTime<Utc>,
) -> Result<Option<OwnedShare>> {
    let mut scoped = db.scope(authed).await?;
    let share: Option<OwnedShare> = sqlx::query_as(
        "SELECT id, export_id, expires_at, created_at FROM chat_shares
         WHERE session_id = $1 AND owner_user_id = $2 AND revoked_at IS NULL AND expires_at > $3",
    )
    .bind(session_id)
    .bind(authed.user().as_uuid())
    .bind(now)
    .fetch_optional(scoped.tx().as_mut())
    .await?;
    scoped.commit().await?;
    Ok(share)
}

pub(super) async fn load_owned_session(
    db: &Db,
    authed: &AuthedUser,
    session_id: Uuid,
) -> Result<OwnedSession> {
    let mut scoped = db.scope(authed).await?;
    let session: Option<(Vec<u8>, Vec<u8>, Option<Uuid>)> = sqlx::query_as(
        "SELECT title_ct, title_nonce, active_leaf_id FROM chat_sessions WHERE id = $1",
    )
    .bind(session_id)
    .fetch_optional(scoped.tx().as_mut())
    .await?;
    let Some((title_ct, title_nonce, active_leaf_id)) = session else {
        scoped.rollback().await?;
        return Err(GatewayError::NotFound);
    };
    let leaf_message_id = match active_leaf_id {
        Some(leaf) => Some(leaf),
        None => {
            sqlx::query_scalar(
                "SELECT id FROM chat_messages WHERE session_id = $1
                 ORDER BY created_at DESC, id DESC LIMIT 1",
            )
            .bind(session_id)
            .fetch_optional(scoped.tx().as_mut())
            .await?
        }
    };
    let existing_export_id: Option<Uuid> = sqlx::query_scalar(
        "SELECT export_id FROM chat_shares WHERE session_id = $1 AND owner_user_id = $2",
    )
    .bind(session_id)
    .bind(authed.user().as_uuid())
    .fetch_optional(scoped.tx().as_mut())
    .await?;
    scoped.commit().await?;
    Ok(OwnedSession {
        title_ct,
        title_nonce,
        leaf_message_id,
        existing_export_id,
    })
}

pub(super) async fn replace_share(db: &Db, authed: &AuthedUser, share: &NewShare) -> Result<Uuid> {
    let mut scoped = db.scope(authed).await?;
    sqlx::query("DELETE FROM chat_shares WHERE session_id = $1 AND owner_user_id = $2")
        .bind(share.session_id)
        .bind(authed.user().as_uuid())
        .execute(scoped.tx().as_mut())
        .await?;
    let share_id: Uuid = sqlx::query_scalar(
        "INSERT INTO chat_shares
             (session_id, tenant_id, owner_user_id, export_id, leaf_message_id, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id",
    )
    .bind(share.session_id)
    .bind(authed.tenant().as_uuid())
    .bind(authed.user().as_uuid())
    .bind(share.export_id)
    .bind(share.leaf_message_id)
    .bind(share.expires_at)
    .fetch_one(scoped.tx().as_mut())
    .await?;
    scoped.commit().await?;
    Ok(share_id)
}

pub(super) async fn load_share(
    db: &Db,
    authed: &AuthedUser,
    share_id: Uuid,
) -> Result<Option<ShareRow>> {
    let mut scoped = db.scope(authed).await?;
    let row: Option<ShareRow> = sqlx::query_as(
        "SELECT session_id, owner_user_id, export_id, leaf_message_id, expires_at, revoked_at, created_at
         FROM chat_shares WHERE id = $1",
    )
    .bind(share_id)
    .fetch_optional(scoped.tx().as_mut())
    .await?;
    scoped.commit().await?;
    Ok(row)
}

pub(super) async fn owned_export(
    db: &Db,
    authed: &AuthedUser,
    session_id: Uuid,
) -> Result<Option<Uuid>> {
    let mut scoped = db.scope(authed).await?;
    let export_id: Option<Uuid> = sqlx::query_scalar(
        "SELECT export_id FROM chat_shares WHERE session_id = $1 AND owner_user_id = $2",
    )
    .bind(session_id)
    .bind(authed.user().as_uuid())
    .fetch_optional(scoped.tx().as_mut())
    .await?;
    scoped.commit().await?;
    Ok(export_id)
}

pub(super) async fn owned_exports(db: &Db, authed: &AuthedUser) -> Result<Vec<Uuid>> {
    let mut scoped = db.scope(authed).await?;
    let export_ids: Vec<Uuid> = sqlx::query_scalar(
        "SELECT export_id FROM chat_shares WHERE owner_user_id = $1 ORDER BY created_at, id",
    )
    .bind(authed.user().as_uuid())
    .fetch_all(scoped.tx().as_mut())
    .await?;
    scoped.commit().await?;
    Ok(export_ids)
}

pub(super) async fn session_has_share(
    db: &Db,
    tenant: TenantId,
    owner: UserId,
    session_id: Uuid,
) -> Result<bool> {
    let mut owner_scoped = db.scope_raw(tenant, owner).await?;
    let shared: Option<Uuid> = sqlx::query_scalar(
        "SELECT export_id FROM chat_shares WHERE session_id = $1 AND owner_user_id = $2",
    )
    .bind(session_id)
    .bind(owner.as_uuid())
    .fetch_optional(owner_scoped.tx().as_mut())
    .await?;
    owner_scoped.commit().await?;
    Ok(shared.is_some())
}

pub(super) async fn delete_owned(db: &Db, authed: &AuthedUser, export_id: Uuid) -> Result<()> {
    let mut scoped = db.scope(authed).await?;
    sqlx::query("DELETE FROM chat_shares WHERE export_id = $1 AND owner_user_id = $2")
        .bind(export_id)
        .bind(authed.user().as_uuid())
        .execute(scoped.tx().as_mut())
        .await?;
    scoped.commit().await?;
    Ok(())
}

pub(super) async fn release_owned(
    db: &Db,
    authed: &AuthedUser,
    export_id: Uuid,
    audit: Option<(&AuditOutbox, &AuditRecord)>,
) -> Result<()> {
    let mut scoped = db.scope(authed).await?;
    sqlx::query("DELETE FROM chat_shares WHERE export_id = $1 AND owner_user_id = $2")
        .bind(export_id)
        .bind(authed.user().as_uuid())
        .execute(scoped.tx().as_mut())
        .await?;
    if let Some((outbox, record)) = audit {
        outbox.stage_in(&mut scoped, record).await?;
    }
    scoped.commit().await?;
    if let Some((outbox, _)) = audit {
        outbox.wake();
    }
    Ok(())
}

pub(super) async fn mark_revoked(db: &Db, authed: &AuthedUser, export_id: Uuid) -> Result<()> {
    let mut scoped = db.scope(authed).await?;
    sqlx::query(
        "UPDATE chat_shares SET revoked_at = coalesce(revoked_at, now())
         WHERE export_id = $1 AND owner_user_id = $2",
    )
    .bind(export_id)
    .bind(authed.user().as_uuid())
    .execute(scoped.tx().as_mut())
    .await?;
    scoped.commit().await?;
    Ok(())
}

pub(super) async fn read_shared_title(
    db: &Db,
    tenant: TenantId,
    owner: UserId,
    share: &ShareRow,
) -> Result<Option<SharedTitle>> {
    let mut owner_scoped = db.scope_raw(tenant, owner).await?;
    let session: Option<(Vec<u8>, Vec<u8>)> =
        sqlx::query_as("SELECT title_ct, title_nonce FROM chat_sessions WHERE id = $1")
            .bind(share.session_id)
            .fetch_optional(owner_scoped.tx().as_mut())
            .await?;
    owner_scoped.commit().await?;
    Ok(session.map(|(title_ct, title_nonce)| SharedTitle {
        title_ct,
        title_nonce,
    }))
}

pub(super) async fn read_frozen_page(
    db: &Db,
    tenant: TenantId,
    owner: UserId,
    share: &ShareRow,
    window: TranscriptWindow,
) -> Result<Option<Vec<TranscriptRow>>> {
    let mut owner_scoped = db.scope_raw(tenant, owner).await?;
    let session: Option<(Uuid,)> = sqlx::query_as("SELECT id FROM chat_sessions WHERE id = $1")
        .bind(share.session_id)
        .fetch_optional(owner_scoped.tx().as_mut())
        .await?;
    if session.is_none() {
        owner_scoped.rollback().await?;
        return Ok(None);
    }
    let rows: Vec<TranscriptRow> = match share.leaf_message_id {
        Some(leaf) => {
            sqlx::query_as(
                "WITH RECURSIVE path AS (
                     SELECT id, parent_id, role, content_ct, content_nonce, created_at
                     FROM chat_messages WHERE id = $1 AND session_id = $2
                     UNION ALL
                     SELECT m.id, m.parent_id, m.role, m.content_ct, m.content_nonce, m.created_at
                     FROM chat_messages m JOIN path p ON m.id = p.parent_id
                     WHERE m.session_id = $2
                 )
                 SELECT id, role, content_ct, content_nonce, created_at FROM path
                 WHERE $3::timestamptz IS NULL OR (created_at, id) < ($3, $4)
                 ORDER BY created_at DESC, id DESC
                 LIMIT $5",
            )
            .bind(leaf)
            .bind(share.session_id)
            .bind(window.before.map(|cursor| cursor.at))
            .bind(window.before.map(|cursor| cursor.id))
            .bind(window.take)
            .fetch_all(owner_scoped.tx().as_mut())
            .await?
        }
        None => Vec::new(),
    };
    owner_scoped.commit().await?;
    Ok(Some(rows))
}
