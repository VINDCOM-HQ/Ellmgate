use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use axum::response::IntoResponse;
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use ellmgate_gateway_api::common::Instant;
use ellmgate_gateway_api::sessions::{AttachmentView, MessageRole, MessageView};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::crypto::RootKek;
use crate::db::Db;
use crate::error::{GatewayError, Result};
use crate::ids::UserId;
use crate::routes::admin::require_service_token;
use crate::routes::sessions;
use crate::state::{ConsoleToGatewayToken, DeploymentTenant};

pub async fn session_messages(
    State(service_token): State<ConsoleToGatewayToken>,
    State(DeploymentTenant(tenant)): State<DeploymentTenant>,
    State(db): State<Db>,
    State(kek): State<Arc<RootKek>>,
    headers: HeaderMap,
    Path((user_id, session_id)): Path<(Uuid, Uuid)>,
    Query(query): Query<SessionMessagesQuery>,
) -> Result<impl IntoResponse> {
    require_service_token(&headers, &service_token)?;
    let messages =
        sessions::load_session_messages(&db, &kek, tenant, UserId::new(user_id), session_id)
            .await?;
    let page = page_messages(messages, &query, |message| message.id)
        .map_err(|_| GatewayError::BadRequest("the cursor or limit is not valid".into()))?;
    Ok(Json(MessagePage {
        data: page
            .data
            .into_iter()
            .map(ConsoleSessionMessage::from)
            .collect::<Vec<_>>(),
        next_cursor: page.next_cursor,
    }))
}

pub const DEFAULT_LIMIT: u32 = 100;
pub const MAX_LIMIT: u32 = 500;

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SessionMessagesQuery {
    pub cursor: Option<String>,
    pub limit: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MessagePage<T> {
    pub data: Vec<T>,
    pub next_cursor: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PageError {
    Limit,
    Cursor,
}

fn decode_cursor(cursor: &str) -> std::result::Result<Uuid, PageError> {
    let bytes = URL_SAFE_NO_PAD
        .decode(cursor)
        .map_err(|_| PageError::Cursor)?;
    Uuid::from_slice(&bytes).map_err(|_| PageError::Cursor)
}

fn encode_cursor(id: Uuid) -> String {
    URL_SAFE_NO_PAD.encode(id.as_bytes())
}

pub fn page_messages<T>(
    messages: Vec<T>,
    query: &SessionMessagesQuery,
    id_of: impl Fn(&T) -> Uuid,
) -> std::result::Result<MessagePage<T>, PageError> {
    let limit = query.limit.unwrap_or(DEFAULT_LIMIT);
    if !(1..=MAX_LIMIT).contains(&limit) {
        return Err(PageError::Limit);
    }
    let messages: Vec<T> = messages.into_iter().rev().collect();
    let start = match query.cursor.as_deref() {
        None => 0,
        Some(cursor) => {
            let after = decode_cursor(cursor)?;
            messages
                .iter()
                .position(|message| id_of(message) == after)
                .map(|index| index + 1)
                .ok_or(PageError::Cursor)?
        }
    };
    let take = usize::try_from(limit).map_err(|_| PageError::Limit)?;
    let remaining = messages.len().saturating_sub(start);
    let newest_first: Vec<T> = messages.into_iter().skip(start).take(take).collect();
    let next_cursor = if remaining > newest_first.len() {
        newest_first
            .last()
            .map(|message| encode_cursor(id_of(message)))
    } else {
        None
    };
    Ok(MessagePage {
        data: newest_first.into_iter().rev().collect(),
        next_cursor,
    })
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConsoleSessionAttachment {
    pub id: Uuid,
    pub filename: String,
    pub mime: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConsoleSessionMessage {
    pub id: Uuid,
    pub parent_id: Option<Uuid>,
    pub role: MessageRole,
    pub content: String,
    pub model_id: Option<String>,
    pub provider_id: Option<String>,
    pub tokens_prompt: u32,
    pub tokens_completion: u32,
    pub created_at: Instant,
    pub attachments: Vec<ConsoleSessionAttachment>,
}

impl From<AttachmentView> for ConsoleSessionAttachment {
    fn from(view: AttachmentView) -> Self {
        Self {
            id: view.id,
            filename: view.filename,
            mime: view.mime,
            size_bytes: u64::try_from(view.size_bytes).unwrap_or(0),
        }
    }
}

impl From<MessageView> for ConsoleSessionMessage {
    fn from(view: MessageView) -> Self {
        Self {
            id: view.id,
            parent_id: view.parent_id,
            role: view.role,
            content: view.content,
            model_id: view.model_id,
            provider_id: view.provider_id,
            tokens_prompt: u32::try_from(view.tokens_prompt).unwrap_or(0),
            tokens_completion: u32::try_from(view.tokens_completion).unwrap_or(0),
            created_at: view.created_at,
            attachments: view
                .attachments
                .into_iter()
                .map(ConsoleSessionAttachment::from)
                .collect(),
        }
    }
}

#[cfg(test)]
#[path = "observability_admin_tests.rs"]
mod tests;
