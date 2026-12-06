use std::path::Path;

use serde_json::Value;

use crate::AppState;
use crate::api_errors::{ApiError, ApiResult};
use crate::config;
use crate::project;

fn existing_paths(project: &Value, is_present: fn(&Path) -> bool) -> Vec<Value> {
    project
        .get("sandboxes")
        .and_then(Value::as_array)
        .map(|sandboxes| {
            sandboxes
                .iter()
                .filter(|entry| entry.as_str().map(Path::new).is_some_and(is_present))
                .cloned()
                .collect()
        })
        .unwrap_or_default()
}

fn with_live_sandboxes(project: Value) -> Value {
    let filtered = existing_paths(&project, Path::exists);
    match project {
        Value::Object(map) => {
            let mut updated = map;
            updated.insert(String::from("sandboxes"), Value::Array(filtered));
            Value::Object(updated)
        }
        other => other,
    }
}

pub(crate) fn project_record(state: &AppState, project_id: &str) -> ApiResult<Option<Value>> {
    let repository = state.storage.repository()?;
    Ok(repository.project(project_id)?)
}

pub(crate) fn projects(state: &AppState) -> ApiResult<Vec<Value>> {
    let repository = state.storage.repository()?;
    Ok(repository
        .projects()?
        .into_iter()
        .map(with_live_sandboxes)
        .collect())
}

pub(crate) fn current_project(state: &AppState, directory: &str) -> ApiResult<Value> {
    let project_id = project::resolve_project_id(directory);
    project_record(state, &project_id)?.ok_or_else(|| ApiError::not_found("workspace"))
}

pub(crate) fn worktree_paths(state: &AppState, directory: &str) -> ApiResult<Vec<String>> {
    let project_id = project::resolve_project_id(directory);
    let Some(project) = project_record(state, &project_id)? else {
        return Ok(Vec::new());
    };
    Ok(existing_paths(&project, Path::is_dir)
        .iter()
        .filter_map(Value::as_str)
        .map(str::to_string)
        .collect())
}

pub(crate) fn update_project(state: &AppState, project_id: &str, input: Value) -> ApiResult<Value> {
    let repository = state.storage.repository()?;
    let updated = repository.modify_project(project_id, &mut |existing| {
        let mut merged = config::merge_deep(existing?, input.clone());
        if let Value::Object(map) = &mut merged {
            map.insert(String::from("id"), Value::String(project_id.to_string()));
        }
        Some(merged)
    })?;
    let merged = updated.ok_or_else(|| ApiError::not_found("workspace"))?;
    crate::event_hub::publish(
        "",
        crate::event_kind::EventKind::WorkspaceChanged,
        merged.clone(),
    );
    Ok(merged)
}
