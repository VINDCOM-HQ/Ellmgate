use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use ellmgate_engine_api::Page;
use ellmgate_engine_api::block::MessageBlock;
use ellmgate_engine_api::message::SessionMessage;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::AppState;
use crate::api_errors::{ApiError, ApiResult};
use crate::api_v1::body::{Body, data_body};
use crate::api_v1::extract::{V1Json, V1Query, Workspace};
use crate::api_v1::map::{block, block_record, message};
use crate::api_v1::page_size::PageSize;
use crate::part_scope::PartRef;
use crate::session::{OlderCursor, page_newest_first};

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct MessageQuery {
    cursor: Option<String>,
    limit: Option<usize>,
}

fn session_in_workspace(
    state: &AppState,
    workspace: &Workspace,
    session_id: &str,
) -> ApiResult<()> {
    state.storage.repository()?;
    crate::session::session_record(state, workspace.as_str(), session_id)
        .map(|_| ())
        .ok_or_else(|| ApiError::not_found("session"))
}

const MESSAGE_PAGE: PageSize = PageSize::new(100, 500);

pub(crate) async fn list_messages(
    State(state): State<AppState>,
    workspace: Workspace,
    Path(session_id): Path<String>,
    V1Query(query): V1Query<MessageQuery>,
) -> ApiResult<Json<Page<SessionMessage>>> {
    session_in_workspace(&state, &workspace, &session_id)?;
    let repository = state.storage.repository()?;
    let transcript = repository.transcript(&workspace.project(), &session_id)?;
    let cursor = OlderCursor::decode(query.cursor.as_deref())?;
    let limit = MESSAGE_PAGE.of(query.limit)?;
    let (items, next) = page_newest_first(transcript, cursor, limit);
    Ok(Json(Page {
        data: items.iter().map(message::with_blocks).collect(),
        next_cursor: next,
    }))
}

pub(crate) async fn get_message(
    State(state): State<AppState>,
    workspace: Workspace,
    Path((session_id, message_id)): Path<(String, String)>,
) -> ApiResult<Body<SessionMessage>> {
    let repository = state.storage.repository()?;
    let project = workspace.project();
    let info = repository
        .message(&project, &session_id, &message_id)?
        .ok_or_else(|| ApiError::not_found("message"))?;
    let parts = repository.parts(&project, &message_id)?;
    Ok(data_body(message::with_blocks(
        &json!({ "info": info, "parts": parts }),
    )))
}

fn header_of(block: &MessageBlock) -> Option<(&str, &str, &str)> {
    let value = match block {
        MessageBlock::Text(inner) => (&inner.id, &inner.session_id, &inner.message_id),
        MessageBlock::Reasoning(inner) => (&inner.id, &inner.session_id, &inner.message_id),
        MessageBlock::Attachment(inner) => (&inner.id, &inner.session_id, &inner.message_id),
        MessageBlock::ToolCall(inner) => (&inner.id, &inner.session_id, &inner.message_id),
        MessageBlock::StepStarted(inner) => (&inner.id, &inner.session_id, &inner.message_id),
        MessageBlock::StepFinished(inner) => (&inner.id, &inner.session_id, &inner.message_id),
        MessageBlock::WorkspaceSnapshot(inner) => (&inner.id, &inner.session_id, &inner.message_id),
        MessageBlock::FileChanges(inner) => (&inner.id, &inner.session_id, &inner.message_id),
        MessageBlock::AgentMention(inner) => (&inner.id, &inner.session_id, &inner.message_id),
        MessageBlock::Delegation(inner) => (&inner.id, &inner.session_id, &inner.message_id),
        MessageBlock::RetryAttempt(_)
        | MessageBlock::ContextCompaction(_)
        | MessageBlock::Unsupported(_) => return None,
    };
    Some((value.0.as_str(), value.1.as_str(), value.2.as_str()))
}

pub(crate) async fn replace_message_block(
    State(state): State<AppState>,
    workspace: Workspace,
    Path((session_id, message_id, block_id)): Path<(String, String, String)>,
    V1Json(replacement): V1Json<Value>,
) -> ApiResult<Body<MessageBlock>> {
    let decoded = MessageBlock::from_value(replacement)
        .map_err(|error| ApiError::invalid_request("body", &error.to_string()))?;
    let (id, session, message) = header_of(&decoded)
        .ok_or_else(|| ApiError::invalid_request("type", "This block type cannot be replaced"))?;
    let target = PartRef {
        session_id: &session_id,
        message_id: &message_id,
        part_id: &block_id,
    };
    let record = block_record::block_record(&decoded)
        .ok_or_else(|| ApiError::invalid_request("type", "This block type cannot be replaced"))?;
    let matches_path = id == block_id && session == session_id && message == message_id;
    if !matches_path
        || !crate::part_scope::part_belongs_to(&state.storage, workspace.as_str(), target, &record)
    {
        return Err(ApiError::not_found("block"));
    }
    crate::session::update_part(&state, workspace.as_str(), &record, None);
    let stored =
        crate::session::stored_part(&state, workspace.as_str(), &block_id).unwrap_or(record);
    Ok(data_body(block::block(&stored)))
}

pub(crate) async fn delete_message_block(
    State(state): State<AppState>,
    workspace: Workspace,
    Path((session_id, message_id, block_id)): Path<(String, String, String)>,
) -> ApiResult<StatusCode> {
    let target = PartRef {
        session_id: &session_id,
        message_id: &message_id,
        part_id: &block_id,
    };
    if !crate::part_scope::stored_part_belongs_to(&state.storage, workspace.as_str(), target) {
        return Err(ApiError::not_found("block"));
    }
    crate::session::remove_part(&state, workspace.as_str(), &message_id, &block_id);
    crate::event_hub::publish(
        workspace.as_str(),
        crate::event_kind::EventKind::MessageBlockDeleted,
        json!({ "sessionId": session_id, "messageId": message_id, "partId": block_id }),
    );
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
#[path = "messages_tests.rs"]
mod tests;
