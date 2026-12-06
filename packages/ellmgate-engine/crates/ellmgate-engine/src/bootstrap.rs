use std::collections::HashSet;
use std::path::Path;
use std::sync::{Mutex, OnceLock};

use axum::extract::{Request, State};
use axum::middleware::Next;
use axum::response::Response;
use serde_json::{Map, Value, json};

use crate::AppState;

pub async fn middleware(State(state): State<AppState>, request: Request, next: Next) -> Response {
    let directory = crate::config::request_directory(request.headers());
    if !directory.is_empty() {
        let state = state.clone();
        let _ = crate::blocking::spawn_blocking(move || ensure(&state, &directory)).await;
    }
    next.run(request).await
}

fn completed() -> &'static Mutex<HashSet<String>> {
    static COMPLETED: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    COMPLETED.get_or_init(|| Mutex::new(HashSet::new()))
}

pub fn ensure(state: &AppState, directory: &str) {
    if directory.is_empty() {
        return;
    }
    if let Ok(mut guard) = completed().lock() {
        if guard.contains(directory) {
            return;
        }
        guard.insert(directory.to_string());
    }
    let id = crate::project::resolve_project_id(directory);
    let worktree = crate::project::worktree(directory);
    let is_git = crate::project::is_git(directory);
    let now = crate::clock::now_ms();

    let build = |existing: Option<Value>| -> Value {
        let created = existing
            .as_ref()
            .and_then(|value| value.get("time"))
            .and_then(|time| time.get("created"))
            .and_then(Value::as_u64)
            .unwrap_or(now);
        let mut sandboxes: Vec<Value> = existing
            .as_ref()
            .and_then(|value| value.get("sandboxes"))
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        if worktree != directory
            && !sandboxes
                .iter()
                .any(|entry| entry.as_str() == Some(directory))
        {
            sandboxes.push(Value::String(directory.to_string()));
        }
        sandboxes.retain(|entry| {
            entry
                .as_str()
                .map(|path| Path::new(path).exists())
                .unwrap_or(false)
        });
        let mut record = Map::new();
        record.insert(String::from("id"), Value::String(id.clone()));
        record.insert(String::from("worktree"), Value::String(worktree.clone()));
        if is_git {
            record.insert(String::from("vcs"), Value::String(String::from("git")));
        }
        record.insert(String::from("sandboxes"), Value::Array(sandboxes));
        record.insert(
            String::from("time"),
            json!({ "created": created, "updated": now }),
        );
        if let Some(Value::Object(previous)) = existing {
            for (key, value) in previous {
                record.entry(key).or_insert(value);
            }
        }
        Value::Object(record)
    };

    let written =
        crate::session::repository(&state.storage, "write_workspace").and_then(|repository| {
            repository
                .modify_project(&id, &mut |existing| Some(build(existing)))
                .inspect_err(|error| crate::session::warn_store("write_workspace", error))
                .ok()
                .flatten()
        });
    if let Some(record) = written {
        crate::event_hub::publish(
            directory,
            crate::event_kind::EventKind::WorkspaceChanged,
            json!({ "info": record }),
        );
    }

    if is_git {
        crate::file_watcher::ensure(directory, &worktree);
    }
}
