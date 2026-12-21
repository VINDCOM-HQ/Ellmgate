use std::collections::HashMap;
use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, Query, State};
use ellmgate_gateway_api::common::Page;
use ellmgate_gateway_api::sessions::{
    AttachmentView, MessageListQuery, MessageRole, MessageView, ToolEventStatus, ToolEventView,
};
use uuid::Uuid;

use crate::auth::AuthedUser;
use crate::crypto::RootKek;
use crate::db::Db;
use crate::error::{GatewayError, Result};
use crate::routes::house_reply::{Cursor, page_of, page_size};
use crate::sealed_read;

#[derive(Debug, Clone, Copy, Default)]
struct MessageWindow {
    include_persona_names: bool,
    before: Option<Cursor>,
    take: Option<i64>,
}

pub async fn list_messages(
    authed: AuthedUser,
    State(db): State<Db>,
    State(kek): State<Arc<RootKek>>,
    Path(session_id): Path<Uuid>,
    Query(query): Query<MessageListQuery>,
) -> Result<Json<Page<MessageView>>> {
    let size = page_size(query.page_size())?;
    let window = MessageWindow {
        include_persona_names: query.include_persona_names,
        before: Cursor::parse(query.cursor.as_deref())?,
        take: Some(i64::from(size) + 1),
    };
    let scoped = db.scope(&authed).await?;
    let messages = read_session_messages(
        scoped,
        &kek,
        authed.tenant(),
        authed.user(),
        session_id,
        window,
    )
    .await?;
    let newest_first = page_of(
        messages,
        size,
        |message| Cursor {
            at: message.created_at,
            id: message.id,
        },
        |message| message,
    );
    Ok(Json(Page::new(
        newest_first.data.into_iter().rev().collect(),
        newest_first.next_cursor,
    )))
}

pub async fn load_session_messages(
    db: &Db,
    kek: &Arc<RootKek>,
    tenant: crate::ids::TenantId,
    user: crate::ids::UserId,
    session_id: Uuid,
) -> Result<Vec<MessageView>> {
    let scoped = db.scope_raw(tenant, user).await?;
    let newest_first = read_session_messages(
        scoped,
        kek,
        tenant,
        user,
        session_id,
        MessageWindow::default(),
    )
    .await?;
    Ok(newest_first.into_iter().rev().collect())
}

async fn read_session_messages(
    mut scoped: crate::db::ScopedDb<'_>,
    kek: &Arc<RootKek>,
    tenant: crate::ids::TenantId,
    user: crate::ids::UserId,
    session_id: Uuid,
    window: MessageWindow,
) -> Result<Vec<MessageView>> {
    let owns: Option<(Uuid,)> = sqlx::query_as("SELECT id FROM chat_sessions WHERE id = $1")
        .bind(session_id)
        .fetch_optional(scoped.tx().as_mut())
        .await?;
    if owns.is_none() {
        scoped.rollback().await?;
        return Err(GatewayError::NotFound);
    }

    let rows = sqlx::query_as::<_, MessageRow>(
        "SELECT m.id, m.parent_id, m.role, m.content_ct, m.content_nonce, m.model_id, m.provider_id,
                m.tokens_prompt, m.tokens_completion, m.created_at,
                COALESCE(CASE WHEN $5 THEN m.turn_parameters_ct END, u.turn_parameters_ct) AS turn_parameters_ct,
                COALESCE(CASE WHEN $5 THEN m.turn_parameters_nonce END, u.turn_parameters_nonce) AS turn_parameters_nonce
         FROM chat_messages m
         LEFT JOIN chat_messages u ON $5 AND m.turn_parameters_ct IS NULL AND m.role = 'assistant'
             AND u.session_id = m.session_id AND u.role = 'user' AND u.id = m.parent_id
         WHERE m.session_id = $1
           AND ($2::timestamptz IS NULL OR (m.created_at, m.id) < ($2, $3))
         ORDER BY m.created_at DESC, m.id DESC
         LIMIT $4",
    )
    .bind(session_id)
    .bind(window.before.map(|cursor| cursor.at))
    .bind(window.before.map(|cursor| cursor.id))
    .bind(window.take)
    .bind(window.include_persona_names)
    .fetch_all(scoped.tx().as_mut())
    .await?;
    let message_ids: Vec<Uuid> = rows.iter().map(|row| row.id).collect();

    let attachment_rows = sqlx::query_as::<_, AttachmentRow>(
        "SELECT a.id, a.message_id, a.filename_ct, a.filename_nonce, a.mime, a.size_bytes
         FROM chat_message_attachments a
         JOIN chat_messages m ON m.id = a.message_id
         WHERE m.session_id = $1 AND a.message_id = ANY($2)
         ORDER BY a.created_at ASC",
    )
    .bind(session_id)
    .bind(&message_ids)
    .fetch_all(scoped.tx().as_mut())
    .await?;

    let tool_event_rows = sqlx::query_as::<_, ToolEventRow>(
        "SELECT id, user_message_id, tool_call_id, tool_name, subagent_type,
                description_ct, description_nonce, prompt_ct, prompt_nonce,
                content_ct, content_nonce, status, created_at
         FROM chat_message_tool_events
         WHERE session_id = $1 AND user_message_id = ANY($2)
         ORDER BY created_at ASC",
    )
    .bind(session_id)
    .bind(&message_ids)
    .fetch_all(scoped.tx().as_mut())
    .await?;
    scoped.commit().await?;

    let mut attachments_by_message: HashMap<Uuid, Vec<AttachmentView>> = HashMap::new();
    for a in attachment_rows {
        let filename = sealed_read::open_attachment_filename(
            kek,
            tenant,
            user,
            a.id,
            a.filename_ct,
            &a.filename_nonce,
        );
        attachments_by_message
            .entry(a.message_id)
            .or_default()
            .push(AttachmentView {
                id: a.id,
                filename: filename.text,
                mime: a.mime,
                size_bytes: a.size_bytes,
                sealed_content_unavailable: !filename.available,
            });
    }

    let mut tool_events_by_message: HashMap<Uuid, Vec<ToolEventView>> = HashMap::new();
    for event in tool_event_rows {
        let content = sealed_read::open_tool_event_content(
            kek,
            tenant,
            user,
            event.id,
            event.content_ct,
            &event.content_nonce,
        );
        let description = sealed_read::open_tool_event_description(
            kek,
            tenant,
            user,
            event.id,
            event.description_ct,
            event.description_nonce,
        );
        let prompt = sealed_read::open_tool_event_prompt(
            kek,
            tenant,
            user,
            event.id,
            event.prompt_ct,
            event.prompt_nonce,
        );
        let unavailable = !content.available || !description.available || !prompt.available;
        tool_events_by_message
            .entry(event.user_message_id)
            .or_default()
            .push(ToolEventView {
                id: event.id,
                tool_call_id: event.tool_call_id,
                tool_name: event.tool_name,
                subagent_type: event.subagent_type,
                description: if description.text.is_empty() {
                    None
                } else {
                    Some(description.text)
                },
                prompt: if prompt.text.is_empty() {
                    None
                } else {
                    Some(prompt.text)
                },
                content: content.text,
                status: ToolEventStatus::parse(&event.status).ok_or_else(|| {
                    GatewayError::Internal(anyhow::anyhow!(
                        "stored tool event status is not recognised"
                    ))
                })?,
                created_at: event.created_at,
                sealed_content_unavailable: unavailable,
            });
    }

    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        let content = sealed_read::open_message_content(
            kek,
            tenant,
            user,
            row.id,
            row.content_ct,
            &row.content_nonce,
        );
        let persona_name = row
            .turn_parameters_ct
            .zip(row.turn_parameters_nonce)
            .and_then(|(ct, nonce)| {
                super::chat::turn_replay::stored_persona_name(kek, tenant, user, &ct, &nonce)
            });
        out.push(MessageView {
            persona_name,
            id: row.id,
            parent_id: row.parent_id,
            role: MessageRole::parse(&row.role).ok_or_else(|| {
                GatewayError::Internal(anyhow::anyhow!("stored message role is not recognised"))
            })?,
            content: content.text,
            model_id: row.model_id,
            provider_id: row.provider_id,
            tokens_prompt: row.tokens_prompt,
            tokens_completion: row.tokens_completion,
            created_at: row.created_at,
            sealed_content_unavailable: !content.available,
            attachments: attachments_by_message.remove(&row.id).unwrap_or_default(),
            tool_events: tool_events_by_message.remove(&row.id).unwrap_or_default(),
        });
    }
    Ok(out)
}

#[derive(sqlx::FromRow)]
struct ToolEventRow {
    id: Uuid,
    user_message_id: Uuid,
    tool_call_id: String,
    tool_name: String,
    subagent_type: Option<String>,
    description_ct: Option<Vec<u8>>,
    description_nonce: Option<Vec<u8>>,
    prompt_ct: Option<Vec<u8>>,
    prompt_nonce: Option<Vec<u8>>,
    content_ct: Vec<u8>,
    content_nonce: Vec<u8>,
    status: String,
    created_at: chrono::DateTime<chrono::Utc>,
}

#[derive(sqlx::FromRow)]
struct AttachmentRow {
    id: Uuid,
    message_id: Uuid,
    filename_ct: Vec<u8>,
    filename_nonce: Vec<u8>,
    mime: String,
    size_bytes: i64,
}

#[derive(sqlx::FromRow)]
struct MessageRow {
    turn_parameters_ct: Option<Vec<u8>>,
    turn_parameters_nonce: Option<Vec<u8>>,
    id: Uuid,
    parent_id: Option<Uuid>,
    role: String,
    content_ct: Vec<u8>,
    content_nonce: Vec<u8>,
    model_id: Option<String>,
    provider_id: Option<String>,
    tokens_prompt: i32,
    tokens_completion: i32,
    created_at: chrono::DateTime<chrono::Utc>,
}

#[cfg(test)]
#[path = "session_messages_db_tests.rs"]
mod db_tests;
