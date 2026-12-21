use axum::Json;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::Response;
use ellmgate_engine_api::Page;
use ellmgate_engine_api::session::FileChangeStatus;
use ellmgate_engine_api::workspace::{
    CreateWorktreeRequest, FileContentEncoding, FileContentType, FilePatch, FileSearchKind,
    ManagedInstructions, ManagedInstructionsState, PatchHunk, RepositoryInstructions,
    TextSearchMatch, TextSearchSubmatch, UpdateWorkspaceRequest, VcsState, Workspace,
    WorkspaceEntry, WorkspaceEntryType, WorkspaceFileChange, WorkspaceFileContent,
    WorkspaceInstructions, WorkspacePaths, WorkspaceWorktree, WorktreeRef,
};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::AppState;
use crate::api_errors::{ApiError, ApiResult, ErrorCode};
use crate::api_v1::body::{Body, data_body};
use crate::api_v1::extract::{OptionalJson, V1Json, V1Query, Workspace as RequestWorkspace};
use crate::api_v1::map::fields::{number, opt_text, strings, text};
use crate::api_v1::map::resources;
use crate::api_v1::page_size::PageSize;

const FILE_SEARCH_PAGE: PageSize = PageSize::new(50, 200);

pub(crate) async fn list_workspaces(
    State(state): State<AppState>,
    V1Query(query): V1Query<crate::session::PageQuery>,
) -> ApiResult<Json<Page<Workspace>>> {
    let (cursor, limit) = query.resolve()?;
    let projects = crate::projects::projects(&state)?;
    let (items, next_cursor) = crate::session::page(projects, cursor, limit);
    Ok(Json(Page {
        data: items.iter().map(resources::workspace).collect(),
        next_cursor,
    }))
}

pub(crate) async fn get_current_workspace(
    State(state): State<AppState>,
    workspace: RequestWorkspace,
) -> ApiResult<Body<Workspace>> {
    let record = crate::projects::current_project(&state, workspace.as_str())?;
    crate::snapshot_queue::warm(&state, workspace.as_str());
    crate::repository_index::warm(workspace.as_str());
    Ok(data_body(resources::workspace(&record)))
}

pub(crate) async fn update_workspace(
    State(state): State<AppState>,
    Path(workspace_id): Path<String>,
    V1Json(request): V1Json<UpdateWorkspaceRequest>,
) -> ApiResult<Body<Workspace>> {
    let input = serde_json::to_value(&request).unwrap_or_else(|_| json!({}));
    let record = crate::projects::update_project(&state, &workspace_id, input)?;
    Ok(data_body(resources::workspace(&record)))
}

pub(crate) async fn get_workspace_paths(workspace: RequestWorkspace) -> Body<WorkspacePaths> {
    let directory = workspace.0;
    let worktree_path = crate::project::worktree_off_runtime(&directory).await;
    let slashed = |path: std::path::PathBuf| path.to_string_lossy().replace('\\', "/");
    data_body(WorkspacePaths {
        home_path: crate::config::home(),
        state_path: slashed(crate::config::state_dir()),
        config_path: slashed(crate::config::config_dir()),
        worktree_path,
        workspace_path: directory,
    })
}

pub(crate) async fn get_workspace_vcs(workspace: RequestWorkspace) -> Body<VcsState> {
    let snapshot =
        crate::blocking::spawn_blocking(move || crate::vcs::vcs_state(workspace.as_str()))
            .await
            .ok();
    data_body(VcsState {
        branch: snapshot
            .as_ref()
            .and_then(|snapshot| snapshot.branch.clone())
            .unwrap_or_default(),
        tracked: snapshot.map(|snapshot| snapshot.tracked),
    })
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PathQuery {
    #[serde(default)]
    path: String,
}

fn entry(value: &Value) -> WorkspaceEntry {
    WorkspaceEntry {
        name: text(value, "name"),
        path: text(value, "path"),
        absolute_path: text(value, "absolute"),
        r#type: match value.get("type").and_then(Value::as_str) {
            Some("directory") => WorkspaceEntryType::Directory,
            _ => WorkspaceEntryType::File,
        },
        ignored: value
            .get("ignored")
            .and_then(Value::as_bool)
            .unwrap_or(false),
    }
}

fn internal() -> ApiError {
    ApiError::new(ErrorCode::InternalError)
}

pub(crate) async fn list_workspace_entries(
    workspace: RequestWorkspace,
    V1Query(query): V1Query<PathQuery>,
) -> ApiResult<Body<Vec<WorkspaceEntry>>> {
    let nodes =
        crate::blocking::spawn_blocking(move || crate::file::list(workspace.as_str(), &query.path))
            .await
            .map_err(|_| internal())?
            .map_err(|_| internal())?;
    Ok(data_body(nodes.iter().map(entry).collect()))
}

fn hunk(value: &Value) -> PatchHunk {
    PatchHunk {
        old_start: number(value, "oldStart"),
        old_lines: number(value, "oldLines"),
        new_start: number(value, "newStart"),
        new_lines: number(value, "newLines"),
        lines: strings(value, "lines"),
    }
}

fn patch(value: Option<&Value>) -> Option<FilePatch> {
    let patch = value.filter(|patch| patch.is_object())?;
    Some(FilePatch {
        old_file_name: text(patch, "oldFileName"),
        new_file_name: text(patch, "newFileName"),
        old_header: opt_text(patch, "oldHeader"),
        new_header: opt_text(patch, "newHeader"),
        hunks: patch
            .get("hunks")
            .and_then(Value::as_array)
            .map(|hunks| hunks.iter().map(hunk).collect())
            .unwrap_or_default(),
        index: opt_text(patch, "index"),
    })
}

fn file_content(value: &Value) -> WorkspaceFileContent {
    let encoded = value.get("encoding").and_then(Value::as_str) == Some("base64");
    WorkspaceFileContent {
        kind: if encoded || value.get("type").and_then(Value::as_str) == Some("binary") {
            FileContentType::Binary
        } else {
            FileContentType::Text
        },
        content: text(value, "content"),
        diff: opt_text(value, "diff"),
        patch: patch(value.get("patch")),
        encoding: encoded.then_some(FileContentEncoding::Base64),
        media_type: opt_text(value, "mimeType"),
    }
}

pub(crate) async fn read_workspace_file(
    workspace: RequestWorkspace,
    V1Query(query): V1Query<PathQuery>,
) -> ApiResult<Body<WorkspaceFileContent>> {
    let content =
        crate::blocking::spawn_blocking(move || crate::file::read(workspace.as_str(), &query.path))
            .await
            .map_err(|_| internal())?
            .map_err(|_| ApiError::not_found("file"))?;
    Ok(data_body(file_content(&content)))
}

fn change(value: &Value) -> WorkspaceFileChange {
    WorkspaceFileChange {
        path: text(value, "path"),
        lines_added: number(value, "added"),
        lines_removed: number(value, "removed"),
        status: match value.get("status").and_then(Value::as_str) {
            Some("added") => FileChangeStatus::Added,
            Some("deleted") => FileChangeStatus::Deleted,
            _ => FileChangeStatus::Modified,
        },
    }
}

pub(crate) async fn list_workspace_changes(
    workspace: RequestWorkspace,
) -> Body<Vec<WorkspaceFileChange>> {
    let changes = crate::blocking::spawn_blocking(move || crate::file::status(workspace.as_str()))
        .await
        .unwrap_or_default();
    data_body(changes.iter().map(change).collect())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct TextQuery {
    query: String,
}

fn text_match(value: &Value) -> TextSearchMatch {
    let nested = |key: &str| {
        value
            .get(key)
            .map(|inner| text(inner, "text"))
            .unwrap_or_default()
    };
    TextSearchMatch {
        path: nested("path"),
        line_text: nested("lines").trim_end_matches(['\n', '\r']).to_string(),
        line_number: number(value, "line_number"),
        byte_offset: number(value, "absolute_offset"),
        submatches: value
            .get("submatches")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .map(|item| TextSearchSubmatch {
                        text: item
                            .get("match")
                            .map(|found| text(found, "text"))
                            .unwrap_or_default(),
                        start: number(item, "start"),
                        end: number(item, "end"),
                    })
                    .collect()
            })
            .unwrap_or_default(),
    }
}

pub(crate) async fn search_workspace_text(
    workspace: RequestWorkspace,
    V1Query(query): V1Query<TextQuery>,
) -> ApiResult<Body<Vec<TextSearchMatch>>> {
    if regex::bytes::Regex::new(&query.query).is_err() {
        return Err(ApiError::invalid_request(
            "query",
            "Use a valid regular expression",
        ));
    }
    let matches = crate::blocking::spawn_blocking(move || {
        crate::file::find_text(workspace.as_str(), &query.query)
    })
    .await
    .map_err(|_| internal())?
    .ok_or_else(internal)?;
    Ok(data_body(matches.iter().map(text_match).collect()))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct FileQuery {
    query: String,
    kind: Option<FileSearchKind>,
    limit: Option<usize>,
    session_id: Option<String>,
}

pub(crate) async fn search_workspace_files(
    workspace: RequestWorkspace,
    V1Query(query): V1Query<FileQuery>,
) -> ApiResult<Body<Vec<String>>> {
    if let Some(session_id) = &query.session_id {
        crate::ids::require(session_id, crate::ids::IdKind::Session, "sessionId")?;
    }
    let kind = match query.kind {
        Some(FileSearchKind::File) | None => "file",
        Some(FileSearchKind::Directory) => "directory",
        Some(FileSearchKind::Any) => "all",
    };
    let limit = FILE_SEARCH_PAGE.of(query.limit)?;
    let found = crate::blocking::spawn_blocking(move || {
        let root = crate::file::search_root(workspace.as_str(), query.session_id.as_deref());
        crate::file::find_files(&root, &query.query, limit, Some(kind), None)
    })
    .await
    .map_err(|_| internal())?;
    Ok(data_body(
        found
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_string)
            .collect(),
    ))
}

fn worktree_ref(path: String) -> Option<WorktreeRef> {
    let name = std::path::Path::new(&path)
        .file_name()?
        .to_str()?
        .to_string();
    crate::ids::IdKind::Worktree
        .accepts(&name)
        .then_some(WorktreeRef { name, path })
}

pub(crate) async fn list_worktrees(
    State(state): State<AppState>,
    workspace: RequestWorkspace,
    V1Query(query): V1Query<crate::session::PageQuery>,
) -> ApiResult<Json<Page<WorktreeRef>>> {
    let (cursor, limit) = query.resolve()?;
    let worktrees: Vec<WorktreeRef> = crate::projects::worktree_paths(&state, workspace.as_str())?
        .into_iter()
        .filter_map(worktree_ref)
        .collect();
    let (data, next_cursor) = crate::session::page(worktrees, cursor, limit);
    Ok(Json(Page { data, next_cursor }))
}

pub(crate) async fn create_worktree(
    workspace: RequestWorkspace,
    OptionalJson(request): OptionalJson<Option<CreateWorktreeRequest>>,
) -> ApiResult<Response> {
    let input = request
        .map(|request| serde_json::to_value(request).unwrap_or_else(|_| json!({})))
        .unwrap_or_else(|| json!({}));
    let created = crate::worktree::create_worktree(workspace.0, input).await?;
    let worktree = WorkspaceWorktree {
        name: text(&created, "name"),
        branch: text(&created, "branch"),
        path: text(&created, "directory"),
    };
    let name = worktree.name.clone();
    Ok(crate::api_v1::body::created(
        &["workspaces", "current", "worktrees", name.as_str()],
        worktree,
    ))
}

fn named_input(workspace: &RequestWorkspace, name: &str) -> Value {
    json!({ "directory": crate::worktree::named_directory(workspace.as_str(), name) })
}

pub(crate) async fn delete_worktree(
    workspace: RequestWorkspace,
    Path(name): Path<String>,
) -> ApiResult<StatusCode> {
    let input = named_input(&workspace, &name);
    crate::worktree::remove_worktree(workspace.0, input).await?;
    Ok(StatusCode::NO_CONTENT)
}

pub(crate) async fn reset_worktree(
    workspace: RequestWorkspace,
    Path(name): Path<String>,
) -> ApiResult<StatusCode> {
    let input = named_input(&workspace, &name);
    crate::worktree::reset_worktree(workspace.0, input).await?;
    Ok(StatusCode::NO_CONTENT)
}

fn managed(value: &Value) -> ManagedInstructions {
    ManagedInstructions {
        state: match value.get("state").and_then(Value::as_str) {
            Some("none") => ManagedInstructionsState::None,
            Some("removed") => ManagedInstructionsState::Removed,
            Some("invalid") => ManagedInstructionsState::Invalid,
            Some("assigned") => ManagedInstructionsState::Assigned,
            _ => ManagedInstructionsState::Unavailable,
        },
        template_name: opt_text(value, "templateName"),
        sha256: opt_text(value, "sha256"),
    }
}

fn repository(value: &Value) -> Option<RepositoryInstructions> {
    let repository = value.as_object()?;
    let value = Value::Object(repository.clone());
    Some(RepositoryInstructions {
        worktree_path: text(&value, "worktree"),
        repo_key: text(&value, "repoKey"),
        file_sha256: opt_text(&value, "fileSha256"),
        in_sync: value
            .get("inSync")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        state: value
            .get("state")
            .and_then(crate::agents_md_state::RepoState::from_value)
            .map(|state| state.to_api()),
        backup_dir: text(&value, "backupDir"),
    })
}

pub(crate) async fn get_workspace_instructions(
    workspace: RequestWorkspace,
) -> Body<WorkspaceInstructions> {
    let status = crate::agents_md::instructions(workspace.0).await;
    data_body(WorkspaceInstructions {
        managed: managed(status.get("managed").unwrap_or(&Value::Null)),
        repository: status.get("repository").and_then(repository),
    })
}

#[cfg(test)]
#[path = "workspaces_tests.rs"]
mod tests;
