use std::sync::Arc;

use chrono::Utc;
pub use ellmgate_gateway_api::sealed_content::{
    SealedContentPurgeResult, SealedContentReport, SealedContentSessionStatus,
};
use uuid::Uuid;

use crate::crypto::RootKek;
use crate::db::Db;
use crate::error::{GatewayError, Result};
use crate::ids::{TenantId, UserId};
use crate::sealed_read;

const MAX_REPORT_SESSION_IDS: usize = 50;
const SCAN_SESSION_LIMIT: i64 = 500;

pub async fn scan_user_sealed_content(
    db: &Db,
    kek: &Arc<RootKek>,
    tenant: TenantId,
    user: UserId,
) -> Result<SealedContentReport> {
    let mut scoped = db.scope_raw(tenant, user).await?;

    let session_rows = sqlx::query_as::<_, SessionScanRow>(
        "SELECT id, title_ct, title_nonce, tags_ct, tags_nonce
         FROM chat_sessions
         ORDER BY updated_at DESC
         LIMIT $1",
    )
    .bind(SCAN_SESSION_LIMIT)
    .fetch_all(scoped.tx().as_mut())
    .await?;

    let folder_rows = sqlx::query_as::<_, FolderScanRow>(
        "SELECT id, name_ct, name_nonce FROM chat_folders ORDER BY created_at ASC",
    )
    .fetch_all(scoped.tx().as_mut())
    .await?;

    let message_rows = sqlx::query_as::<_, MessageScanRow>(
        "SELECT m.id, m.session_id, m.content_ct, m.content_nonce
         FROM chat_messages m
         JOIN chat_sessions s ON s.id = m.session_id
         ORDER BY m.created_at ASC",
    )
    .fetch_all(scoped.tx().as_mut())
    .await?;

    let attachment_rows = sqlx::query_as::<_, AttachmentScanRow>(
        "SELECT a.id, m.session_id, a.filename_ct, a.filename_nonce
         FROM chat_message_attachments a
         JOIN chat_messages m ON m.id = a.message_id
         JOIN chat_sessions s ON s.id = m.session_id
         ORDER BY a.created_at ASC",
    )
    .fetch_all(scoped.tx().as_mut())
    .await?;

    scoped.commit().await?;

    build_report(
        kek,
        tenant,
        user,
        session_rows,
        folder_rows,
        message_rows,
        attachment_rows,
    )
}

fn build_report(
    kek: &Arc<RootKek>,
    tenant: TenantId,
    user: UserId,
    session_rows: Vec<SessionScanRow>,
    folder_rows: Vec<FolderScanRow>,
    message_rows: Vec<MessageScanRow>,
    attachment_rows: Vec<AttachmentScanRow>,
) -> Result<SealedContentReport> {
    let mut messages_unavailable = 0u32;
    let mut attachments_unavailable = 0u32;
    let mut per_session_messages: std::collections::HashMap<Uuid, u32> =
        std::collections::HashMap::new();
    let mut per_session_attachments: std::collections::HashMap<Uuid, u32> =
        std::collections::HashMap::new();

    for row in message_rows {
        let content = sealed_read::open_message_content(
            kek,
            tenant,
            user,
            row.id,
            row.content_ct,
            &row.content_nonce,
        );
        if !content.available {
            messages_unavailable += 1;
            *per_session_messages.entry(row.session_id).or_insert(0) += 1;
        }
    }

    for row in attachment_rows {
        let filename = sealed_read::open_attachment_filename(
            kek,
            tenant,
            user,
            row.id,
            row.filename_ct,
            &row.filename_nonce,
        );
        if !filename.available {
            attachments_unavailable += 1;
            *per_session_attachments.entry(row.session_id).or_insert(0) += 1;
        }
    }

    let mut sessions = Vec::with_capacity(session_rows.len());
    for row in session_rows {
        let title = sealed_read::open_session_title(
            kek,
            tenant,
            user,
            row.id,
            row.title_ct,
            &row.title_nonce,
        );
        let (_tags, tags_available) =
            sealed_read::open_session_tags(kek, tenant, user, row.id, row.tags_ct, row.tags_nonce);
        let status = SealedContentSessionStatus {
            session_id: row.id,
            title_unavailable: !title.available,
            tags_unavailable: !tags_available,
            unavailable_message_count: per_session_messages.get(&row.id).copied().unwrap_or(0),
            unavailable_attachment_count: per_session_attachments
                .get(&row.id)
                .copied()
                .unwrap_or(0),
        };
        sessions.push(status);
    }

    let folders_affected = folder_rows
        .iter()
        .filter(|row| {
            !sealed_read::open_folder_name(
                kek,
                tenant,
                user,
                row.id,
                row.name_ct.clone(),
                &row.name_nonce,
            )
            .available
        })
        .count() as u32;

    let affected: Vec<SealedContentSessionStatus> = sessions
        .iter()
        .filter(|s| s.is_affected())
        .cloned()
        .collect();
    let affected_session_ids: Vec<Uuid> = affected.iter().map(|s| s.session_id).collect();
    let session_ids_truncated = affected_session_ids.len() > MAX_REPORT_SESSION_IDS;
    let affected_session_ids = affected_session_ids
        .into_iter()
        .take(MAX_REPORT_SESSION_IDS)
        .collect();

    Ok(SealedContentReport {
        scanned_at: Utc::now(),
        sessions_scanned: sessions.len() as u32,
        folders_scanned: folder_rows.len() as u32,
        sessions_affected: affected.len() as u32,
        folders_affected,
        messages_unavailable,
        attachments_unavailable,
        affected_session_ids,
        session_ids_truncated,
        sessions: affected,
    })
}

pub async fn purge_unavailable_sessions(
    db: &Db,
    tenant: TenantId,
    user: UserId,
    session_ids: &[Uuid],
) -> Result<SealedContentPurgeResult> {
    if session_ids.is_empty() {
        return Ok(SealedContentPurgeResult {
            sessions_purged: 0,
            purged_session_ids: Vec::new(),
            session_ids_truncated: false,
        });
    }

    let mut scoped = db.scope_raw(tenant, user).await?;
    let mut purged = Vec::new();
    for session_id in session_ids {
        let result = sqlx::query("DELETE FROM chat_sessions WHERE id = $1")
            .bind(session_id)
            .execute(scoped.tx().as_mut())
            .await?;
        if result.rows_affected() > 0 {
            purged.push(*session_id);
        }
    }
    scoped.commit().await?;

    let sessions_purged = purged.len() as u32;
    let session_ids_truncated = purged.len() > MAX_REPORT_SESSION_IDS;
    let purged_session_ids = purged.into_iter().take(MAX_REPORT_SESSION_IDS).collect();

    Ok(SealedContentPurgeResult {
        sessions_purged,
        purged_session_ids,
        session_ids_truncated,
    })
}

pub async fn reseal_session_title(
    db: &Db,
    kek: &Arc<RootKek>,
    tenant: TenantId,
    user: UserId,
    session_id: Uuid,
    title: &str,
) -> Result<()> {
    let trimmed = title.trim();
    if trimmed.is_empty() {
        return Err(GatewayError::BadRequest("title must not be empty".into()));
    }
    if trimmed.chars().count() > 200 {
        return Err(GatewayError::BadRequest(
            "title too long (max 200 chars)".into(),
        ));
    }

    let mut scoped = db.scope_raw(tenant, user).await?;
    let row: Option<SessionScanRow> = sqlx::query_as(
        "SELECT id, title_ct, title_nonce, tags_ct, tags_nonce
         FROM chat_sessions WHERE id = $1",
    )
    .bind(session_id)
    .fetch_optional(scoped.tx().as_mut())
    .await?;

    let Some(row) = row else {
        scoped.rollback().await?;
        return Err(GatewayError::NotFound);
    };

    let existing =
        sealed_read::open_session_title(kek, tenant, user, row.id, row.title_ct, &row.title_nonce);
    if existing.available {
        scoped.rollback().await?;
        return Err(GatewayError::BadRequest(
            "session title is already readable".into(),
        ));
    }

    let sealed = crate::crypto::seal(
        kek,
        tenant,
        user,
        crate::crypto::aad::SESSION_TITLE,
        trimmed.as_bytes(),
    )
    .map_err(GatewayError::Internal)?;

    let updated = sqlx::query(
        "UPDATE chat_sessions SET title_ct = $1, title_nonce = $2, updated_at = now() WHERE id = $3",
    )
    .bind(&sealed.ciphertext)
    .bind(sealed.nonce.to_vec())
    .bind(session_id)
    .execute(scoped.tx().as_mut())
    .await?;
    scoped.commit().await?;

    if updated.rows_affected() == 0 {
        return Err(GatewayError::NotFound);
    }
    Ok(())
}

pub fn affected_session_ids_from_report(report: &SealedContentReport) -> Vec<Uuid> {
    report
        .sessions
        .iter()
        .filter(|s| s.is_affected())
        .map(|s| s.session_id)
        .collect()
}

#[derive(sqlx::FromRow)]
struct SessionScanRow {
    id: Uuid,
    title_ct: Vec<u8>,
    title_nonce: Vec<u8>,
    tags_ct: Option<Vec<u8>>,
    tags_nonce: Option<Vec<u8>>,
}

#[derive(sqlx::FromRow)]
struct FolderScanRow {
    id: Uuid,
    name_ct: Vec<u8>,
    name_nonce: Vec<u8>,
}

#[derive(sqlx::FromRow)]
struct MessageScanRow {
    id: Uuid,
    session_id: Uuid,
    content_ct: Vec<u8>,
    content_nonce: Vec<u8>,
}

#[derive(sqlx::FromRow)]
struct AttachmentScanRow {
    id: Uuid,
    session_id: Uuid,
    filename_ct: Vec<u8>,
    filename_nonce: Vec<u8>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn session_status_affected_when_title_unavailable() {
        let status = SealedContentSessionStatus {
            session_id: Uuid::now_v7(),
            title_unavailable: true,
            tags_unavailable: false,
            unavailable_message_count: 0,
            unavailable_attachment_count: 0,
        };
        assert!(status.is_affected());
    }
}
