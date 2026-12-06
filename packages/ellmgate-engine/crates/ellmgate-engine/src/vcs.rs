use serde_json::Value;

use crate::config;

fn current_branch(worktree: &str) -> Option<String> {
    let output = crate::tools::trusted_program::git_command()
        .and_then(|mut program| {
            program
                .args(["rev-parse", "--abbrev-ref", "HEAD"])
                .current_dir(worktree)
                .output()
        })
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8(output.stdout).ok()?;
    let trimmed = text.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn snapshot_enabled(cfg: &Value) -> bool {
    match cfg.get("snapshot") {
        None => true,
        Some(Value::Bool(true)) => true,
        Some(Value::Object(map)) => map.get("enabled") != Some(&Value::Bool(false)),
        _ => false,
    }
}

pub(crate) struct VcsSnapshot {
    pub(crate) branch: Option<String>,
    pub(crate) tracked: bool,
}

pub(crate) fn vcs_state(directory: &str) -> VcsSnapshot {
    let worktree = crate::project::worktree(directory);
    let branch = if crate::project::is_git(directory) {
        current_branch(&worktree)
    } else {
        None
    };
    VcsSnapshot {
        branch,
        tracked: snapshot_enabled(&config::merged_config(directory)),
    }
}
