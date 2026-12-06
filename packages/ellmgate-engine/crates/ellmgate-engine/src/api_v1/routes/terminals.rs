use axum::Json;
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::Response;
use ellmgate_engine_api::Page;
use ellmgate_engine_api::terminal::{CreateTerminalRequest, Terminal, UpdateTerminalRequest};
use serde_json::{Map, Value, json};

use super::outcome::{body_of, forwarded, outcome};
use crate::AppState;
use crate::api_errors::ApiResult;
use crate::api_v1::body::{Body, data_body};
use crate::api_v1::extract::{OptionalJson, V1Json, V1Query, Workspace};
use crate::api_v1::map::input::insert_some;
use crate::api_v1::map::resources;

pub(crate) async fn list_terminals(
    State(state): State<AppState>,
    V1Query(query): V1Query<crate::session::PageQuery>,
) -> ApiResult<Json<Page<Terminal>>> {
    let (cursor, limit) = query.resolve()?;
    let listed = outcome(crate::pty::pty_list(State(state)).await).await?;
    let terminals: Vec<Terminal> = listed
        .as_array()
        .map(|items| items.iter().map(resources::terminal).collect())
        .unwrap_or_default();
    let (data, next_cursor) = crate::session::page(terminals, cursor, limit);
    Ok(Json(Page { data, next_cursor }))
}

fn create_input(request: &CreateTerminalRequest) -> Value {
    let mut input = Map::new();
    insert_some(
        &mut input,
        "command",
        request.command.clone().map(Value::from),
    );
    insert_some(
        &mut input,
        "args",
        request.args.as_ref().map(|args| json!(args)),
    );
    insert_some(
        &mut input,
        "cwd",
        request.working_directory.clone().map(Value::from),
    );
    insert_some(&mut input, "title", request.title.clone().map(Value::from));
    insert_some(
        &mut input,
        "env",
        request.env.as_ref().map(|env| json!(env)),
    );
    Value::Object(input)
}

pub(crate) async fn create_terminal(
    State(state): State<AppState>,
    workspace: Workspace,
    headers: HeaderMap,
    OptionalJson(request): OptionalJson<Option<CreateTerminalRequest>>,
) -> ApiResult<Response> {
    let input = request
        .as_ref()
        .map(create_input)
        .unwrap_or_else(|| json!({}));
    let response = crate::pty::pty_create(
        State(state),
        forwarded(&headers, workspace.as_str()),
        body_of(&input)?,
    )
    .await;
    let created = resources::terminal(&outcome(response).await?);
    let id = created.id.clone();
    Ok(crate::api_v1::body::created(
        &["terminals", id.as_str()],
        created,
    ))
}

pub(crate) async fn get_terminal(
    State(state): State<AppState>,
    Path(terminal_id): Path<String>,
) -> ApiResult<Body<Terminal>> {
    let found = outcome(crate::pty::pty_get(State(state), Path(terminal_id)).await).await?;
    Ok(data_body(resources::terminal(&found)))
}

pub(crate) async fn update_terminal(
    State(state): State<AppState>,
    workspace: Workspace,
    headers: HeaderMap,
    Path(terminal_id): Path<String>,
    V1Json(request): V1Json<UpdateTerminalRequest>,
) -> ApiResult<Body<Terminal>> {
    let input = serde_json::to_value(&request).unwrap_or_else(|_| json!({}));
    let response = crate::pty::pty_update(
        State(state),
        Path(terminal_id),
        forwarded(&headers, workspace.as_str()),
        body_of(&input)?,
    )
    .await;
    Ok(data_body(resources::terminal(&outcome(response).await?)))
}

pub(crate) async fn delete_terminal(
    State(state): State<AppState>,
    workspace: Workspace,
    headers: HeaderMap,
    Path(terminal_id): Path<String>,
) -> ApiResult<StatusCode> {
    let response = crate::pty::pty_remove(
        State(state),
        Path(terminal_id),
        forwarded(&headers, workspace.as_str()),
    )
    .await;
    outcome(response).await?;
    Ok(StatusCode::NO_CONTENT)
}
