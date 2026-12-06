use serde_json::Value;

use ellmgate_engine_api::tool_metadata::{DiffStats, EditMetadata};

use super::{ToolContext, ToolResult, relative_to, resolve_path};
use crate::diff::{PatchRequest, count_changes, create_two_files_patch, trim_diff};

pub const DESCRIPTION: &str = include_str!("../../assets/tools/edit.txt");

#[path = "edit_match.rs"]
mod matching;

pub fn replace(
    content: &str,
    old_string: &str,
    new_string: &str,
    replace_all: bool,
) -> anyhow::Result<String> {
    if old_string == new_string {
        return Err(identical_strings());
    }
    let targets = matching::locate(content, old_string);
    if targets.is_empty() {
        return Err(anyhow::anyhow!(
            "oldString was not found in the file. Read the file again and copy the exact text you want to replace."
        ));
    }
    let chosen = if replace_all {
        matching::disjoint(targets)
    } else if targets.len() == 1 {
        targets
    } else {
        return Err(anyhow::anyhow!(
            "oldString has multiple matches ({}) in the file. Include more surrounding lines so it points at one place, or set replaceAll to change every occurrence.",
            targets.len()
        ));
    };
    Ok(matching::splice(content, &chosen, old_string, new_string))
}

fn identical_strings() -> anyhow::Error {
    anyhow::anyhow!("oldString and newString are identical, so there is nothing to change")
}

pub fn execute(args: &Value, ctx: &ToolContext) -> anyhow::Result<ToolResult> {
    let file_path = args
        .get("filePath")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| anyhow::anyhow!("filePath is required"))?;
    let old_string = args.get("oldString").and_then(Value::as_str).unwrap_or("");
    let new_string = args.get("newString").and_then(Value::as_str).unwrap_or("");
    let replace_all = args
        .get("replaceAll")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    if old_string == new_string {
        return Err(identical_strings());
    }

    let path = resolve_path(&ctx.cwd, file_path);

    let content_old = if old_string.is_empty() {
        String::new()
    } else {
        if !path.exists() {
            return Err(anyhow::anyhow!("File {file_path} not found"));
        }
        if path.is_dir() {
            return Err(anyhow::anyhow!(
                "Path is a directory, not a file: {file_path}"
            ));
        }
        super::path_guard::read_to_string(&path)?
    };
    let content_new = if old_string.is_empty() {
        new_string.to_string()
    } else {
        replace(&content_old, old_string, new_string, replace_all)?
    };

    super::path_guard::create_parent_dirs(&path)?;
    super::path_guard::write_file(&path, content_new.as_bytes())?;

    let title = relative_to(&ctx.worktree, &path);
    let filepath = path.to_string_lossy().replace('\\', "/");
    let diff = trim_diff(&create_two_files_patch(&PatchRequest::for_file(
        &filepath,
        &content_old,
        &content_new,
    )));
    let (additions, deletions) = count_changes(&content_old, &content_new);
    Ok(ToolResult {
        title,
        output: String::from("Edit applied successfully."),
        metadata: Some(super::ToolMetadata::Edit(EditMetadata {
            file_path: filepath,
            diff,
            diff_stats: DiffStats {
                additions: additions as u64,
                deletions: deletions as u64,
            },
        })),
    })
}

#[cfg(test)]
#[path = "edit_tests.rs"]
mod tests;
