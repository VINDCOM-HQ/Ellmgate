use std::collections::HashSet;
use std::path::PathBuf;

use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use axum::response::{IntoResponse, Json, Response};
use serde_json::{Map, Value, json};

use super::handlers::parse_body;
use super::{assemble_messages, modify_session, publish_session, session_record};
use crate::AppState;
use crate::config;
use crate::ids;
use crate::store::RepoError;
use crate::tree_capture::{ChangedFiles, UndoOutcome};

fn part_type(part: &Value) -> &str {
    part.get("type").and_then(Value::as_str).unwrap_or("")
}

fn capture_root(state: &AppState) -> Option<PathBuf> {
    crate::tree_capture::root_for(&state.storage)
}

fn clear_revert(session: &mut Value) -> bool {
    if let Value::Object(map) = session {
        map.remove("revert");
        if let Some(time) = map.get_mut("time").and_then(Value::as_object_mut) {
            time.insert(String::from("updated"), json!(crate::clock::now_ms()));
        }
    }
    true
}

pub async fn session_unrevert(
    State(state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Response {
    let directory = config::request_directory(&headers);
    let Some(session) = session_record(&state, &directory, &id) else {
        return crate::not_found::response("session");
    };
    let Some(revert) = session.get("revert").filter(|value| !value.is_null()) else {
        return Json(session).into_response();
    };
    if let Some(snapshot) = revert
        .get("snapshot")
        .and_then(Value::as_str)
        .map(str::to_string)
    {
        let Some(root) = capture_root(&state) else {
            return RepoError::Locked.into_response();
        };
        crate::snapshot_queue::settle_directory(&state, &directory).await;
        let worktree = crate::project::worktree_off_runtime(&directory).await;
        let directory = directory.clone();
        let _ = crate::blocking::spawn_blocking(move || {
            crate::tree_capture::restore(&root, &worktree, &directory, &snapshot)
        })
        .await;
    }
    let Some(updated) = modify_session(&state, &directory, &id, &mut clear_revert) else {
        return crate::not_found::response("session");
    };
    publish_session(
        &directory,
        crate::event_kind::EventKind::SessionChanged,
        &updated,
    );
    Json(updated).into_response()
}

fn revert_target(input: &Value) -> Result<(), ids::InvalidId> {
    ids::optional_field(input, "messageId", ids::IdKind::Message)?;
    ids::optional_field(input, "partId", ids::IdKind::Part)
}

fn patch_of(part: &Value) -> ChangedFiles {
    ChangedFiles {
        hash: part
            .get("hash")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
        files: part
            .get("files")
            .and_then(Value::as_array)
            .map(|files| {
                files
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default(),
    }
}

struct RevertPlan {
    message_id: String,
    part_id: Option<String>,
    patches: Vec<ChangedFiles>,
}

fn plan_revert(
    all: &[Value],
    target_message: &str,
    target_part: Option<&str>,
) -> Option<RevertPlan> {
    let mut plan: Option<RevertPlan> = None;
    let mut last_user: Option<String> = None;
    for message in all {
        let info = message.get("info").cloned().unwrap_or(Value::Null);
        let message_id = info.get("id").and_then(Value::as_str).unwrap_or_default();
        if info.get("role").and_then(Value::as_str) == Some("user") {
            last_user = Some(message_id.to_string());
        }
        let empty = Vec::new();
        let parts = message
            .get("parts")
            .and_then(Value::as_array)
            .unwrap_or(&empty);
        let mut remaining_useful = false;
        for part in parts {
            if let Some(found) = plan.as_mut() {
                if part_type(part) == "patch" {
                    found.patches.push(patch_of(part));
                }
                continue;
            }
            let part_id = part.get("id").and_then(Value::as_str);
            let is_target = (message_id == target_message && target_part.is_none())
                || (target_part.is_some() && part_id == target_part);
            if is_target {
                let keep_part = if remaining_useful { target_part } else { None };
                plan = Some(RevertPlan {
                    message_id: match (&keep_part, &last_user) {
                        (None, Some(user)) => user.clone(),
                        _ => message_id.to_string(),
                    },
                    part_id: keep_part.map(str::to_string),
                    patches: Vec::new(),
                });
            }
            if matches!(part_type(part), "text" | "tool") {
                remaining_useful = true;
            }
        }
    }
    plan
}

const MAX_REPORTED_FAILED_FILES: usize = 50;

fn revert_failure(result: &UndoOutcome) -> Response {
    for (file, reason) in &result.failed {
        tracing::warn!(file = %file, reason = %reason, "a file could not be reverted");
    }
    let failed_files: Vec<Value> = result
        .failed
        .iter()
        .take(MAX_REPORTED_FAILED_FILES)
        .map(|(file, _)| Value::String(file.clone()))
        .collect();
    crate::api_errors::ApiError::new(crate::api_errors::ErrorCode::RevertFailed)
        .with_detail("failedFiles", Value::Array(failed_files))
        .into_response()
}

async fn undo_files(
    root: PathBuf,
    worktree: String,
    directory: String,
    existing: Option<String>,
    patches: Vec<ChangedFiles>,
) -> (Option<String>, UndoOutcome) {
    crate::blocking::spawn_blocking(move || {
        let snapshot =
            existing.or_else(|| crate::tree_capture::capture(&root, &worktree, &directory));
        let result = crate::tree_capture::undo(&root, &worktree, &directory, &patches);
        if !result.ok
            && let Some(snapshot) = &snapshot
        {
            crate::tree_capture::restore(&root, &worktree, &directory, snapshot);
        }
        (snapshot, result)
    })
    .await
    .unwrap_or_else(|_| {
        (
            None,
            UndoOutcome {
                ok: true,
                failed: Vec::new(),
            },
        )
    })
}

pub async fn session_revert(
    State(state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let input = parse_body(&body);
    if let Err(rejection) = revert_target(&input) {
        return rejection.into_response();
    }
    let directory = config::request_directory(&headers);
    let Some(session) = session_record(&state, &directory, &id) else {
        return crate::not_found::response("session");
    };
    let Some(target_message) = input.get("messageId").and_then(Value::as_str) else {
        return Json(session).into_response();
    };
    crate::snapshot_queue::settle_directory(&state, &directory).await;
    let all = assemble_messages(&state, &directory, &id);
    let Some(plan) = plan_revert(
        &all,
        target_message,
        input.get("partId").and_then(Value::as_str),
    ) else {
        return Json(session).into_response();
    };
    let Some(root) = capture_root(&state) else {
        return RepoError::Locked.into_response();
    };
    let existing = session
        .get("revert")
        .and_then(|revert| revert.get("snapshot"))
        .and_then(Value::as_str)
        .map(str::to_string);
    let worktree = crate::project::worktree_off_runtime(&directory).await;
    let (snapshot, result) =
        undo_files(root, worktree, directory.clone(), existing, plan.patches).await;
    if !result.ok {
        return revert_failure(&result);
    }
    let mut revert = Map::new();
    revert.insert(String::from("messageId"), json!(plan.message_id));
    if let Some(part) = plan.part_id {
        revert.insert(String::from("partId"), json!(part));
    }
    if let Some(snapshot) = &snapshot {
        revert.insert(String::from("snapshot"), json!(snapshot));
    }
    let Some(updated) = modify_session(&state, &directory, &id, &mut |record| {
        if let Value::Object(map) = record {
            map.insert(String::from("revert"), Value::Object(revert.clone()));
            if let Some(time) = map.get_mut("time").and_then(Value::as_object_mut) {
                time.insert(String::from("updated"), json!(crate::clock::now_ms()));
            }
        }
        true
    }) else {
        return crate::not_found::response("session");
    };
    publish_session(
        &directory,
        crate::event_kind::EventKind::SessionChanged,
        &updated,
    );
    Json(updated).into_response()
}

fn compute_diff(
    root: &std::path::Path,
    worktree: &str,
    directory: &str,
    messages: &[Value],
) -> Vec<Value> {
    let snapshot_of = |message: &Value, kind: &str| -> Option<String> {
        message
            .get("parts")
            .and_then(Value::as_array)?
            .iter()
            .find(|part| {
                part.get("type").and_then(Value::as_str) == Some(kind)
                    && part.get("snapshot").and_then(Value::as_str).is_some()
            })
            .and_then(|part| part.get("snapshot").and_then(Value::as_str))
            .map(str::to_string)
    };
    let from = messages
        .iter()
        .find_map(|message| snapshot_of(message, "step-start"));
    let to = messages
        .iter()
        .rev()
        .find_map(|message| snapshot_of(message, "step-finish"));
    match (from, to) {
        (Some(from), Some(to)) => {
            crate::tree_capture::diff_between(root, worktree, directory, &from, &to)
        }
        _ => Vec::new(),
    }
}

fn snapshots_tracked(directory: &str) -> bool {
    let config = crate::config_get::config_get_internal(directory);
    match config.get("snapshot") {
        None => true,
        Some(Value::Bool(flag)) => *flag,
        Some(Value::Object(map)) => map.get("enabled") != Some(&Value::Bool(false)),
        _ => true,
    }
}

fn patched_files(range: &[Value]) -> HashSet<String> {
    range
        .iter()
        .filter_map(|message| message.get("parts").and_then(Value::as_array))
        .flatten()
        .filter(|part| part.get("type").and_then(Value::as_str) == Some("patch"))
        .filter_map(|part| part.get("files").and_then(Value::as_array))
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_string)
        .collect()
}

pub async fn session_revert_preview(
    State(state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let input = parse_body(&body);
    if let Err(rejection) = ids::optional_field(&input, "messageId", ids::IdKind::Message) {
        return rejection.into_response();
    }
    let directory = config::request_directory(&headers);
    let message_id = input.get("messageId").and_then(Value::as_str).unwrap_or("");
    let tracked = snapshots_tracked(&directory);
    if tracked {
        crate::snapshot_queue::settle_directory(&state, &directory).await;
    }
    let all = assemble_messages(&state, &directory, &id);
    let Some(target_idx) = all.iter().position(|message| {
        message
            .get("info")
            .and_then(|info| info.get("id"))
            .and_then(Value::as_str)
            == Some(message_id)
    }) else {
        return Json(json!({ "messageCount": 0, "fileCount": 0, "diffs": [], "tracked": tracked }))
            .into_response();
    };
    let range = &all[target_idx..];
    let diffs = match (tracked, crate::tree_capture::root_for(&state.storage)) {
        (true, Some(root)) => {
            let messages = range.to_vec();
            let directory = directory.clone();
            crate::blocking::spawn_blocking(move || {
                let worktree = crate::project::worktree(&directory);
                compute_diff(&root, &worktree, &directory, &messages)
            })
            .await
            .unwrap_or_default()
        }
        _ => Vec::new(),
    };
    Json(json!({
        "messageCount": range.len().saturating_sub(1),
        "fileCount": patched_files(range).len(),
        "diffs": diffs,
        "tracked": tracked,
    }))
    .into_response()
}

#[cfg(test)]
#[path = "revert_tests.rs"]
mod tests;
