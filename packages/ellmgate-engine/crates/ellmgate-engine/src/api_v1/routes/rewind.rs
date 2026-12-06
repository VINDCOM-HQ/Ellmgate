use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use ellmgate_engine_api::session::{AgentSession, RewindPreview, RewindRequest};
use serde_json::{Map, Value, json};

use super::outcome::{body_of, forwarded, known_id, outcome, session_in_workspace};
use crate::AppState;
use crate::api_errors::ApiResult;
use crate::api_v1::body::{Body, data_body};
use crate::api_v1::extract::{V1Json, Workspace};
use crate::api_v1::map::input::insert_some;
use crate::api_v1::map::session as map;

fn rewind_target(request: &RewindRequest) -> ApiResult<()> {
    known_id(
        Some(&request.message_id),
        crate::ids::IdKind::Message,
        "messageId",
    )?;
    known_id(
        request.block_id.as_deref(),
        crate::ids::IdKind::Part,
        "blockId",
    )
}

fn rewind_input(request: &RewindRequest) -> Value {
    let mut input = Map::new();
    input.insert("messageId".into(), json!(request.message_id));
    insert_some(
        &mut input,
        "partId",
        request.block_id.clone().map(Value::from),
    );
    Value::Object(input)
}

pub(crate) async fn rewind_session(
    State(state): State<AppState>,
    workspace: Workspace,
    headers: HeaderMap,
    Path(session_id): Path<String>,
    V1Json(request): V1Json<RewindRequest>,
) -> ApiResult<Body<AgentSession>> {
    session_in_workspace(&state, &workspace, &session_id)?;
    rewind_target(&request)?;
    let body = body_of(&rewind_input(&request))?;
    let response = crate::session::session_revert(
        State(state),
        Path(session_id),
        forwarded(&headers, workspace.as_str()),
        body,
    )
    .await;
    Ok(data_body(map::session(&outcome(response).await?)))
}

pub(crate) async fn preview_rewind(
    State(state): State<AppState>,
    workspace: Workspace,
    headers: HeaderMap,
    Path(session_id): Path<String>,
    V1Json(request): V1Json<RewindRequest>,
) -> ApiResult<Body<RewindPreview>> {
    session_in_workspace(&state, &workspace, &session_id)?;
    rewind_target(&request)?;
    let body = body_of(&rewind_input(&request))?;
    let response = crate::session::session_revert_preview(
        State(state),
        Path(session_id),
        forwarded(&headers, workspace.as_str()),
        body,
    )
    .await;
    let preview = outcome(response).await?;
    Ok(data_body(RewindPreview {
        message_count: preview
            .get("messageCount")
            .and_then(Value::as_u64)
            .unwrap_or(0),
        file_count: preview
            .get("fileCount")
            .and_then(Value::as_u64)
            .unwrap_or(0),
        changes: map::file_changes(preview.get("diffs")),
        tracked: preview
            .get("tracked")
            .and_then(Value::as_bool)
            .unwrap_or(false),
    }))
}

pub(crate) async fn undo_rewind(
    State(state): State<AppState>,
    workspace: Workspace,
    headers: HeaderMap,
    Path(session_id): Path<String>,
) -> ApiResult<StatusCode> {
    session_in_workspace(&state, &workspace, &session_id)?;
    let response = crate::session::session_unrevert(
        State(state),
        Path(session_id),
        forwarded(&headers, workspace.as_str()),
    )
    .await;
    outcome(response).await?;
    Ok(StatusCode::NO_CONTENT)
}
