use serde_json::{Value, json};
use similar::{Algorithm, DiffOp, capture_diff_slices};

const MISSING_NEWLINE_MARKER: &str = "\\ No newline at end of file";

#[derive(Clone, Copy)]
struct SourceLine<'a> {
    text: &'a str,
    terminated: bool,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum RowKind {
    Shared,
    Removed,
    Added,
}

#[derive(Clone, Copy)]
struct Row {
    kind: RowKind,
    old: Option<usize>,
    new: Option<usize>,
}

fn source_lines(text: &str) -> Vec<SourceLine<'_>> {
    if text.is_empty() {
        return Vec::new();
    }
    let body = text.strip_suffix('\n');
    let terminated_tail = body.is_some();
    let pieces: Vec<&str> = body.unwrap_or(text).split('\n').collect();
    let last = pieces.len().saturating_sub(1);
    pieces
        .into_iter()
        .enumerate()
        .map(|(index, piece)| SourceLine {
            text: piece,
            terminated: index < last || terminated_tail,
        })
        .collect()
}

fn comparison_keys<'a>(lines: &[SourceLine<'a>], ignore_whitespace: bool) -> Vec<(&'a str, bool)> {
    lines
        .iter()
        .map(|line| {
            let text = if ignore_whitespace {
                line.text.trim()
            } else {
                line.text
            };
            (text, line.terminated)
        })
        .collect()
}

fn op_rows(op: &DiffOp) -> Vec<Row> {
    let shared = |old: usize, new: usize| Row {
        kind: RowKind::Shared,
        old: Some(old),
        new: Some(new),
    };
    let removed = |old: usize| Row {
        kind: RowKind::Removed,
        old: Some(old),
        new: None,
    };
    let added = |new: usize| Row {
        kind: RowKind::Added,
        old: None,
        new: Some(new),
    };
    match *op {
        DiffOp::Equal {
            old_index,
            new_index,
            len,
        } => (0..len)
            .map(|offset| shared(old_index + offset, new_index + offset))
            .collect(),
        DiffOp::Delete {
            old_index, old_len, ..
        } => (old_index..old_index + old_len).map(removed).collect(),
        DiffOp::Insert {
            new_index, new_len, ..
        } => (new_index..new_index + new_len).map(added).collect(),
        DiffOp::Replace {
            old_index,
            old_len,
            new_index,
            new_len,
        } => (old_index..old_index + old_len)
            .map(removed)
            .chain((new_index..new_index + new_len).map(added))
            .collect(),
    }
}

fn line_rows(old: &[SourceLine], new: &[SourceLine], ignore_whitespace: bool) -> Vec<Row> {
    let old_keys = comparison_keys(old, ignore_whitespace);
    let new_keys = comparison_keys(new, ignore_whitespace);
    capture_diff_slices(Algorithm::Myers, &old_keys, &new_keys)
        .iter()
        .flat_map(op_rows)
        .collect()
}

pub fn count_changes(old_str: &str, new_str: &str) -> (usize, usize) {
    let old = source_lines(old_str);
    let new = source_lines(new_str);
    line_rows(&old, &new, false)
        .iter()
        .fold((0, 0), |(additions, deletions), row| match row.kind {
            RowKind::Added => (additions + 1, deletions),
            RowKind::Removed => (additions, deletions + 1),
            RowKind::Shared => (additions, deletions),
        })
}

pub fn trim_diff(diff: &str) -> String {
    let lines: Vec<&str> = diff.split('\n').collect();
    let is_content = |line: &str| {
        (line.starts_with('+') || line.starts_with('-') || line.starts_with(' '))
            && !line.starts_with("---")
            && !line.starts_with("+++")
    };
    let content_lines: Vec<&str> = lines.iter().copied().filter(|l| is_content(l)).collect();
    if content_lines.is_empty() {
        return diff.to_string();
    }
    let mut min = usize::MAX;
    for line in &content_lines {
        let content = &line[1..];
        if !content.trim().is_empty() {
            let indent = content.len() - content.trim_start().len();
            min = min.min(indent);
        }
    }
    if min == usize::MAX || min == 0 {
        return diff.to_string();
    }
    lines
        .iter()
        .map(|line| {
            if is_content(line) {
                let prefix = &line[..1];
                let content = &line[1..];
                format!("{prefix}{}", &content[min.min(content.len())..])
            } else {
                line.to_string()
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

#[derive(Debug, Clone, Copy)]
pub struct PatchRequest<'a> {
    pub old_file: &'a str,
    pub new_file: &'a str,
    pub old_str: &'a str,
    pub new_str: &'a str,
    pub old_header: Option<&'a str>,
    pub new_header: Option<&'a str>,
    pub context: usize,
    pub ignore_whitespace: bool,
}

impl<'a> PatchRequest<'a> {
    pub fn for_file(path: &'a str, old_str: &'a str, new_str: &'a str) -> Self {
        Self {
            old_file: path,
            new_file: path,
            old_str,
            new_str,
            old_header: None,
            new_header: None,
            context: 3,
            ignore_whitespace: false,
        }
    }
}

fn hunk_windows(rows: &[Row], context: usize) -> Vec<(usize, usize)> {
    let last_row = rows.len().saturating_sub(1);
    let mut windows: Vec<(usize, usize)> = Vec::new();
    for (index, _) in rows
        .iter()
        .enumerate()
        .filter(|(_, row)| row.kind != RowKind::Shared)
    {
        let start = index.saturating_sub(context);
        let end = index.saturating_add(context).min(last_row);
        match windows.last_mut() {
            Some((_, last_end)) if start <= last_end.saturating_add(1) => *last_end = end,
            _ => windows.push((start, end)),
        }
    }
    windows
}

struct Sides<'s, 'a> {
    old: &'s [SourceLine<'a>],
    new: &'s [SourceLine<'a>],
}

fn row_text(row: &Row, sides: &Sides) -> (String, bool) {
    let (prefix, line) = match row.kind {
        RowKind::Shared => (' ', row.new.and_then(|i| sides.new.get(i))),
        RowKind::Removed => ('-', row.old.and_then(|i| sides.old.get(i))),
        RowKind::Added => ('+', row.new.and_then(|i| sides.new.get(i))),
    };
    match line {
        Some(line) => (format!("{prefix}{}", line.text), !line.terminated),
        None => (prefix.to_string(), false),
    }
}

fn hunk_json(rows: &[Row], window: (usize, usize), sides: &Sides) -> Value {
    let (start, end) = window;
    let before = &rows[..start];
    let inside = &rows[start..=end];
    let old_before = before.iter().filter(|row| row.old.is_some()).count();
    let new_before = before.iter().filter(|row| row.new.is_some()).count();
    let old_count = inside.iter().filter(|row| row.old.is_some()).count();
    let new_count = inside.iter().filter(|row| row.new.is_some()).count();
    let lines: Vec<String> = inside
        .iter()
        .flat_map(|row| {
            let (text, unterminated) = row_text(row, sides);
            std::iter::once(text).chain(unterminated.then(|| MISSING_NEWLINE_MARKER.to_string()))
        })
        .collect();
    json!({
        "oldStart": old_before + 1,
        "oldLines": old_count,
        "newStart": new_before + 1,
        "newLines": new_count,
        "lines": lines,
    })
}

pub fn structured_patch(request: &PatchRequest) -> Value {
    let old = source_lines(request.old_str);
    let new = source_lines(request.new_str);
    let rows = line_rows(&old, &new, request.ignore_whitespace);
    let sides = Sides {
        old: &old,
        new: &new,
    };
    let hunks: Vec<Value> = hunk_windows(&rows, request.context)
        .into_iter()
        .map(|window| hunk_json(&rows, window, &sides))
        .collect();
    let mut patch = json!({
        "oldFileName": request.old_file,
        "newFileName": request.new_file,
        "hunks": hunks,
    });
    if let Some(header) = request.old_header {
        patch["oldHeader"] = json!(header);
    }
    if let Some(header) = request.new_header {
        patch["newHeader"] = json!(header);
    }
    patch
}

fn file_header(marker: &str, name: &str, label: Option<&str>) -> String {
    match label {
        Some(label) => format!("{marker} {name}\t{label}"),
        None => format!("{marker} {name}"),
    }
}

fn hunk_header(hunk: &Value) -> String {
    let field = |key: &str| hunk.get(key).and_then(Value::as_i64).unwrap_or(0);
    let range = |start: i64, count: i64| {
        let shown = if count == 0 { start - 1 } else { start };
        format!("{shown},{count}")
    };
    format!(
        "@@ -{} +{} @@",
        range(field("oldStart"), field("oldLines")),
        range(field("newStart"), field("newLines"))
    )
}

fn json_items<'v>(value: &'v Value, key: &str) -> &'v [Value] {
    value
        .get(key)
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default()
}

pub fn format_patch(patch: &Value) -> String {
    let text = |key: &str| patch.get(key).and_then(Value::as_str);
    let mut out = vec![
        file_header("---", text("oldFileName").unwrap_or(""), text("oldHeader")),
        file_header("+++", text("newFileName").unwrap_or(""), text("newHeader")),
    ];
    for hunk in json_items(patch, "hunks") {
        out.push(hunk_header(hunk));
        out.extend(
            json_items(hunk, "lines")
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string),
        );
    }
    format!("{}\n", out.join("\n"))
}

pub fn create_two_files_patch(request: &PatchRequest) -> String {
    format_patch(&structured_patch(request))
}

#[cfg(test)]
#[path = "diff_tests.rs"]
mod tests;
