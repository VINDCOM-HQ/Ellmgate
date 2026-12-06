use std::cmp::Reverse;
use std::path::{Component, Path};

use serde_json::Value;

use ellmgate_engine_api::tool_metadata::FileMatchMetadata;

use super::{ToolContext, ToolResult, file_walk, relative_to, resolve_path};

pub const DESCRIPTION: &str = include_str!("../../assets/tools/glob.txt");

const MATCH_CAP: usize = 200;

struct Hit {
    shown: String,
    modified_ms: u128,
}

fn shown_path(full: &Path, cwd: &str) -> String {
    pathdiff::diff_paths(full, cwd)
        .filter(|relative| {
            relative.components().next().is_some()
                && relative
                    .components()
                    .all(|part| matches!(part, Component::Normal(_)))
        })
        .unwrap_or_else(|| full.to_path_buf())
        .to_string_lossy()
        .replace('\\', "/")
}

fn newest_first(mut hits: Vec<Hit>) -> Vec<Hit> {
    hits.sort_by(|left, right| {
        Reverse(left.modified_ms)
            .cmp(&Reverse(right.modified_ms))
            .then_with(|| left.shown.cmp(&right.shown))
    });
    hits
}

fn render(hits: &[Hit], total: usize, pattern: &str, folder: &str) -> String {
    if hits.is_empty() {
        return format!("No files under {folder} match {pattern}.");
    }
    let listing: Vec<&str> = hits.iter().map(|hit| hit.shown.as_str()).collect();
    let mut output = listing.join("\n");
    if total > hits.len() {
        output.push_str(&format!(
            "\n[{} newest of {total} matches shown: narrow the pattern or path for the rest]",
            hits.len()
        ));
    }
    output
}

pub fn execute(args: &Value, ctx: &ToolContext) -> anyhow::Result<ToolResult> {
    let pattern = args
        .get("pattern")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow::anyhow!("pattern is required"))?;
    let search = match args.get("path").and_then(Value::as_str) {
        Some(path) if !path.is_empty() => resolve_path(&ctx.cwd, path),
        _ => Path::new(&ctx.cwd).to_path_buf(),
    };
    let folder = search.to_string_lossy().to_string();
    let hits: Vec<Hit> = file_walk::files(&folder, &[pattern.to_string()])
        .into_iter()
        .map(|relative| {
            let full = search.join(relative);
            Hit {
                modified_ms: file_walk::mtime_ms(&full),
                shown: shown_path(&full, &ctx.cwd),
            }
        })
        .collect();
    let total = hits.len();
    let mut ranked = newest_first(hits);
    ranked.truncate(MATCH_CAP);
    Ok(ToolResult {
        title: relative_to(&ctx.worktree, &search),
        output: render(&ranked, total, pattern, &folder.replace('\\', "/")),
        metadata: Some(super::ToolMetadata::Glob(FileMatchMetadata {
            count: ranked.len() as u64,
            total: total as u64,
            truncated: total > ranked.len(),
        })),
    })
}

#[cfg(test)]
#[path = "glob_tests.rs"]
mod tests;
