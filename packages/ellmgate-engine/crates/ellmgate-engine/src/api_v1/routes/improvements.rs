use axum::extract::{Path, State};
use axum::http::HeaderMap;
use axum::response::Response;
use ellmgate_engine_api::message::SendMessageRequest;

use super::outcome::session_in_workspace;
use crate::AppState;
use crate::api_errors::{ApiError, ApiResult, ErrorCode};
use crate::api_v1::extract::{V1Json, Workspace};

fn requested_agent(directory: &str, request: &SendMessageRequest) -> String {
    crate::agent_controls::requested_or_default(directory, request.agent.as_deref(), None)
}

pub(crate) async fn start_improvement(
    State(state): State<AppState>,
    workspace: Workspace,
    headers: HeaderMap,
    Path(session_id): Path<String>,
    V1Json(request): V1Json<SendMessageRequest>,
) -> ApiResult<Response> {
    session_in_workspace(&state, &workspace, &session_id)?;
    let agent = requested_agent(workspace.as_str(), &request);
    crate::improvement::available_for(&state, workspace.as_str(), &session_id, &agent)
        .map_err(|_| ApiError::new(ErrorCode::ImprovementUnavailable))?;
    let message_id = request
        .message_id
        .clone()
        .unwrap_or_else(|| crate::id_mint::mint_string(crate::id_mint::EidKind::Message));
    crate::improvement::registry::request(&session_id, &message_id);
    let request = SendMessageRequest {
        message_id: Some(message_id.clone()),
        ..request
    };
    let started = super::turns::start_turn(
        State(state),
        workspace,
        headers,
        Path(session_id.clone()),
        V1Json(request),
    )
    .await;
    if started.is_err() {
        crate::improvement::registry::withdraw(&session_id, &message_id);
    }
    started
}
