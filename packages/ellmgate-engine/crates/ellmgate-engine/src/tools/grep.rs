use std::path::Path;

use serde_json::Value;

use ellmgate_engine_api::tool_metadata::GrepMetadata;

use super::{ToolContext, ToolResult, file_walk, resolve_path};

pub const DESCRIPTION: &str = include_str!("../../assets/tools/grep.txt");

const MAX_LINE_LENGTH: usize = 2000;
const LIMIT: usize = 100;

struct Match {
    path: String,
    mod_time: u128,
    line_num: String,
    line_text: String,
}

struct Collected {
    raw: Vec<(String, String, String)>,
    has_errors: bool,
    stopped_early: bool,
}

fn no_files_found(pattern: &str) -> ToolResult {
    ToolResult {
        title: pattern.to_string(),
        output: String::from("No files found"),
        metadata: Some(super::ToolMetadata::Grep(GrepMetadata {
            matches: 0,
            truncated: false,
        })),
    }
}

fn collect(pattern: &str, include: Option<&str>, search: &Path) -> Option<Collected> {
    let globs: Vec<String> = include.map(str::to_string).into_iter().collect();
    let outcome = super::text_search::search(&super::text_search::SearchRequest {
        root: search,
        pattern,
        globs: &globs,
        exclude_git: false,
        max_per_file: None,
        max_matches: Some(LIMIT + 1),
        deadline: Some(super::text_search::DEFAULT_DEADLINE),
        relative_paths: false,
    })?;
    if outcome.matches.is_empty() {
        return None;
    }
    Some(Collected {
        raw: outcome
            .matches
            .into_iter()
            .map(|found| (found.path, found.line_number.to_string(), found.line))
            .collect(),
        has_errors: outcome.had_errors,
        stopped_early: outcome.truncated,
    })
}

pub fn execute(args: &Value, ctx: &ToolContext) -> anyhow::Result<ToolResult> {
    let pattern = args
        .get("pattern")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| anyhow::anyhow!("pattern is required"))?;
    let search = match args.get("path").and_then(Value::as_str) {
        Some(path) if !path.is_empty() => resolve_path(&ctx.cwd, path),
        _ => Path::new(&ctx.cwd).to_path_buf(),
    };
    let include = args.get("include").and_then(Value::as_str);
    let Some(collected) = collect(pattern, include, &search) else {
        return Ok(no_files_found(pattern));
    };
    let has_errors = collected.has_errors;
    let stopped_early = collected.stopped_early;

    let mut matches: Vec<Match> = Vec::new();
    for (file_path, line_num, line_text) in collected.raw {
        let path = Path::new(&file_path);
        if !path.exists() {
            continue;
        }
        matches.push(Match {
            mod_time: file_walk::mtime_ms(path),
            path: file_path,
            line_num,
            line_text,
        });
    }

    matches.sort_by_key(|entry| std::cmp::Reverse(entry.mod_time));
    let truncated = stopped_early || matches.len() > LIMIT;
    matches.truncate(LIMIT);

    if matches.is_empty() {
        return Ok(no_files_found(pattern));
    }

    let mut lines: Vec<String> = vec![format!("Found {} matches", matches.len())];
    let mut current_file = String::new();
    for entry in &matches {
        if current_file != entry.path {
            if !current_file.is_empty() {
                lines.push(String::new());
            }
            current_file = entry.path.clone();
            lines.push(format!("{}:", entry.path));
        }
        let text = if entry.line_text.chars().count() > MAX_LINE_LENGTH {
            let clipped: String = entry.line_text.chars().take(MAX_LINE_LENGTH).collect();
            format!("{clipped}...")
        } else {
            entry.line_text.clone()
        };
        lines.push(format!("  Line {}: {}", entry.line_num, text));
    }
    if truncated {
        lines.push(String::new());
        lines.push(format!(
            "(Showing the first {LIMIT} matches only. Narrow the path, pattern or include filter to see the rest.)"
        ));
    }
    if has_errors {
        lines.push(String::new());
        lines.push(String::from("(Some paths were inaccessible and skipped)"));
    }

    Ok(ToolResult {
        title: pattern.to_string(),
        output: lines.join("\n"),
        metadata: Some(super::ToolMetadata::Grep(GrepMetadata {
            matches: matches.len() as u64,
            truncated,
        })),
    })
}

#[cfg(test)]
#[path = "grep_tests.rs"]
mod tests;
