use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::Response;
use ellmgate_engine_api::Page;
use ellmgate_engine_api::session::{
    AgentSession, CreateSessionRequest, FileChange, ForkSessionRequest, PlanItem, SessionActivity,
    UpdateSessionRequest,
};
use serde::Deserialize;
use serde_json::{Value, json};

use super::{create_session, publish_session, remove_session, session_record};
use crate::AppState;
use crate::api_errors::{ApiError, ApiResult};
use crate::api_v1::body::{Body, data_body};
use crate::api_v1::extract::{OptionalJson, V1Json, V1Query, Workspace};
use crate::api_v1::map::session as map;
use crate::api_v1::page_size::PageSize;
use crate::store::ForkRequest;

#[path = "handlers_paging.rs"]
mod paging;

pub(crate) use paging::{Cursor, OlderCursor, page, page_newest_first};

pub(super) fn parse_body(body: &axum::body::Bytes) -> Value {
    if body.is_empty() {
        return json!({});
    }
    serde_json::from_slice(body).unwrap_or_else(|_| json!({}))
}

fn found(state: &AppState, directory: &str, id: &str) -> ApiResult<Value> {
    state.storage.repository()?;
    session_record(state, directory, id).ok_or_else(|| ApiError::not_found("session"))
}

fn created(session: &Value) -> Response {
    let mapped = map::session(session);
    let id = mapped.id.clone();
    crate::api_v1::body::created(&["sessions", id.as_str()], mapped)
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct SessionQuery {
    cursor: Option<String>,
    limit: Option<usize>,
    query: Option<String>,
    roots_only: Option<bool>,
    recoverable: Option<bool>,
}

fn updated_ms(session: &Value) -> u64 {
    session
        .get("time")
        .and_then(|time| time.get("updated"))
        .and_then(Value::as_u64)
        .unwrap_or(0)
}

fn matches(session: &Value, query: &SessionQuery, term: Option<&str>) -> bool {
    let root = session.get("parentId").is_none_or(Value::is_null);
    let titled = term.is_none_or(|term| {
        session
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_lowercase()
            .contains(term)
    });
    (!query.roots_only.unwrap_or(false) || root) && titled
}

pub async fn list_sessions(
    State(state): State<AppState>,
    workspace: Workspace,
    V1Query(query): V1Query<SessionQuery>,
) -> ApiResult<Json<Page<AgentSession>>> {
    crate::blocking::spawn_blocking(move || session_listing(&state, &workspace, &query))
        .await
        .map_err(|_| ApiError::new(crate::api_errors::ErrorCode::InternalError))?
}

fn session_listing(
    state: &AppState,
    workspace: &Workspace,
    query: &SessionQuery,
) -> ApiResult<Json<Page<AgentSession>>> {
    let repository = state.storage.repository()?;
    crate::snapshot_queue::warm(state, workspace.as_str());
    crate::repository_index::warm(workspace.as_str());
    let term = query.query.as_ref().map(|search| search.to_lowercase());
    let mut sessions: Vec<Value> = repository
        .sessions(&workspace.project())?
        .into_iter()
        .filter(|session| matches(session, query, term.as_deref()))
        .collect();
    sessions.sort_by_key(|session| std::cmp::Reverse(updated_ms(session)));
    let sessions = if query.recoverable.unwrap_or(false) {
        recoverable(state, workspace, repository.as_ref(), sessions)
    } else {
        sessions
    };
    let cursor = Cursor::decode(query.cursor.as_deref())?;
    let limit = SESSION_PAGE.of(query.limit)?;
    let (items, next) = page(sessions, cursor, limit);
    Ok(Json(Page {
        data: items.iter().map(map::session).collect(),
        next_cursor: next,
    }))
}

fn tool_rule_records(request: &CreateSessionRequest) -> Option<Value> {
    request
        .tool_rules
        .as_ref()
        .map(|rules| Value::Array(rules.iter().map(map::tool_rule_record).collect()))
}

pub async fn create_session_handler(
    State(state): State<AppState>,
    workspace: Workspace,
    OptionalJson(request): OptionalJson<Option<CreateSessionRequest>>,
) -> ApiResult<Response> {
    let request = request.unwrap_or(CreateSessionRequest {
        parent_id: None,
        title: None,
        tool_rules: None,
    });
    if let Some(parent) = request.parent_id.as_deref() {
        crate::ids::require(parent, crate::ids::IdKind::Session, "parentId")?;
        found(&state, workspace.as_str(), parent)?;
    }
    state.storage.repository()?;
    crate::agents_md::sync_in_background(workspace.as_str());
    crate::snapshot_queue::warm(&state, workspace.as_str());
    crate::repository_index::warm(workspace.as_str());
    let record = create_session(
        &state,
        workspace.as_str(),
        &workspace.project(),
        request.parent_id.as_deref(),
        request.title.clone(),
        tool_rule_records(&request),
    );
    Ok(created(&record))
}

pub async fn list_session_activity() -> Body<Vec<SessionActivity>> {
    let activity = super::status_snapshot()
        .into_iter()
        .map(|(session_id, status)| crate::api_v1::events::activity(session_id, &status))
        .collect();
    data_body(activity)
}

fn interrupted(state: &AppState, directory: &str, session_id: &str) -> bool {
    let last = super::assemble_messages(state, directory, session_id)
        .into_iter()
        .next_back();
    let Some(info) = last.as_ref().and_then(|message| message.get("info")) else {
        return false;
    };
    info.get("role").and_then(Value::as_str) == Some("assistant")
        && info
            .get("time")
            .and_then(|time| time.get("completed"))
            .is_none()
        && info.get("error").is_none_or(Value::is_null)
}

const RECOVERABLE_CANDIDATES: usize = 50;

fn recoverable(
    state: &AppState,
    workspace: &Workspace,
    repository: &dyn crate::store::Repository,
    newest_first: Vec<Value>,
) -> Vec<Value> {
    newest_first
        .into_iter()
        .take(RECOVERABLE_CANDIDATES)
        .filter(|session| {
            session.get("id").and_then(Value::as_str).is_some_and(|id| {
                !repository.turn_lease_is_live(id).unwrap_or(true)
                    && interrupted(state, workspace.as_str(), id)
            })
        })
        .collect()
}

pub async fn get_session(
    State(state): State<AppState>,
    workspace: Workspace,
    Path(id): Path<String>,
) -> ApiResult<Body<AgentSession>> {
    Ok(data_body(map::session(&found(
        &state,
        workspace.as_str(),
        &id,
    )?)))
}

fn apply_update(session: &Value, request: &UpdateSessionRequest) -> Value {
    let Value::Object(map) = session else {
        return session.clone();
    };
    let mut updated = map.clone();
    if let Some(title) = &request.title {
        updated.insert(String::from("title"), json!(title));
    }
    let mut time = updated
        .get("time")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    match request.archived_at {
        Some(Some(archived)) => {
            time.insert(String::from("archived"), json!(archived.as_millis()));
        }
        Some(None) => {
            time.remove("archived");
        }
        None => {}
    }
    time.insert(String::from("updated"), json!(crate::clock::now_ms()));
    updated.insert(String::from("time"), Value::Object(time));
    Value::Object(updated)
}

pub async fn update_session(
    State(state): State<AppState>,
    workspace: Workspace,
    Path(id): Path<String>,
    V1Json(request): V1Json<UpdateSessionRequest>,
) -> ApiResult<Body<AgentSession>> {
    let repository = state.storage.repository()?;
    let project = workspace.project();
    let current = repository
        .session(&project, &id)?
        .ok_or_else(|| ApiError::not_found("session"))?;
    let session = apply_update(&current.record, &request);
    repository.replace_session(&project, &id, current.rv, &session)?;
    publish_session(
        workspace.as_str(),
        crate::event_kind::EventKind::SessionChanged,
        &session,
    );
    Ok(data_body(map::session(&session)))
}

pub async fn delete_session(
    State(state): State<AppState>,
    workspace: Workspace,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    found(&state, workspace.as_str(), &id)?;
    crate::snapshot_queue::settle_directory(&state, workspace.as_str()).await;
    remove_session(&state, workspace.as_str(), &workspace.project(), &id);
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PageQuery {
    cursor: Option<String>,
    limit: Option<usize>,
}

impl PageQuery {
    pub(crate) fn resolve(&self) -> ApiResult<(Cursor, usize)> {
        let cursor = Cursor::decode(self.cursor.as_deref())?;
        Ok((cursor, SESSION_PAGE.of(self.limit)?))
    }
}

const SESSION_PAGE: PageSize = PageSize::new(50, 200);

pub async fn list_child_sessions(
    State(state): State<AppState>,
    workspace: Workspace,
    Path(id): Path<String>,
    V1Query(query): V1Query<PageQuery>,
) -> ApiResult<Json<Page<AgentSession>>> {
    let (cursor, limit) = query.resolve()?;
    found(&state, workspace.as_str(), &id)?;
    let repository = state.storage.repository()?;
    let children = repository.child_sessions(&workspace.project(), &id)?;
    let (items, next_cursor) = page(children, cursor, limit);
    Ok(Json(Page {
        data: items.iter().map(map::session).collect(),
        next_cursor,
    }))
}

pub(super) fn forked_title(title: &str) -> String {
    if let Some(stripped) = title.strip_suffix(')')
        && let Some(index) = stripped.rfind(" (fork #")
    {
        let base = &stripped[..index];
        let digits = &stripped[index + " (fork #".len()..];
        if !base.is_empty()
            && !digits.is_empty()
            && digits.bytes().all(|byte| byte.is_ascii_digit())
            && let Ok(number) = digits.parse::<u64>()
        {
            return format!("{base} (fork #{})", number + 1);
        }
    }
    format!("{title} (fork #1)")
}

fn publish_copied(directory: &str, copied: &[Value]) {
    for message in copied {
        crate::event_hub::publish(
            directory,
            crate::event_kind::EventKind::MessageChanged,
            json!({ "info": message.get("info") }),
        );
        for part in message
            .get("parts")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            crate::event_hub::publish(
                directory,
                crate::event_kind::EventKind::MessageBlockChanged,
                json!({ "part": part }),
            );
        }
    }
}

pub async fn fork_session(
    State(state): State<AppState>,
    workspace: Workspace,
    Path(id): Path<String>,
    OptionalJson(request): OptionalJson<Option<ForkSessionRequest>>,
) -> ApiResult<Response> {
    let before = request.and_then(|request| request.message_id);
    if let Some(message) = before.as_deref() {
        crate::ids::require(message, crate::ids::IdKind::Message, "messageId")?;
    }
    let directory = workspace.as_str();
    let project = workspace.project();
    let original = found(&state, directory, &id)?;
    crate::snapshot_queue::settle_directory(&state, directory).await;
    let title = forked_title(
        original
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or_default(),
    );
    let record = super::new_session_record(directory, &project, None, Some(title), None);
    let repository = state.storage.repository()?;
    let copied = repository.fork(
        &project,
        ForkRequest {
            source_id: &id,
            session: &record,
            before_message: before.as_deref(),
        },
    )?;
    super::publish_created(directory, &record);
    publish_copied(directory, &copied);
    Ok(created(&record))
}

pub async fn cancel_turn(
    State(state): State<AppState>,
    workspace: Workspace,
    Path(id): Path<String>,
) -> ApiResult<StatusCode> {
    found(&state, workspace.as_str(), &id)?;
    crate::abort::trigger(&id);
    crate::store::turn_lease::request_cancel(&state.storage, &workspace.project(), &id);
    Ok(StatusCode::NO_CONTENT)
}

pub async fn get_session_plan(
    State(state): State<AppState>,
    workspace: Workspace,
    Path(id): Path<String>,
) -> ApiResult<Body<Vec<PlanItem>>> {
    found(&state, workspace.as_str(), &id)?;
    let todos = super::todos(&state, workspace.as_str(), &id);
    Ok(data_body(
        todos
            .as_array()
            .map(|items| items.iter().filter_map(map::plan_item).collect())
            .unwrap_or_default(),
    ))
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ChangesQuery {
    message_id: Option<String>,
}

pub async fn list_session_changes(
    State(state): State<AppState>,
    workspace: Workspace,
    Path(id): Path<String>,
    V1Query(query): V1Query<ChangesQuery>,
) -> ApiResult<Body<Vec<FileChange>>> {
    if let Some(message) = query.message_id.as_deref() {
        crate::ids::require(message, crate::ids::IdKind::Message, "messageId")?;
    }
    found(&state, workspace.as_str(), &id)?;
    let repository = state.storage.repository()?;
    let project = workspace.project();
    let diffs = repository.diff(&project, &id)?.unwrap_or_else(|| json!([]));
    let items = diffs.as_array().cloned().unwrap_or_default();
    let unquoted: Vec<Value> = items.iter().map(paging::unquoted_change).collect();
    if unquoted != items {
        repository.set_diff(&project, &id, &Value::Array(unquoted.clone()))?;
    }
    Ok(data_body(unquoted.iter().map(map::file_change).collect()))
}

#[cfg(test)]
#[path = "handlers_tests.rs"]
mod tests;
