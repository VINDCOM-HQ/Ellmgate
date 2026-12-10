use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::Response;
use ellmgate_engine_api::common::Page;
use ellmgate_engine_api::session::{Checkpoint, CreateCheckpointRequest};
use serde_json::{Value, json};

use crate::AppState;
use crate::api_errors::{ApiError, ApiResult, ErrorCode};
use crate::api_v1::body::created;
use crate::api_v1::extract::{V1Json, V1Query, Workspace};
use crate::api_v1::map::session as map;
use crate::id_mint::{EidKind, mint_string};
use crate::project;

fn is_valid(item: &Value) -> bool {
    let has_str = |key: &str| item.get(key).and_then(Value::as_str).is_some();
    has_str("id")
        && has_str("sessionId")
        && has_str("hash")
        && has_str("messageId")
        && has_str("name")
        && item
            .get("time")
            .and_then(|time| time.get("created"))
            .and_then(Value::as_i64)
            .is_some()
}

fn load(state: &AppState, directory: &str, session_id: &str) -> Vec<Value> {
    crate::session::repository(&state.storage, "read_checkpoint")
        .and_then(|repository| {
            repository
                .checkpoints(&crate::store::workspace_of(directory), session_id)
                .ok()
        })
        .unwrap_or_default()
        .into_iter()
        .filter(is_valid)
        .collect()
}

enum CreateFailure {
    NothingToCapture,
    NotStored,
}

impl CreateFailure {
    fn into_error(self) -> ApiError {
        match self {
            Self::NothingToCapture => ApiError::new(ErrorCode::CheckpointUnavailable),
            Self::NotStored => ApiError::new(ErrorCode::InternalError),
        }
    }
}

fn create(
    state: &AppState,
    directory: &str,
    session_id: &str,
    message_id: &str,
    name: &str,
) -> Result<Value, CreateFailure> {
    let root =
        crate::tree_capture::root_for(&state.storage).ok_or(CreateFailure::NothingToCapture)?;
    let worktree = project::worktree(directory);
    let hash = crate::tree_capture::capture(&root, &worktree, directory)
        .ok_or(CreateFailure::NothingToCapture)?;
    let checkpoint = json!({
        "id": mint_string(EidKind::Checkpoint),
        "sessionId": session_id,
        "hash": hash,
        "messageId": message_id,
        "name": name,
        "time": { "created": crate::clock::now_ms() },
    });
    let repository = crate::session::repository(&state.storage, "write_checkpoint")
        .ok_or(CreateFailure::NotStored)?;
    repository
        .add_checkpoint(&crate::store::workspace_of(directory), &checkpoint)
        .inspect_err(|error| crate::session::warn_store("write_checkpoint", error))
        .map_err(|_| CreateFailure::NotStored)?;
    Ok(checkpoint)
}

fn restore(state: &AppState, directory: &str, session_id: &str, checkpoint_id: &str) -> bool {
    let checkpoints = load(state, directory, session_id);
    let Some(hash) = checkpoints
        .iter()
        .find(|item| item.get("id").and_then(Value::as_str) == Some(checkpoint_id))
        .and_then(|checkpoint| checkpoint.get("hash").and_then(Value::as_str))
    else {
        return false;
    };
    let Some(root) = crate::tree_capture::root_for(&state.storage) else {
        return false;
    };
    let worktree = project::worktree(directory);
    crate::tree_capture::restore(&root, &worktree, directory, hash);
    true
}

fn remove(state: &AppState, directory: &str, session_id: &str, checkpoint_id: &str) -> bool {
    let owned = load(state, directory, session_id)
        .iter()
        .any(|item| item.get("id").and_then(Value::as_str) == Some(checkpoint_id));
    owned
        && crate::session::repository(&state.storage, "delete_checkpoint")
            .and_then(|repository| {
                repository
                    .remove_checkpoint(&crate::store::workspace_of(directory), checkpoint_id)
                    .ok()
            })
            .unwrap_or(false)
}

fn session_exists(state: &AppState, directory: &str, session_id: &str) -> ApiResult<()> {
    state.storage.repository()?;
    crate::session::session_record(state, directory, session_id)
        .map(|_| ())
        .ok_or_else(|| ApiError::not_found("session"))
}

pub(crate) async fn list_checkpoints(
    State(state): State<AppState>,
    workspace: Workspace,
    Path(session_id): Path<String>,
    V1Query(query): V1Query<crate::session::PageQuery>,
) -> ApiResult<axum::Json<Page<Checkpoint>>> {
    let (cursor, limit) = query.resolve()?;
    session_exists(&state, workspace.as_str(), &session_id)?;
    let checkpoints = load(&state, workspace.as_str(), &session_id);
    let (items, next_cursor) = crate::session::page(checkpoints, cursor, limit);
    Ok(axum::Json(Page {
        data: items.iter().map(map::checkpoint).collect(),
        next_cursor,
    }))
}

pub(crate) async fn create_checkpoint(
    State(state): State<AppState>,
    workspace: Workspace,
    Path(session_id): Path<String>,
    V1Json(request): V1Json<CreateCheckpointRequest>,
) -> ApiResult<Response> {
    crate::ids::require(
        &request.message_id,
        crate::ids::IdKind::Message,
        "messageId",
    )?;
    session_exists(&state, workspace.as_str(), &session_id)?;
    crate::snapshot_queue::settle_directory(&state, workspace.as_str()).await;
    let directory = workspace.0;
    let owner = session_id.clone();
    let checkpoint = crate::blocking::spawn_blocking(move || {
        create(
            &state,
            &directory,
            &owner,
            &request.message_id,
            &request.name,
        )
    })
    .await
    .map_err(|_| ApiError::new(ErrorCode::InternalError))?
    .map_err(CreateFailure::into_error)?;
    let mapped = map::checkpoint(&checkpoint);
    let id = mapped.id.clone();
    Ok(created(
        &["sessions", session_id.as_str(), "checkpoints", id.as_str()],
        mapped,
    ))
}

pub(crate) async fn restore_checkpoint(
    State(state): State<AppState>,
    workspace: Workspace,
    Path((session_id, checkpoint_id)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    session_exists(&state, workspace.as_str(), &session_id)?;
    crate::snapshot_queue::settle_directory(&state, workspace.as_str()).await;
    let directory = workspace.0;
    let restored = crate::blocking::spawn_blocking(move || {
        restore(&state, &directory, &session_id, &checkpoint_id)
    })
    .await
    .unwrap_or(false);
    if restored {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(ApiError::not_found("checkpoint"))
    }
}

pub(crate) async fn delete_checkpoint(
    State(state): State<AppState>,
    workspace: Workspace,
    Path((session_id, checkpoint_id)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    if remove(&state, workspace.as_str(), &session_id, &checkpoint_id) {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(ApiError::not_found("checkpoint"))
    }
}

#[cfg(test)]
#[path = "checkpoint_tests.rs"]
mod tests;
