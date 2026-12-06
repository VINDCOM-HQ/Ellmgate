use std::path::Path;

use serde_json::Value;

use ellmgate_engine_api::tool_metadata::{
    ApplyPatchMetadata, DiffStats, PatchedFile, PatchedFileChange,
};

use super::{ToolContext, ToolResult, relative_to, resolve_path};
use crate::diff::{PatchRequest, count_changes, create_two_files_patch, trim_diff};
use crate::patch::{self, FileOp};

pub const DESCRIPTION: &str = include_str!("../../assets/tools/apply_patch.txt");

enum Outcome {
    Added,
    Updated,
    Moved(String),
    Deleted,
}

impl Outcome {
    fn change(&self) -> PatchedFileChange {
        match self {
            Outcome::Added => PatchedFileChange::Add,
            Outcome::Updated => PatchedFileChange::Update,
            Outcome::Moved(_) => PatchedFileChange::Move,
            Outcome::Deleted => PatchedFileChange::Delete,
        }
    }

    fn summary_letter(&self) -> char {
        match self {
            Outcome::Added => 'A',
            Outcome::Deleted => 'D',
            Outcome::Updated | Outcome::Moved(_) => 'M',
        }
    }
}

struct PlannedChange {
    source: String,
    outcome: Outcome,
    before: String,
    after: String,
}

impl PlannedChange {
    fn destination(&self) -> &str {
        match &self.outcome {
            Outcome::Moved(target) => target,
            _ => &self.source,
        }
    }

    fn summary_path(&self) -> &str {
        match self.outcome {
            Outcome::Added | Outcome::Deleted => &self.source,
            _ => self.destination(),
        }
    }

    fn diff(&self) -> String {
        trim_diff(&create_two_files_patch(&PatchRequest::for_file(
            &self.source,
            &self.before,
            &self.after,
        )))
    }
}

fn rejected(reason: impl std::fmt::Display) -> anyhow::Error {
    anyhow::anyhow!("apply_patch could not use this patch: {reason}")
}

fn absolute(ctx: &ToolContext, path: &str) -> String {
    resolve_path(&ctx.cwd, path).to_string_lossy().to_string()
}

fn read_existing(path: &str) -> anyhow::Result<String> {
    if !Path::new(path).is_file() {
        return Err(rejected(format!(
            "{path} cannot be updated because it is missing or is not a regular file"
        )));
    }
    super::path_guard::read_to_string(Path::new(path)).map_err(rejected)
}

fn plan_op(ctx: &ToolContext, op: &FileOp) -> anyhow::Result<PlannedChange> {
    match op {
        FileOp::Create { path, text } => Ok(PlannedChange {
            source: absolute(ctx, path),
            outcome: Outcome::Added,
            before: String::new(),
            after: text.clone(),
        }),
        FileOp::Remove { path } => {
            let source = absolute(ctx, path);
            let before = super::path_guard::read_to_string(Path::new(&source)).map_err(rejected)?;
            Ok(PlannedChange {
                source,
                outcome: Outcome::Deleted,
                before,
                after: String::new(),
            })
        }
        FileOp::Modify {
            path,
            rename_to,
            edits,
        } => {
            let source = absolute(ctx, path);
            let before = read_existing(&source)?;
            let after = patch::rewrite_text(&before, &source, edits).map_err(rejected)?;
            let outcome = match rename_to {
                Some(target) => Outcome::Moved(absolute(ctx, target)),
                None => Outcome::Updated,
            };
            Ok(PlannedChange {
                source,
                outcome,
                before,
                after,
            })
        }
    }
}

fn plan(ctx: &ToolContext, patch_text: &str) -> anyhow::Result<Vec<PlannedChange>> {
    let ops = patch::parse_document(patch_text).map_err(rejected)?;
    if ops.is_empty() {
        return Err(rejected("it does not add, update, move or delete any file"));
    }
    ops.iter().map(|op| plan_op(ctx, op)).collect()
}

fn write_with_parents(path: &str, content: &str) -> std::io::Result<()> {
    super::path_guard::create_parent_dirs(Path::new(path))?;
    super::path_guard::write_file(Path::new(path), content.as_bytes())
}

fn commit(change: &PlannedChange) -> anyhow::Result<()> {
    Ok(commit_io(change)?)
}

fn commit_io(change: &PlannedChange) -> std::io::Result<()> {
    match &change.outcome {
        Outcome::Added => write_with_parents(&change.source, &change.after),
        Outcome::Updated => {
            super::path_guard::write_file(Path::new(&change.source), change.after.as_bytes())
        }
        Outcome::Moved(target) => {
            write_with_parents(target, &change.after)?;
            super::path_guard::remove_file(Path::new(&change.source))
        }
        Outcome::Deleted => super::path_guard::remove_file(Path::new(&change.source)),
    }
}

fn file_record(ctx: &ToolContext, change: &PlannedChange, diff: &str) -> PatchedFile {
    let (additions, deletions) = count_changes(&change.before, &change.after);
    let move_path = match &change.outcome {
        Outcome::Moved(target) => Some(target.clone()),
        _ => None,
    };
    PatchedFile {
        file_path: change.source.clone(),
        relative_path: relative_to(&ctx.worktree, Path::new(change.destination())),
        change: change.outcome.change(),
        diff: diff.to_string(),
        before: change.before.clone(),
        after: change.after.clone(),
        diff_stats: DiffStats {
            additions: additions as u64,
            deletions: deletions as u64,
        },
        move_path,
    }
}

pub fn execute(args: &Value, ctx: &ToolContext) -> anyhow::Result<ToolResult> {
    let patch_text = args
        .get("patchText")
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
        .ok_or_else(|| anyhow::anyhow!("patchText is required"))?;

    let changes = plan(ctx, patch_text)?;
    for change in &changes {
        commit(change)?;
    }

    let diffs: Vec<String> = changes.iter().map(PlannedChange::diff).collect();
    let files: Vec<PatchedFile> = changes
        .iter()
        .zip(&diffs)
        .map(|(change, diff)| file_record(ctx, change, diff))
        .collect();
    let total_diff: String = diffs
        .iter()
        .flat_map(|diff| [diff.as_str(), "\n"])
        .collect();
    let summary: Vec<String> = changes
        .iter()
        .map(|change| {
            format!(
                "{} {}",
                change.outcome.summary_letter(),
                relative_to(&ctx.worktree, Path::new(change.summary_path()))
            )
        })
        .collect();
    let output = format!(
        "Success. Updated the following files:\n{}",
        summary.join("\n")
    );

    Ok(ToolResult {
        title: output.clone(),
        output,
        metadata: Some(super::ToolMetadata::ApplyPatch(ApplyPatchMetadata {
            diff: total_diff,
            files,
        })),
    })
}

pub fn permission_patterns(ctx: &ToolContext, patch_text: &str) -> Option<Vec<String>> {
    let ops = patch::parse_document(patch_text).ok()?;
    let patterns = ops
        .iter()
        .flat_map(FileOp::touched_paths)
        .map(|path| super::edit_pattern(ctx, path))
        .fold(Vec::new(), |mut unique: Vec<String>, pattern| {
            if !unique.contains(&pattern) {
                unique.push(pattern);
            }
            unique
        });
    Some(patterns)
}

#[cfg(test)]
#[path = "apply_patch_tests.rs"]
mod tests;
