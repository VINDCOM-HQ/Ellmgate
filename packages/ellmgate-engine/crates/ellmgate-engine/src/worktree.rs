use std::path::{Path, PathBuf};

use serde_json::{Value, json};

use crate::clock;

use crate::event_hub;
use crate::project;
use crate::storage::Storage;

pub struct WorktreeError {
    name: &'static str,
    message: String,
}

impl WorktreeError {
    fn new(name: &'static str, message: impl Into<String>) -> Self {
        Self {
            name,
            message: message.into(),
        }
    }
}

impl WorktreeError {
    fn reason(&self) -> &'static str {
        match self.name {
            "WorktreeNameGenerationFailedError" => "name_unavailable",
            "WorktreeNotGitError" => "not_git",
            "WorktreeCreateFailedError" => "create_failed",
            "WorktreeRemoveFailedError" => "remove_failed",
            "WorktreeResetFailedError" => "reset_failed",
            _ => "failed",
        }
    }
}

impl From<WorktreeError> for crate::api_errors::ApiError {
    fn from(error: WorktreeError) -> Self {
        tracing::warn!(kind = error.name, detail = %error.message, "worktree operation refused");
        Self::new(crate::api_errors::ErrorCode::WorktreeFailed)
            .with_detail("reason", Value::String(error.reason().to_string()))
    }
}

struct GitOutput {
    code: i32,
    stdout: String,
    stderr: String,
}

fn run_git(args: &[&str], cwd: &str) -> GitOutput {
    match crate::tools::trusted_program::git_command()
        .and_then(|mut program| program.args(args).current_dir(cwd).output())
    {
        Ok(output) => GitOutput {
            code: output.status.code().unwrap_or(-1),
            stdout: String::from_utf8_lossy(&output.stdout).to_string(),
            stderr: String::from_utf8_lossy(&output.stderr).to_string(),
        },
        Err(_) => GitOutput {
            code: -1,
            stdout: String::new(),
            stderr: String::new(),
        },
    }
}

fn output_text(input: &str) -> String {
    input.trim().to_string()
}

fn error_text(result: &GitOutput) -> String {
    [output_text(&result.stderr), output_text(&result.stdout)]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

fn random_name() -> String {
    crate::slug::create()
}

fn slug(input: &str) -> String {
    let lowered = input.trim().to_lowercase();
    let mut replaced = String::with_capacity(lowered.len());
    let mut prev_dash = false;
    for ch in lowered.chars() {
        if ch.is_ascii_lowercase() || ch.is_ascii_digit() {
            replaced.push(ch);
            prev_dash = false;
        } else if !prev_dash {
            replaced.push('-');
            prev_dash = true;
        }
    }
    replaced.trim_matches('-').to_string()
}

fn exists(target: &str) -> bool {
    Path::new(target).symlink_metadata().is_ok()
}

fn canonical(input: &str) -> String {
    let abs = std::path::absolute(input).unwrap_or_else(|_| PathBuf::from(input));
    let real = std::fs::canonicalize(&abs).unwrap_or(abs);
    let normalized = real.to_string_lossy().to_string();
    if cfg!(target_os = "windows") {
        normalized.to_lowercase()
    } else {
        normalized
    }
}

struct WorktreeInfo {
    name: String,
    branch: String,
    directory: String,
}

fn candidate(
    worktree: &str,
    root: &Path,
    base: Option<&str>,
) -> Result<WorktreeInfo, WorktreeError> {
    for attempt in 0..26 {
        let name = match base {
            Some(base) => {
                if attempt == 0 {
                    base.to_string()
                } else {
                    format!("{base}-{}", random_name())
                }
            }
            None => random_name(),
        };
        let branch = format!("ellmgate/{name}");
        let directory = root.join(&name);
        let directory_str = directory.to_string_lossy().to_string();

        if exists(&directory_str) {
            continue;
        }

        let reference = format!("refs/heads/{branch}");
        let branch_check = run_git(&["show-ref", "--verify", "--quiet", &reference], worktree);
        if branch_check.code == 0 {
            continue;
        }

        return Ok(WorktreeInfo {
            name,
            branch,
            directory: directory_str,
        });
    }
    Err(WorktreeError::new(
        "WorktreeNameGenerationFailedError",
        "Failed to generate a unique worktree name",
    ))
}

fn parse_worktree_entries(stdout: &str) -> Vec<(Option<String>, Option<String>)> {
    let mut entries: Vec<(Option<String>, Option<String>)> = Vec::new();
    for raw in stdout.split('\n') {
        let line = raw.trim();
        if line.is_empty() {
            continue;
        }
        if let Some(rest) = line.strip_prefix("worktree ") {
            let printed = rest.trim();
            let path = crate::git_path::native(printed).unwrap_or_else(|| printed.to_string());
            entries.push((Some(path), None));
            continue;
        }
        let Some(current) = entries.last_mut() else {
            continue;
        };
        if let Some(rest) = line.strip_prefix("branch ") {
            current.1 = Some(rest.trim().to_string());
        }
    }
    entries
}

fn find_entry(
    entries: &[(Option<String>, Option<String>)],
    target: &str,
) -> Option<(String, Option<String>)> {
    for (path, branch) in entries {
        let Some(path) = path else {
            continue;
        };
        if canonical(path) == target {
            return Some((path.clone(), branch.clone()));
        }
    }
    None
}

fn update_sandboxes(project_id: &str, change: &dyn Fn(Vec<Value>) -> Vec<Value>) {
    let Ok(storage) = Storage::resolve() else {
        return;
    };
    let Some(repository) = crate::session::repository(&storage, "write_workspace") else {
        return;
    };
    let updated = repository.modify_project(project_id, &mut |existing| {
        let mut project = existing?;
        let map = project.as_object_mut()?;
        let sandboxes = map
            .get("sandboxes")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        map.insert(String::from("sandboxes"), Value::Array(change(sandboxes)));
        if let Some(Value::Object(time)) = map.get_mut("time") {
            time.insert(String::from("updated"), json!(clock::now_ms()));
        }
        Some(project)
    });
    match updated {
        Ok(Some(project)) => {
            event_hub::publish("", crate::event_kind::EventKind::WorkspaceChanged, project)
        }
        Ok(None) => {}
        Err(error) => crate::session::warn_store("write_workspace", &error),
    }
}

fn add_sandbox(project_id: &str, directory: &str) {
    update_sandboxes(project_id, &|sandboxes| {
        let present = sandboxes
            .iter()
            .any(|entry| entry.as_str() == Some(directory));
        let added = (!present).then(|| Value::String(directory.to_string()));
        sandboxes.into_iter().chain(added).collect()
    });
}

fn remove_sandbox(project_id: &str, directory: &str) {
    update_sandboxes(project_id, &|sandboxes| {
        sandboxes
            .into_iter()
            .filter(|entry| entry.as_str() != Some(directory))
            .collect()
    });
}

const START_COMMAND_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(600);

fn run_start_command(directory: &str, command: &str) -> i32 {
    let (shell, profile) = if cfg!(target_os = "windows") {
        (
            "cmd.exe",
            crate::tools::shell_invocation::ShellProfile::Plain,
        )
    } else {
        (
            "bash",
            crate::tools::shell_invocation::ShellProfile::WithUserRc,
        )
    };
    let Ok(shell) = crate::tools::trusted_program::shell_program(shell) else {
        return -1;
    };
    let outcome = crate::tools::governed_shell::run(&crate::tools::governed_shell::ShellRun {
        shell: &shell,
        command,
        profile,
        positional: &[],
        extra_env: &[],
        base_env: None,
        workspace: directory,
        cwd: directory,
        web_policy_directory: Some(directory),
        timeout: Some(START_COMMAND_TIMEOUT),
        cancel: None,
        stop_session: None,
        background_owner: None,
    });
    crate::tools::governed_shell::audit_shell_execution(
        directory,
        "worktree-start",
        command,
        &outcome,
    );
    outcome.ok().and_then(|ran| ran.exit_code).unwrap_or(-1)
}

fn run_start_scripts(directory: &str, project_id: &str, extra: &str) {
    let Ok(storage) = Storage::resolve() else {
        return;
    };
    let startup = crate::session::repository(&storage, "read_workspace")
        .and_then(|repository| repository.project(project_id).ok().flatten())
        .and_then(|project| {
            project
                .get("commands")
                .and_then(|commands| commands.get("start"))
                .and_then(Value::as_str)
                .map(str::to_string)
        })
        .unwrap_or_default();
    let startup = startup.trim();
    if !startup.is_empty() && run_start_command(directory, startup) != 0 {
        return;
    }
    let extra = extra.trim();
    if !extra.is_empty() {
        let _ = run_start_command(directory, extra);
    }
}

const MAX_WORKTREE_NAME_INPUT_BYTES: usize = 256;

fn requested_name(input: &Value) -> Result<Option<String>, crate::ids::InvalidId> {
    let invalid = || crate::ids::InvalidId::new("name");
    let raw = match input.get("name") {
        None | Some(Value::Null) => return Ok(None),
        Some(Value::String(raw)) => raw,
        Some(_) => return Err(invalid()),
    };
    if raw.trim().is_empty() {
        return Ok(None);
    }
    if raw.len() > MAX_WORKTREE_NAME_INPUT_BYTES || raw.chars().any(char::is_control) {
        return Err(invalid());
    }
    let name = slug(raw);
    crate::ids::require(&name, crate::ids::IdKind::Worktree, "name")?;
    Ok(Some(name))
}

pub fn create(directory: &str, base: Option<&str>, input: &Value) -> Result<Value, WorktreeError> {
    let worktree = project::worktree(directory);
    if !project::is_git(&worktree) {
        return Err(WorktreeError::new(
            "WorktreeNotGitError",
            "Worktrees are only supported for git projects",
        ));
    }
    let project_id = project::resolve_project_id(directory);
    let root = worktree_root(&project_id);
    let _ = std::fs::create_dir_all(&root);

    let info = candidate(&worktree, &root, base)?;

    let created = run_git(
        &[
            "worktree",
            "add",
            "--no-checkout",
            "-b",
            &info.branch,
            &info.directory,
        ],
        &worktree,
    );
    if created.code != 0 {
        let message = error_text(&created);
        return Err(WorktreeError::new(
            "WorktreeCreateFailedError",
            if message.is_empty() {
                String::from("Failed to create git worktree")
            } else {
                message
            },
        ));
    }

    add_sandbox(&project_id, &info.directory);

    let extra = input
        .get("startCommand")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .to_string();
    let worktree_directory = info.directory.clone();
    let name = info.name.clone();
    let branch = info.branch.clone();
    let project_for_scripts = project_id.clone();
    std::thread::spawn(move || {
        let populated = run_git(&["reset", "--hard"], &worktree_directory);
        if populated.code != 0 {
            tracing::warn!(
                code = populated.code,
                detail = %error_text(&populated),
                "the new worktree could not be populated"
            );
            event_hub::publish(
                &worktree_directory,
                crate::event_kind::EventKind::WorktreeCreationFailed,
                json!({ "reason": "populate_failed" }),
            );
            return;
        }
        event_hub::publish(
            &worktree_directory,
            crate::event_kind::EventKind::WorktreeCreated,
            json!({ "name": name, "branch": branch }),
        );
        run_start_scripts(&worktree_directory, &project_for_scripts, &extra);
    });

    Ok(json!({
        "name": info.name,
        "branch": info.branch,
        "directory": info.directory
    }))
}

fn worktree_root(project_id: &str) -> PathBuf {
    crate::storage::data_dir().join("worktree").join(project_id)
}

fn remove_failed(message: &str) -> WorktreeError {
    WorktreeError::new("WorktreeRemoveFailedError", message)
}

fn requested_directory(input: &Value) -> Result<&str, WorktreeError> {
    input
        .get("directory")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| remove_failed("Worktree directory is required"))
}

fn require_removable(requested: &str) -> Result<(), WorktreeError> {
    ellmgate_safe_remove::check_removal_target(Path::new(requested))
        .map(|_| ())
        .map_err(|_| remove_failed("Worktree directory cannot be removed"))
}

pub fn remove(directory: &str, input: &Value) -> Result<Value, WorktreeError> {
    let worktree = project::worktree(directory);
    if !project::is_git(&worktree) {
        return Err(WorktreeError::new(
            "WorktreeNotGitError",
            "Worktrees are only supported for git projects",
        ));
    }
    let requested = requested_directory(input)?;
    require_removable(requested)?;
    let target = canonical(requested);
    if Path::new(&canonical(&worktree)).starts_with(&target) {
        return Err(remove_failed("Cannot remove the primary workspace"));
    }

    let list = run_git(&["worktree", "list", "--porcelain"], &worktree);
    if list.code != 0 {
        return Err(WorktreeError::new(
            "WorktreeRemoveFailedError",
            fallback(&list, "Failed to read git worktrees"),
        ));
    }
    let entries = parse_worktree_entries(&list.stdout);
    let entry = find_entry(&entries, &target);

    let Some((path, branch)) = entry else {
        return Err(remove_failed("Worktree not found"));
    };

    let removed = run_git(&["worktree", "remove", "--force", &path], &worktree);
    if removed.code != 0 {
        return Err(WorktreeError::new(
            "WorktreeRemoveFailedError",
            fallback(&removed, "Failed to remove git worktree"),
        ));
    }

    if let Some(branch) = branch {
        let branch = branch
            .strip_prefix("refs/heads/")
            .unwrap_or(&branch)
            .to_string();
        if !branch.is_empty() {
            let deleted = run_git(&["branch", "-D", &branch], &worktree);
            if deleted.code != 0 {
                return Err(WorktreeError::new(
                    "WorktreeRemoveFailedError",
                    fallback(&deleted, "Failed to delete worktree branch"),
                ));
            }
        }
    }

    Ok(Value::Bool(true))
}

pub fn reset(directory: &str, input: &Value) -> Result<Value, WorktreeError> {
    let worktree = project::worktree(directory);
    if !project::is_git(&worktree) {
        return Err(WorktreeError::new(
            "WorktreeNotGitError",
            "Worktrees are only supported for git projects",
        ));
    }
    let target_directory = input
        .get("directory")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let target_directory = canonical(target_directory);
    let primary = canonical(&worktree);
    if target_directory == primary {
        return Err(WorktreeError::new(
            "WorktreeResetFailedError",
            "Cannot reset the primary workspace",
        ));
    }

    let list = run_git(&["worktree", "list", "--porcelain"], &worktree);
    if list.code != 0 {
        return Err(WorktreeError::new(
            "WorktreeResetFailedError",
            fallback(&list, "Failed to read git worktrees"),
        ));
    }
    let entries = parse_worktree_entries(&list.stdout);
    let Some((worktree_path, _)) = find_entry(&entries, &target_directory) else {
        return Err(WorktreeError::new(
            "WorktreeResetFailedError",
            "Worktree not found",
        ));
    };

    let remote_list = run_git(&["remote"], &worktree);
    if remote_list.code != 0 {
        return Err(WorktreeError::new(
            "WorktreeResetFailedError",
            fallback(&remote_list, "Failed to list git remotes"),
        ));
    }
    let remotes: Vec<String> = remote_list
        .stdout
        .split('\n')
        .map(|line| line.trim().to_string())
        .filter(|line| !line.is_empty())
        .collect();
    let remote = if remotes.iter().any(|r| r == "origin") {
        "origin".to_string()
    } else if remotes.len() == 1 {
        remotes[0].clone()
    } else if remotes.iter().any(|r| r == "upstream") {
        "upstream".to_string()
    } else {
        String::new()
    };

    let remote_ref = if remote.is_empty() {
        String::new()
    } else {
        let head = run_git(
            &["symbolic-ref", &format!("refs/remotes/{remote}/HEAD")],
            &worktree,
        );
        if head.code == 0 {
            output_text(&head.stdout)
        } else {
            String::new()
        }
    };
    let remote_target = remote_ref
        .strip_prefix("refs/remotes/")
        .unwrap_or("")
        .to_string();
    let remote_prefix = format!("{remote}/");
    let remote_branch = if !remote.is_empty() && remote_target.starts_with(&remote_prefix) {
        remote_target[remote_prefix.len()..].to_string()
    } else {
        String::new()
    };

    let main_check = run_git(
        &["show-ref", "--verify", "--quiet", "refs/heads/main"],
        &worktree,
    );
    let master_check = run_git(
        &["show-ref", "--verify", "--quiet", "refs/heads/master"],
        &worktree,
    );
    let local_branch = if main_check.code == 0 {
        "main"
    } else if master_check.code == 0 {
        "master"
    } else {
        ""
    };

    let target = if !remote_branch.is_empty() {
        format!("{remote}/{remote_branch}")
    } else {
        local_branch.to_string()
    };
    if target.is_empty() {
        return Err(WorktreeError::new(
            "WorktreeResetFailedError",
            "Default branch not found",
        ));
    }

    if !remote_branch.is_empty() {
        let fetch = run_git(&["fetch", &remote, &remote_branch], &worktree);
        if fetch.code != 0 {
            return Err(WorktreeError::new(
                "WorktreeResetFailedError",
                fallback(&fetch, &format!("Failed to fetch {target}")),
            ));
        }
    }

    let steps: [(&[&str], &str); 6] = [
        (
            &["reset", "--hard", &target],
            "Failed to reset worktree to target",
        ),
        (&["clean", "-fdx"], "Failed to clean worktree"),
        (
            &["submodule", "update", "--init", "--recursive", "--force"],
            "Failed to update submodules",
        ),
        (
            &[
                "submodule",
                "foreach",
                "--recursive",
                "git",
                "reset",
                "--hard",
            ],
            "Failed to reset submodules",
        ),
        (
            &[
                "submodule",
                "foreach",
                "--recursive",
                "git",
                "clean",
                "-fdx",
            ],
            "Failed to clean submodules",
        ),
        (&["status", "--porcelain=v1"], "Failed to read git status"),
    ];
    let mut status_output = String::new();
    for (args, message) in steps {
        let result = run_git(args, &worktree_path);
        if result.code != 0 {
            return Err(WorktreeError::new(
                "WorktreeResetFailedError",
                fallback(&result, message),
            ));
        }
        if args.first() == Some(&"status") {
            status_output = output_text(&result.stdout);
        }
    }

    if !status_output.is_empty() {
        return Err(WorktreeError::new(
            "WorktreeResetFailedError",
            format!("Worktree reset left local changes:\n{status_output}"),
        ));
    }

    let project_id = project::resolve_project_id(directory);
    let worktree_path_owned = worktree_path.clone();
    std::thread::spawn(move || {
        run_start_scripts(&worktree_path_owned, &project_id, "");
    });

    Ok(Value::Bool(true))
}

fn fallback(result: &GitOutput, default: &str) -> String {
    let message = error_text(result);
    if message.is_empty() {
        default.to_string()
    } else {
        message
    }
}

fn joined<T>(
    outcome: Result<Result<T, WorktreeError>, tokio::task::JoinError>,
) -> crate::api_errors::ApiResult<T> {
    match outcome {
        Ok(result) => result.map_err(Into::into),
        Err(_) => Err(crate::api_errors::ApiError::new(
            crate::api_errors::ErrorCode::InternalError,
        )),
    }
}

pub(crate) async fn create_worktree(
    directory: String,
    input: Value,
) -> crate::api_errors::ApiResult<Value> {
    let base = requested_name(&input)?;
    joined(
        crate::blocking::spawn_blocking(move || create(&directory, base.as_deref(), &input)).await,
    )
}

pub(crate) async fn remove_worktree(
    directory: String,
    input: Value,
) -> crate::api_errors::ApiResult<Value> {
    let removal_directory = directory.clone();
    let removal_input = input.clone();
    let result = joined(
        crate::blocking::spawn_blocking(move || remove(&removal_directory, &removal_input)).await,
    )?;
    let project_id = project::resolve_project_id(&directory);
    if let Some(target) = input.get("directory").and_then(Value::as_str) {
        remove_sandbox(&project_id, target);
    }
    Ok(result)
}

pub(crate) fn named_directory(workspace_directory: &str, name: &str) -> String {
    let project_id = project::resolve_project_id(workspace_directory);
    worktree_root(&project_id)
        .join(name)
        .to_string_lossy()
        .into_owned()
}

pub(crate) async fn reset_worktree(
    directory: String,
    input: Value,
) -> crate::api_errors::ApiResult<Value> {
    joined(crate::blocking::spawn_blocking(move || reset(&directory, &input)).await)
}

#[cfg(test)]
#[path = "worktree_tests.rs"]
mod tests;
