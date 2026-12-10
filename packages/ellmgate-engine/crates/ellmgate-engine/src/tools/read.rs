use std::path::Path;

use serde_json::Value;

use ellmgate_engine_api::tool_metadata::{LineWindow, ReadMetadata};
use ellmgate_office::{Format, OfficeError, ReadOptions, read_view};

use super::{ToolContext, ToolResult, relative_to, resolve_path};

#[path = "read_view.rs"]
mod view;

use view::{ReadWindow, render_window};

pub const DESCRIPTION: &str = include_str!("../../assets/tools/read.txt");

const SNIFF_BYTES: usize = 8192;
const MAX_CONTROL_SHARE_PERCENT: usize = 10;
const SUGGESTION_COUNT: usize = 3;
pub(super) const MAX_OFFICE_BYTES: u64 = 200 * 1024 * 1024;

fn is_stray_control(byte: u8) -> bool {
    byte < 0x20 && !matches!(byte, b'\t' | b'\n' | b'\r' | 0x0c | 0x1b)
}

fn looks_binary(bytes: &[u8]) -> bool {
    let sample = &bytes[..bytes.len().min(SNIFF_BYTES)];
    if sample.contains(&0) {
        return true;
    }
    let stray = sample
        .iter()
        .filter(|byte| is_stray_control(**byte))
        .count();
    !sample.is_empty() && stray * 100 > sample.len() * MAX_CONTROL_SHARE_PERCENT
}

fn shown_path(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

fn stem_of(name: &str) -> String {
    Path::new(name)
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or(name)
        .to_lowercase()
}

fn similar_names(missing: &Path) -> Vec<String> {
    let (Some(folder), Some(wanted)) = (
        missing.parent(),
        missing.file_name().and_then(|name| name.to_str()),
    ) else {
        return Vec::new();
    };
    let wanted_stem = stem_of(wanted);
    let Ok(entries) = std::fs::read_dir(folder) else {
        return Vec::new();
    };
    let mut ranked: Vec<(u8, String)> = entries
        .flatten()
        .filter_map(|entry| entry.file_name().to_str().map(str::to_string))
        .filter_map(|name| {
            let stem = stem_of(&name);
            let rank = if stem == wanted_stem {
                0
            } else if stem.contains(&wanted_stem) || wanted_stem.contains(&stem) {
                1
            } else {
                return None;
            };
            Some((rank, name))
        })
        .collect();
    ranked.sort();
    ranked
        .into_iter()
        .take(SUGGESTION_COUNT)
        .map(|(_, name)| shown_path(&folder.join(name)))
        .collect()
}

fn missing_file(path: &Path) -> anyhow::Error {
    let shown = shown_path(path);
    let nearby = similar_names(path);
    if nearby.is_empty() {
        anyhow::anyhow!("No file at {shown}.")
    } else {
        anyhow::anyhow!(
            "No file at {shown}.\nSimilar names in that folder:\n{}",
            nearby.join("\n")
        )
    }
}

fn whole_number(args: &Value, key: &str) -> Option<usize> {
    args.get(key)
        .and_then(Value::as_u64)
        .and_then(|value| usize::try_from(value).ok())
}

fn office_text(path: &Path, format: Format, args: &Value) -> anyhow::Result<String> {
    let size = std::fs::metadata(path).map(|meta| meta.len()).unwrap_or(0);
    if size > MAX_OFFICE_BYTES {
        return Err(anyhow::anyhow!(
            "{} is {} MiB; Office and PDF files over {} MiB are not read.",
            shown_path(path),
            size / (1024 * 1024),
            MAX_OFFICE_BYTES / (1024 * 1024)
        ));
    }
    let raw = super::path_guard::read_file(path)?;
    let options = ReadOptions {
        range: args
            .get("range")
            .and_then(Value::as_str)
            .map(str::to_string)
            .filter(|range| !range.trim().is_empty()),
        max_lines: None,
    };
    read_view(format, &raw, &options).map_err(|error| match error {
        OfficeError::Invalid(detail) => anyhow::anyhow!("{detail}"),
        other => anyhow::anyhow!("{} could not be read: {other}", shown_path(path)),
    })
}

pub fn execute(args: &Value, ctx: &ToolContext) -> anyhow::Result<ToolResult> {
    let file_path = args
        .get("filePath")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow::anyhow!("filePath is required"))?;
    let path = resolve_path(&ctx.cwd, file_path);
    let title = relative_to(&ctx.worktree, &path);
    if path.is_dir() {
        return Err(anyhow::anyhow!(
            "{} is a folder. Use the list tool to see what it holds.",
            shown_path(&path)
        ));
    }
    if !path.exists() {
        return Err(missing_file(&path));
    }
    let text = match Format::from_path(&path) {
        Some(format) => office_text(&path, format, args)?,
        None => {
            let raw = super::path_guard::read_file(&path)?;
            if looks_binary(&raw) {
                return Err(anyhow::anyhow!(
                    "{} holds binary data, so it was not read.",
                    shown_path(&path)
                ));
            }
            String::from_utf8_lossy(&raw).into_owned()
        }
    };
    let window = ReadWindow {
        label: &title,
        start: whole_number(args, "offset").unwrap_or(0),
        max_lines: whole_number(args, "limit"),
    };
    let rendered = render_window(&text, &window);
    Ok(ToolResult {
        title,
        output: rendered.output,
        metadata: Some(super::ToolMetadata::Read(ReadMetadata {
            preview: rendered.preview,
            truncated: rendered.truncated,
            lines: LineWindow {
                first: rendered.first_line as u64,
                last: rendered.last_line as u64,
                total: rendered.total_lines as u64,
            },
        })),
    })
}

#[cfg(test)]
#[path = "read_tests.rs"]
mod tests;
