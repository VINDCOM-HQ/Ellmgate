use std::collections::BTreeMap;
use std::path::Path;

use serde_json::Value;

use ellmgate_engine_api::tool_metadata::FileMatchMetadata;

use super::{ToolContext, ToolResult, file_walk, relative_to, resolve_path};

pub const DESCRIPTION: &str = include_str!("../../assets/tools/ls.txt");

const LISTING_CAP: usize = 300;
const ROOT_GROUP: &str = ".";

const HIDDEN_FOLDERS: &[&str] = &[
    ".git",
    ".hg",
    ".svn",
    "node_modules",
    ".pnpm-store",
    "bower_components",
    ".yarn",
    "target",
    "dist",
    "build",
    "out",
    "bin",
    "obj",
    ".gradle",
    ".terraform",
    ".dart_tool",
    ".next",
    ".nuxt",
    ".svelte-kit",
    ".angular",
    ".turbo",
    ".cache",
    "__pycache__",
    ".venv",
    "venv",
    ".tox",
    ".mypy_cache",
    ".pytest_cache",
    ".ruff_cache",
    "coverage",
    ".nyc_output",
    ".idea",
    ".vs",
];

fn exclusion_globs(extra: Option<&Value>) -> Vec<String> {
    let hidden = HIDDEN_FOLDERS.iter().map(|folder| format!("!{folder}/"));
    let requested = extra
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(|glob| format!("!{glob}"));
    hidden.chain(requested).collect()
}

fn depth(path: &str) -> usize {
    path.matches('/').count()
}

fn shallowest_first(found: Vec<String>) -> (Vec<String>, usize) {
    let mut normalised: Vec<String> = found
        .into_iter()
        .map(|path| path.replace('\\', "/"))
        .collect();
    normalised.sort_by(|left, right| depth(left).cmp(&depth(right)).then(left.cmp(right)));
    let total = normalised.len();
    normalised.truncate(LISTING_CAP);
    (normalised, total)
}

fn group_by_folder(files: &[String]) -> BTreeMap<&str, Vec<&str>> {
    let mut groups: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
    for file in files {
        let (folder, name) = file.rsplit_once('/').unwrap_or((ROOT_GROUP, file));
        groups.entry(folder).or_default().push(name);
    }
    for names in groups.values_mut() {
        names.sort_unstable();
    }
    groups
}

fn render(root: &str, files: &[String], total: usize) -> String {
    let noun = if total == 1 { "file" } else { "files" };
    let mut output = format!("{}/ ({total} {noun})\n", root.trim_end_matches('/'));
    for (folder, names) in group_by_folder(files) {
        output.push_str(folder);
        output.push_str("/\n");
        for name in names {
            output.push_str("  ");
            output.push_str(name);
            output.push('\n');
        }
    }
    if total > files.len() {
        output.push_str(&format!(
            "[showing the {} shallowest of {total} files: pass a deeper path or more ignore patterns]\n",
            files.len()
        ));
    }
    output
}

pub fn execute(args: &Value, ctx: &ToolContext) -> anyhow::Result<ToolResult> {
    let search = match args.get("path").and_then(Value::as_str) {
        Some(path) if !path.is_empty() => resolve_path(&ctx.cwd, path),
        _ => Path::new(&ctx.cwd).to_path_buf(),
    };
    let root = search.to_string_lossy().replace('\\', "/");
    let globs = exclusion_globs(args.get("ignore"));
    let (files, total) = shallowest_first(file_walk::files(&root, &globs));
    Ok(ToolResult {
        title: relative_to(&ctx.worktree, &search),
        output: render(&root, &files, total),
        metadata: Some(super::ToolMetadata::List(FileMatchMetadata {
            count: files.len() as u64,
            total: total as u64,
            truncated: total > files.len(),
        })),
    })
}

#[cfg(test)]
#[path = "ls_tests.rs"]
mod tests;
