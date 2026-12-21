use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex, OnceLock};
use std::time::{Duration, Instant};

use regex::Regex;
use serde_json::{Map, Value, json};

use crate::AppState;
use crate::config;
use crate::storage::Storage;
use crate::store::{RepoError, RepoResult, Repository, Truncate};

mod handlers;
mod revert;
mod search;
mod shell;

pub use handlers::*;
pub use revert::{session_revert, session_revert_preview, session_unrevert};
pub(crate) use search::search_sessions;
pub use shell::session_shell;

pub(crate) fn warn_store(operation: &'static str, error: &RepoError) {
    if matches!(error, RepoError::Locked) {
        tracing::debug!(
            event = "session_store",
            operation,
            code = error.code(),
            "the session store is locked until sign-in"
        );
        return;
    }
    tracing::warn!(
        event = "session_store",
        operation,
        code = error.code(),
        "a session store operation failed"
    );
}

pub(crate) fn repository(
    storage: &Storage,
    operation: &'static str,
) -> Option<Arc<dyn Repository>> {
    storage
        .repository()
        .inspect_err(|error| warn_store(operation, error))
        .ok()
}

fn logged<T>(operation: &'static str, result: RepoResult<T>) -> Option<T> {
    result
        .inspect_err(|error| warn_store(operation, error))
        .ok()
}

pub(crate) fn workspace(directory: &str) -> String {
    crate::store::workspace_of(directory)
}

pub(crate) fn session_record(state: &AppState, directory: &str, session_id: &str) -> Option<Value> {
    let repository = repository(&state.storage, "read_session")?;
    logged(
        "read_session",
        repository.session(&workspace(directory), session_id),
    )
    .flatten()
    .map(|versioned| versioned.record)
}

pub(crate) enum StoredRecord {
    Found(Value),
    Absent,
    Unreadable,
}

pub(crate) fn session_record_checked(
    state: &AppState,
    directory: &str,
    session_id: &str,
) -> StoredRecord {
    let Some(repository) = repository(&state.storage, "read_session") else {
        return StoredRecord::Unreadable;
    };
    match repository.session(&workspace(directory), session_id) {
        Ok(Some(versioned)) => StoredRecord::Found(versioned.record),
        Ok(None) => StoredRecord::Absent,
        Err(error) => {
            warn_store("read_session", &error);
            StoredRecord::Unreadable
        }
    }
}

pub(crate) fn modify_session(
    state: &AppState,
    directory: &str,
    session_id: &str,
    change: &mut dyn FnMut(&mut Value) -> bool,
) -> Option<Value> {
    let repository = repository(&state.storage, "write_session")?;
    logged(
        "write_session",
        repository.modify_session(&workspace(directory), session_id, change),
    )
    .flatten()
}

fn set_updated(record: &mut Value) {
    if let Some(time) = record.get_mut("time").and_then(Value::as_object_mut) {
        time.insert(String::from("updated"), json!(crate::clock::now_ms()));
    }
}

fn publish_session(directory: &str, kind: crate::event_kind::EventKind, session: &Value) {
    crate::event_hub::publish(directory, kind, json!({ "info": session }));
}

fn with_order(record: &Value, order: Option<i64>) -> Value {
    match (record, order) {
        (Value::Object(map), Some(order)) => {
            let mut ordered = map.clone();
            ordered.insert(String::from("order"), json!(order));
            Value::Object(ordered)
        }
        _ => record.clone(),
    }
}

fn remembered_order(id: Option<&str>, written: Option<i64>) -> Option<i64> {
    let id = id?;
    let mut orders = ORDERS.lock().ok()?;
    match written {
        Some(order) => {
            if orders.len() >= REMEMBERED_ORDERS {
                orders.clear();
            }
            orders.insert(id.to_owned(), order);
            Some(order)
        }
        None => orders.get(id).copied(),
    }
}

const REMEMBERED_ORDERS: usize = 20_000;

static ORDERS: LazyLock<Mutex<HashMap<String, i64>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

pub fn update_message(state: &AppState, directory: &str, message: &Value) {
    let written = repository(&state.storage, "write_message").and_then(|repository| {
        logged(
            "write_message",
            repository.put_message(&workspace(directory), message),
        )
    });
    let order = remembered_order(message.get("id").and_then(Value::as_str), written);
    crate::event_hub::publish(
        directory,
        crate::event_kind::EventKind::MessageChanged,
        json!({ "info": with_order(message, order) }),
    );
}

const STREAMED_WRITE_INTERVAL: Duration = Duration::from_millis(100);

static STREAMED: LazyLock<Mutex<HashMap<String, Instant>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn persist_now(part: &Value, streaming: bool) -> bool {
    let Some(id) = part.get("id").and_then(Value::as_str) else {
        return true;
    };
    let Ok(mut written) = STREAMED.lock() else {
        return true;
    };
    if !streaming {
        written.remove(id);
        return true;
    }
    let now = Instant::now();
    match written.get(id) {
        Some(last) if now.duration_since(*last) < STREAMED_WRITE_INTERVAL => false,
        _ => {
            written.insert(id.to_owned(), now);
            true
        }
    }
}

pub fn update_part(state: &AppState, directory: &str, part: &Value, delta: Option<&str>) {
    let written = if persist_now(part, delta.is_some()) {
        repository(&state.storage, "write_block").and_then(|repository| {
            logged(
                "write_block",
                repository.put_part(&workspace(directory), part),
            )
        })
    } else {
        None
    };
    let order = remembered_order(part.get("id").and_then(Value::as_str), written);
    let part = with_order(part, order);
    let properties = match delta {
        Some(delta) => json!({ "part": part, "delta": delta }),
        None => json!({ "part": part }),
    };
    crate::event_hub::publish(
        directory,
        crate::event_kind::EventKind::MessageBlockChanged,
        properties,
    );
}

pub fn touch(state: &AppState, directory: &str, session_id: &str) {
    let updated = modify_session(state, directory, session_id, &mut |session| {
        set_updated(session);
        true
    });
    if let Some(session) = updated {
        publish_session(
            directory,
            crate::event_kind::EventKind::SessionChanged,
            &session,
        );
    }
}

fn is_default_title(title: &str) -> bool {
    static RE: OnceLock<Result<Regex, regex::Error>> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"^(New session - |Child session - )\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$",
        )
    })
    .as_ref()
    .is_ok_and(|re| re.is_match(title))
}

fn is_part_synthetic(part: &Value) -> bool {
    part.get("synthetic").and_then(Value::as_bool) == Some(true)
}

fn is_real_user_message(message: &Value) -> bool {
    let role = message
        .get("info")
        .and_then(|info| info.get("role"))
        .and_then(Value::as_str);
    if role != Some("user") {
        return false;
    }
    let empty = Vec::new();
    let parts = message
        .get("parts")
        .and_then(Value::as_array)
        .unwrap_or(&empty);
    !parts.iter().all(is_part_synthetic)
}

fn first_line_subject(parts: &[Value]) -> String {
    let raw = parts
        .iter()
        .find(|part| {
            part.get("type").and_then(Value::as_str) == Some("text") && !is_part_synthetic(part)
        })
        .and_then(|part| part.get("text"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let line = raw.split('\n').next().unwrap_or("").trim();
    if line.is_empty() {
        return String::new();
    }
    if line.chars().count() > 50 {
        let head: String = line.chars().take(47).collect();
        format!("{head}...")
    } else {
        line.to_string()
    }
}

fn fallback_title(history: &[Value]) -> Option<String> {
    let real: Vec<&Value> = history.iter().filter(|m| is_real_user_message(m)).collect();
    if real.len() != 1 {
        return None;
    }
    let empty = Vec::new();
    let parts = real[0]
        .get("parts")
        .and_then(Value::as_array)
        .unwrap_or(&empty);
    Some(first_line_subject(parts)).filter(|title| !title.is_empty())
}

pub(crate) fn ensure_fallback_title(
    state: &AppState,
    directory: &str,
    session_id: &str,
    history: &[Value],
) {
    let Some(title) = fallback_title(history) else {
        return;
    };
    let mut changed = false;
    let updated = modify_session(state, directory, session_id, &mut |session| {
        let replace = session.get("parentId").is_none()
            && session
                .get("title")
                .and_then(Value::as_str)
                .is_some_and(is_default_title);
        if replace && let Value::Object(map) = session {
            map.insert(String::from("title"), json!(title));
        }
        changed = replace;
        replace
    });
    if changed && let Some(session) = updated {
        publish_session(
            directory,
            crate::event_kind::EventKind::SessionChanged,
            &session,
        );
    }
}

pub fn cleanup_revert(state: &AppState, directory: &str, session_id: &str) {
    let Some(session) = session_record(state, directory, session_id) else {
        return;
    };
    let Some(revert) = session.get("revert").filter(|value| !value.is_null()) else {
        return;
    };
    let message_id = revert
        .get("messageId")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let part_id = revert
        .get("partId")
        .and_then(Value::as_str)
        .map(str::to_string);
    let Some(repository) = repository(&state.storage, "revert_session") else {
        return;
    };
    let truncated = logged(
        "revert_session",
        repository.truncate(
            &workspace(directory),
            session_id,
            Truncate {
                keep_through_message: &message_id,
                drop_parts_after: part_id.as_deref(),
            },
        ),
    )
    .unwrap_or_default();
    for removed in &truncated.messages {
        crate::event_hub::publish(
            directory,
            crate::event_kind::EventKind::MessageDeleted,
            json!({ "sessionId": session_id, "messageId": removed }),
        );
    }
    for (message, part) in &truncated.parts {
        crate::event_hub::publish(
            directory,
            crate::event_kind::EventKind::MessageBlockDeleted,
            json!({ "sessionId": session_id, "messageId": message, "partId": part }),
        );
    }
    let updated = modify_session(state, directory, session_id, &mut |session| {
        if let Value::Object(map) = session {
            map.remove("revert");
        }
        set_updated(session);
        true
    });
    if let Some(session) = updated {
        publish_session(
            directory,
            crate::event_kind::EventKind::SessionChanged,
            &session,
        );
    }
}

static STATUS: OnceLock<Mutex<HashMap<String, Value>>> = OnceLock::new();

fn status_registry() -> &'static Mutex<HashMap<String, Value>> {
    STATUS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(crate) fn has_active_session() -> bool {
    status_registry()
        .lock()
        .map(|states| !states.is_empty())
        .unwrap_or(true)
}

pub(crate) fn status_snapshot() -> Map<String, Value> {
    status_registry()
        .lock()
        .map(|guard| guard.clone().into_iter().collect())
        .unwrap_or_default()
}

static COMPACTING: OnceLock<Mutex<HashMap<String, (Storage, String)>>> = OnceLock::new();

fn compacting_registry() -> &'static Mutex<HashMap<String, (Storage, String)>> {
    COMPACTING.get_or_init(|| Mutex::new(HashMap::new()))
}

fn write_compacting(storage: &Storage, directory: &str, session_id: &str, compacting: Option<u64>) {
    let Some(repository) = repository(storage, "write_session") else {
        return;
    };
    let mut changed = false;
    let updated = logged(
        "write_session",
        repository.modify_session(&workspace(directory), session_id, &mut |session| {
            let Some(time) = session.get_mut("time").and_then(Value::as_object_mut) else {
                changed = false;
                return false;
            };
            changed = match compacting {
                Some(started) => {
                    time.insert(String::from("compacting"), json!(started));
                    true
                }
                None => time.remove("compacting").is_some(),
            };
            changed
        }),
    )
    .flatten();
    if changed && let Some(session) = updated {
        publish_session(
            directory,
            crate::event_kind::EventKind::SessionChanged,
            &session,
        );
    }
}

pub(crate) fn set_compacting(
    state: &AppState,
    directory: &str,
    session_id: &str,
    compacting: Option<u64>,
) {
    if let Ok(mut registry) = compacting_registry().lock() {
        match compacting {
            Some(_) => {
                registry.insert(
                    session_id.to_string(),
                    (state.storage.clone(), directory.to_string()),
                );
            }
            None => {
                registry.remove(session_id);
            }
        }
    }
    write_compacting(&state.storage, directory, session_id, compacting);
}

pub(crate) fn clear_stale_compacting_markers(storage: &Storage) -> anyhow::Result<usize> {
    let repository = storage.repository()?;
    let mut cleared = 0;
    for stored in repository.all_sessions()? {
        let Some(id) = stored.record.get("id").and_then(Value::as_str) else {
            continue;
        };
        let marked = stored
            .record
            .get("time")
            .and_then(|time| time.get("compacting"))
            .is_some();
        if !marked || repository.turn_lease_is_live(id)? {
            continue;
        }
        repository.modify_session(&stored.workspace, id, &mut |session| {
            session
                .get_mut("time")
                .and_then(Value::as_object_mut)
                .is_some_and(|time| time.remove("compacting").is_some())
        })?;
        cleared += 1;
    }
    Ok(cleared)
}

pub(crate) fn set_idle(state: &AppState, directory: &str, session_id: &str) {
    if let Ok(mut registry) = compacting_registry().lock() {
        registry.remove(session_id);
    }
    write_compacting(&state.storage, directory, session_id, None);
    set_status(directory, session_id, "idle");
}

fn clear_compacting_on_idle(session_id: &str) {
    let entry = compacting_registry()
        .lock()
        .ok()
        .and_then(|mut registry| registry.remove(session_id));
    if let Some((storage, directory)) = entry {
        write_compacting(&storage, &directory, session_id, None);
    }
}

pub fn set_status(directory: &str, session_id: &str, status_type: &str) {
    if status_type == "idle" {
        clear_compacting_on_idle(session_id);
    }
    let status = json!({ "type": status_type });
    crate::event_hub::publish(
        directory,
        crate::event_kind::EventKind::SessionActivityChanged,
        json!({ "sessionId": session_id, "status": status }),
    );
    if let Ok(mut guard) = status_registry().lock() {
        if status_type == "idle" {
            guard.remove(session_id);
        } else {
            guard.insert(session_id.to_string(), status);
        }
    }
    if status_type == "idle" {
        crate::event_hub::publish(
            directory,
            crate::event_kind::EventKind::TurnFinished,
            json!({ "sessionId": session_id }),
        );
    }
}

pub fn assemble_messages(state: &AppState, directory: &str, session_id: &str) -> Vec<Value> {
    repository(&state.storage, "read_message")
        .and_then(|repository| {
            logged(
                "read_message",
                repository.transcript(&workspace(directory), session_id),
            )
        })
        .unwrap_or_default()
}

pub(crate) fn message_parts(state: &AppState, directory: &str, message_id: &str) -> Vec<Value> {
    repository(&state.storage, "read_block")
        .and_then(|repository| {
            logged(
                "read_block",
                repository.parts(&workspace(directory), message_id),
            )
        })
        .unwrap_or_default()
}

pub(crate) fn stored_part(state: &AppState, directory: &str, part_id: &str) -> Option<Value> {
    let repository = repository(&state.storage, "read_block")?;
    logged(
        "read_block",
        repository.part(&workspace(directory), part_id),
    )
    .flatten()
}

pub(crate) fn remove_part(state: &AppState, directory: &str, message_id: &str, part_id: &str) {
    if let Some(repository) = repository(&state.storage, "delete_block") {
        logged(
            "delete_block",
            repository.remove_part(&workspace(directory), message_id, part_id),
        );
    }
}

fn default_title(parent_id: Option<&str>) -> String {
    let prefix = if parent_id.is_some() {
        "Child session - "
    } else {
        "New session - "
    };
    format!(
        "{}{}",
        prefix,
        crate::clock::iso8601_millis(crate::clock::now_ms())
    )
}

pub(crate) fn new_session_record(
    directory: &str,
    project: &str,
    parent_id: Option<&str>,
    title: Option<String>,
    permission: Option<Value>,
) -> Value {
    let now = crate::clock::now_ms();
    let mut map = Map::new();
    map.insert(
        String::from("id"),
        json!(crate::id_mint::mint_string(
            crate::id_mint::EidKind::Session
        )),
    );
    map.insert(String::from("slug"), json!(crate::slug::create()));
    map.insert(String::from("version"), json!(config::version()));
    map.insert(String::from("projectId"), json!(project));
    map.insert(String::from("directory"), json!(directory));
    if let Some(parent) = parent_id {
        map.insert(String::from("parentId"), json!(parent));
    }
    map.insert(
        String::from("title"),
        json!(title.unwrap_or_else(|| default_title(parent_id))),
    );
    if let Some(permission) = permission {
        map.insert(String::from("permission"), permission);
    }
    map.insert(
        String::from("time"),
        json!({ "created": now, "updated": now }),
    );
    Value::Object(map)
}

pub(crate) fn publish_created(directory: &str, record: &Value) {
    publish_session(
        directory,
        crate::event_kind::EventKind::SessionOpened,
        record,
    );
    publish_session(
        directory,
        crate::event_kind::EventKind::SessionChanged,
        record,
    );
}

pub(crate) fn create_session(
    state: &AppState,
    directory: &str,
    project: &str,
    parent_id: Option<&str>,
    title: Option<String>,
    permission: Option<Value>,
) -> Value {
    let record = new_session_record(directory, project, parent_id, title, permission);
    store_created(state, directory, project, parent_id, record)
}

pub(crate) fn create_delegated_session(
    state: &AppState,
    directory: &str,
    project: &str,
    parent_id: &str,
    title: String,
    permission: Value,
    delegation: Value,
) -> Value {
    let record = crate::delegation::sealed_child_record(
        &crate::delegation::seal::key_dir(&state.storage),
        new_session_record(
            directory,
            project,
            Some(parent_id),
            Some(title),
            Some(permission),
        ),
        delegation,
    );
    store_created(state, directory, project, Some(parent_id), record)
}

fn store_created(
    state: &AppState,
    directory: &str,
    project: &str,
    parent_id: Option<&str>,
    record: Value,
) -> Value {
    let origin = if parent_id.is_some() {
        ellmgate_engine_store::SessionOrigin::Child
    } else {
        ellmgate_engine_store::SessionOrigin::Local
    };
    if let Some(repository) = repository(&state.storage, "create_session") {
        logged(
            "create_session",
            repository.create_session(project, &record, origin),
        );
    }
    publish_created(directory, &record);
    record
}

fn prune_tree_capture(state: &AppState, project: &str) {
    let Some(root) = crate::tree_capture::root_for(&state.storage) else {
        return;
    };
    let Some(repository) = repository(&state.storage, "read_session") else {
        return;
    };
    let project = project.to_owned();
    let prune = move || {
        let empty = repository
            .sessions(&project)
            .map(|sessions| sessions.is_empty())
            .unwrap_or(false);
        match crate::store::live_trees::live_trees(repository.as_ref(), &project) {
            Ok(live) => crate::tree_capture::prune(&root, &project, &live, empty),
            Err(error) => warn_store("read_session", &error),
        }
    };
    match tokio::runtime::Handle::try_current() {
        Ok(runtime) => drop(runtime.spawn_blocking(prune)),
        Err(_) => prune(),
    }
}

fn remove_tree(repository: &dyn Repository, directory: &str, project: &str, id: &str) {
    let Some(session) = logged("read_session", repository.session(project, id)).flatten() else {
        return;
    };
    for child in logged("list_sessions", repository.child_sessions(project, id)).unwrap_or_default()
    {
        if let Some(child_id) = child.get("id").and_then(Value::as_str) {
            remove_tree(repository, directory, project, child_id);
        }
    }
    logged("delete_session", repository.delete_session(project, id));
    crate::session_cwd::reset(id);
    crate::policy_block::forget_session(id);
    crate::elevated_execution::forget_session(id);
    publish_session(
        directory,
        crate::event_kind::EventKind::SessionRemoved,
        &session.record,
    );
}

pub(crate) fn remove_session(state: &AppState, directory: &str, project: &str, id: &str) {
    crate::abort::trigger(id);
    let Some(repository) = repository(&state.storage, "delete_session") else {
        return;
    };
    remove_tree(repository.as_ref(), directory, project, id);
    crate::permission::revoke_session_approvals(id);
    crate::delegation::forget(id);
    prune_tree_capture(state, project);
}

pub(crate) fn todos(state: &AppState, directory: &str, session_id: &str) -> Value {
    repository(&state.storage, "read_session_state")
        .and_then(|repository| {
            logged(
                "read_session_state",
                repository.todo(&workspace(directory), session_id),
            )
        })
        .flatten()
        .filter(|value| !value.is_null())
        .unwrap_or_else(|| json!([]))
}

pub(crate) fn last_model(state: &AppState, directory: &str, session_id: &str) -> (String, String) {
    let messages = assemble_messages(state, directory, session_id);
    for message in messages.iter().rev() {
        let info = message.get("info").unwrap_or(&Value::Null);
        if info.get("role").and_then(Value::as_str) != Some("assistant") {
            continue;
        }
        let provider = info.get("providerId").and_then(Value::as_str);
        let model = info.get("modelId").and_then(Value::as_str);
        if let (Some(provider), Some(model)) = (provider, model)
            && !provider.is_empty()
            && !model.is_empty()
        {
            return (provider.to_string(), model.to_string());
        }
    }
    (String::new(), String::new())
}

#[cfg(test)]
#[path = "session/core_tests.rs"]
mod core_tests;
