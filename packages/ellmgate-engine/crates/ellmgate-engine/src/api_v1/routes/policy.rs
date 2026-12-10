use axum::extract::{Path, State};
use axum::http::StatusCode;
use ellmgate_engine_api::session::BackgroundProcess;

use super::outcome::session_in_workspace;
use crate::AppState;
use crate::api_errors::{ApiError, ApiResult};
use crate::api_v1::body::{Body, data_body};
use crate::api_v1::extract::Workspace;

const MAX_PROCESS_ID_CHARS: usize = 64;

fn valid_process_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= MAX_PROCESS_ID_CHARS
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
}

pub(crate) async fn acknowledge_policy_hold(
    State(state): State<AppState>,
    workspace: Workspace,
    Path(session_id): Path<String>,
) -> ApiResult<StatusCode> {
    session_in_workspace(&state, &workspace, &session_id)?;
    crate::policy_block::acknowledge(&state, workspace.as_str(), &session_id);
    Ok(StatusCode::NO_CONTENT)
}

pub(crate) async fn list_background_processes(
    State(state): State<AppState>,
    workspace: Workspace,
    Path(session_id): Path<String>,
) -> ApiResult<Body<Vec<BackgroundProcess>>> {
    session_in_workspace(&state, &workspace, &session_id)?;
    Ok(data_body(crate::background_processes::list(&session_id)))
}

pub(crate) async fn stop_background_process(
    State(state): State<AppState>,
    workspace: Workspace,
    Path((session_id, process_id)): Path<(String, String)>,
) -> ApiResult<StatusCode> {
    session_in_workspace(&state, &workspace, &session_id)?;
    if valid_process_id(&process_id) && crate::background_processes::stop(&session_id, &process_id)
    {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(ApiError::not_found("background_process"))
    }
}
