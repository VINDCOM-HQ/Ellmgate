use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use ellmgate_engine_api::message::{MessageBlockInput, SendMessageRequest, TurnAccepted};
use ellmgate_engine_api::session::{
    CompactSessionRequest, RunShellCommandRequest, RunSlashCommandRequest, SteerTurnRequest,
    SteerTurnResult,
};
use serde_json::{Map, Value, json};

use super::outcome::{
    body_of, forwarded, known_id, not_on_policy_hold, outcome, proposed_id, session_in_workspace,
};
use crate::AppState;
use crate::api_errors::ApiResult;
use crate::api_v1::body::{Body, data_body};
use crate::api_v1::extract::{V1Json, Workspace};
use crate::api_v1::map::input::{attachment_part, insert_some, model_record, prompt_input};
use crate::ids::IdKind;

fn block_id(block: &MessageBlockInput) -> Option<&str> {
    match block {
        MessageBlockInput::Text(text) => text.id.as_deref(),
        MessageBlockInput::Attachment(file) => file.id.as_deref(),
        MessageBlockInput::AgentMention(agent) => agent.id.as_deref(),
        MessageBlockInput::Delegation(task) => task.id.as_deref(),
    }
}

fn proposed_message(request: &SendMessageRequest) -> ApiResult<()> {
    proposed_id(request.message_id.as_deref(), IdKind::Message, "messageId")?;
    for block in &request.blocks {
        proposed_id(block_id(block), IdKind::Part, "blocks.id")?;
    }
    Ok(())
}

fn message_id(value: &Value) -> String {
    value
        .get("info")
        .unwrap_or(value)
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string()
}

pub(crate) async fn start_turn(
    State(state): State<AppState>,
    workspace: Workspace,
    headers: HeaderMap,
    Path(session_id): Path<String>,
    V1Json(request): V1Json<SendMessageRequest>,
) -> ApiResult<Response> {
    session_in_workspace(&state, &workspace, &session_id)?;
    not_on_policy_hold(&state, &workspace, &session_id)?;
    proposed_message(&request)?;
    let body = body_of(&prompt_input(&request))?;
    let response = crate::prompt::session_prompt_async(
        State(state),
        Path(session_id.clone()),
        forwarded(&headers, workspace.as_str()),
        body,
    )
    .await;
    let accepted = outcome(response).await?;
    Ok(accepted_turn(session_id, &accepted))
}

fn accepted_turn(session_id: String, accepted: &Value) -> Response {
    (
        StatusCode::ACCEPTED,
        data_body(TurnAccepted {
            session_id,
            message_id: message_id(accepted),
        }),
    )
        .into_response()
}

fn steer_input(request: &SteerTurnRequest) -> Value {
    let mut input = Map::new();
    input.insert(
        "parts".into(),
        json!([{ "type": "text", "text": request.text }]),
    );
    insert_some(
        &mut input,
        "model",
        request.model.as_ref().map(model_record),
    );
    insert_some(&mut input, "agent", request.agent.clone().map(Value::from));
    insert_some(
        &mut input,
        "variant",
        request.variant.clone().map(Value::from),
    );
    Value::Object(input)
}

pub(crate) async fn steer_turn(
    State(state): State<AppState>,
    workspace: Workspace,
    headers: HeaderMap,
    Path(session_id): Path<String>,
    V1Json(request): V1Json<SteerTurnRequest>,
) -> ApiResult<Body<SteerTurnResult>> {
    session_in_workspace(&state, &workspace, &session_id)?;
    not_on_policy_hold(&state, &workspace, &session_id)?;
    let running = crate::session::status_snapshot().contains_key(&session_id);
    let body = body_of(&steer_input(&request))?;
    let response = crate::prompt::session_steer(
        State(state),
        Path(session_id),
        forwarded(&headers, workspace.as_str()),
        body,
    )
    .await;
    let steered = outcome(response).await?;
    Ok(data_body(SteerTurnResult {
        message_id: message_id(&steered),
        running,
    }))
}

fn command_input(request: &RunSlashCommandRequest) -> Value {
    let mut input = Map::new();
    input.insert("command".into(), json!(request.command_name));
    input.insert("arguments".into(), json!(request.arguments));
    insert_some(
        &mut input,
        "messageId",
        request.message_id.clone().map(Value::from),
    );
    insert_some(
        &mut input,
        "invocationPartID",
        request.invocation_block_id.clone().map(Value::from),
    );
    insert_some(&mut input, "agent", request.agent.clone().map(Value::from));
    insert_some(&mut input, "model", request.model.clone().map(Value::from));
    insert_some(
        &mut input,
        "variant",
        request.variant.clone().map(Value::from),
    );
    insert_some(
        &mut input,
        "parts",
        request.attachments.as_ref().map(|attachments| {
            Value::Array(
                attachments
                    .iter()
                    .map(|attachment| Value::Object(attachment_part(attachment)))
                    .collect(),
            )
        }),
    );
    Value::Object(input)
}

pub(crate) async fn run_slash_command(
    State(state): State<AppState>,
    workspace: Workspace,
    headers: HeaderMap,
    Path(session_id): Path<String>,
    V1Json(request): V1Json<RunSlashCommandRequest>,
) -> ApiResult<Response> {
    session_in_workspace(&state, &workspace, &session_id)?;
    not_on_policy_hold(&state, &workspace, &session_id)?;
    proposed_id(request.message_id.as_deref(), IdKind::Message, "messageId")?;
    known_id(
        request.invocation_block_id.as_deref(),
        IdKind::Part,
        "invocationBlockId",
    )?;
    let body = body_of(&command_input(&request))?;
    let response = crate::prompt::session_command(
        State(state),
        Path(session_id.clone()),
        forwarded(&headers, workspace.as_str()),
        body,
    )
    .await;
    let accepted = outcome(response).await?;
    Ok(accepted_turn(session_id, &accepted))
}

pub(crate) async fn run_shell_command(
    State(state): State<AppState>,
    workspace: Workspace,
    headers: HeaderMap,
    Path(session_id): Path<String>,
    V1Json(request): V1Json<RunShellCommandRequest>,
) -> ApiResult<Response> {
    session_in_workspace(&state, &workspace, &session_id)?;
    let mut input = Map::new();
    input.insert("agent".into(), json!(request.agent));
    input.insert("command".into(), json!(request.command));
    insert_some(
        &mut input,
        "model",
        request.model.as_ref().map(model_record),
    );
    let body = body_of(&Value::Object(input))?;
    let response = crate::session::session_shell(
        State(state),
        Path(session_id.clone()),
        forwarded(&headers, workspace.as_str()),
        body,
    )
    .await;
    let accepted = outcome(response).await?;
    Ok(accepted_turn(session_id, &accepted))
}

pub(crate) async fn compact_session(
    State(state): State<AppState>,
    workspace: Workspace,
    headers: HeaderMap,
    Path(session_id): Path<String>,
    V1Json(request): V1Json<CompactSessionRequest>,
) -> ApiResult<Response> {
    session_in_workspace(&state, &workspace, &session_id)?;
    let response = crate::prompt::session_summarize(
        state,
        session_id.clone(),
        forwarded(&headers, workspace.as_str()),
        crate::prompt::CompactionRequest {
            provider_id: request.provider_id,
            model_id: request.model_id,
            automatic: request.automatic.unwrap_or(false),
        },
    )
    .await;
    let accepted = outcome(response).await?;
    Ok(accepted_turn(session_id, &accepted))
}
