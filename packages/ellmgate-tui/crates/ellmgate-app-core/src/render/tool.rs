use ellmgate_engine_api::block::{RefusalSource, ToolCallBlock, ToolFailure};
use ellmgate_engine_api::tool_metadata::{DiffStats, PatchedFileChange, ToolMetadata};
use ratatui::style::Modifier;
use ratatui::text::{Line, Span};

use super::{
    PartRender, capped_lines, first_line, format_count, json_array_len, json_str, numbered_lines,
    preview_lines, render_diff, titlecase, wrap_words,
};
use crate::message_view::ToolView;
use crate::theme::Theme;
use crate::untrusted_text::{REFUSAL_TEXT_LIMIT, plain_text};

pub(super) fn tool_lines(
    tool: &ToolCallBlock,
    theme: &Theme,
    width: usize,
    opts: &PartRender,
) -> Vec<Line<'static>> {
    let PartRender {
        details,
        spinner,
        pending,
        diff_wrap,
        ..
    } = *opts;
    let name = tool.tool_name.clone();
    let status = tool.status_name();
    let spinning = tool.is_active();
    let (mut icon, mut icon_style) = match status {
        "succeeded" => ("✔", theme.tool_ok),
        "failed" => ("✖", theme.tool_err),
        "queued" => (spinner, theme.conn_warn),
        _ => (spinner, theme.tool),
    };
    if pending {
        icon_style = theme.conn_warn;
    }

    let input_value = tool.input_value();
    let input = &input_value;
    let meta = tool.metadata();
    let output = tool.output();
    let diff = meta.and_then(change_diff);

    let (verb, arg, measure) = tool_header(&name, input, meta, tool.title());

    let error_text = tool.error_message();
    let refusal = tool
        .failure()
        .filter(|(kind, _)| *kind != ToolFailure::Error);
    let denied = refusal.is_some();
    let exit_code = shell_exit_code(meta);
    let failed_exit =
        status == "succeeded" && name == "bash" && exit_code.is_some_and(|code| code != 0);
    if failed_exit {
        icon = "✖";
        icon_style = theme.tool_err;
    }

    let mut verb_style = theme.tool;
    let mut arg_style = theme.dim;
    if denied {
        verb_style = verb_style.add_modifier(Modifier::CROSSED_OUT);
        arg_style = arg_style.add_modifier(Modifier::CROSSED_OUT);
    }
    if pending {
        verb_style = theme.conn_warn;
    }

    let mut spans = vec![
        Span::styled(format!("  {icon} "), icon_style),
        Span::styled(verb, verb_style),
    ];
    if !arg.is_empty() {
        spans.push(Span::styled(format!(" {arg}"), arg_style));
    }
    if let Some(measure) = &measure {
        spans.push(Span::styled(format!("   {measure}"), theme.dim));
    }
    let failed_exit_caption = failed_exit
        .then_some(exit_code)
        .flatten()
        .map(|code| format!("failed (exit {code})"));
    let caption = if pending {
        Some((
            std::borrow::Cow::Borrowed("awaiting approval"),
            theme.conn_warn,
        ))
    } else if status == "queued" {
        Some((std::borrow::Cow::Borrowed("pending"), theme.dim))
    } else if spinning {
        Some((std::borrow::Cow::Borrowed("running…"), theme.dim))
    } else if let Some((kind, _)) = refusal {
        Some((
            std::borrow::Cow::Borrowed(refusal_caption(kind)),
            theme.tool_err,
        ))
    } else {
        failed_exit_caption.map(|caption| (std::borrow::Cow::Owned(caption), theme.tool_err))
    };
    if let Some((caption, style)) = caption {
        spans.push(Span::styled(format!("   {caption}"), style));
    }
    let mut lines = vec![Line::from(spans)];

    if status == "failed" {
        if let Some((kind, feedback)) = refusal {
            let source = tool.refusal_source();
            if let Some(detail) = refusal_detail(kind, source, error_text, feedback) {
                lines.extend(preview_lines(&detail, width, theme.tool_err, 4, 4));
            }
        } else if let Some(error) = error_text {
            lines.extend(preview_lines(error, width, theme.tool_err, 4, 4));
        }
        return lines;
    }

    if !details && status == "succeeded" {
        return lines;
    }

    match name.as_str() {
        "bash" => {
            if let Some(command) = json_str(input, "command") {
                for chunk in wrap_words(&format!("$ {command}"), width.saturating_sub(4).max(1)) {
                    lines.push(Line::from(Span::styled(format!("    {chunk}"), theme.text)));
                }
            }
            let output = shell_output(meta).or_else(|| output.map(str::to_string));
            if let Some(output) = output {
                lines.extend(capped_lines(&output, width, theme.text, 4, 10));
            }
        }
        "write" => {
            if let Some(diff) = &diff {
                lines.extend(render_diff(diff, theme, 24, width, diff_wrap));
            } else if let Some(content) = json_str(input, "content") {
                lines.extend(numbered_lines(&content, width, theme, 20));
            } else if let Some(output) = output {
                lines.extend(preview_lines(output, width, theme.dim, 4, 3));
            }
        }
        "read" => {}
        "todowrite" => {
            lines.extend(todo_lines(input, theme));
        }
        "edit" => {
            if let Some(diff) = &diff {
                lines.extend(render_diff(diff, theme, 24, width, diff_wrap));
            }
        }
        "apply_patch" => lines.extend(apply_patch_lines(meta, theme, width, diff_wrap)),
        "task" => {
            if let Some(summary) = opts.child_summary {
                lines.push(Line::from(Span::styled(
                    format!("    └ {summary}"),
                    theme.dim,
                )));
            }
            if meta.and_then(ToolMetadata::child_session_id).is_some() {
                lines.push(Line::from(Span::styled(
                    "    └ view subagents (/tasks)",
                    theme.accent,
                )));
            }
        }
        "question" => lines.extend(question_answer_lines(input, meta, width, theme)),
        _ => {
            if let Some(diff) = &diff {
                lines.extend(render_diff(diff, theme, 24, width, diff_wrap));
            } else if let Some(output) = output {
                lines.extend(preview_lines(output, width, theme.dim, 4, 3));
            }
        }
    }

    lines
}

fn refusal_caption(kind: ToolFailure) -> &'static str {
    match kind {
        ToolFailure::PermissionRejected => "rejected by you",
        ToolFailure::QuestionDismissed => "dismissed",
        ToolFailure::PermissionDenied | ToolFailure::PolicyDenied | ToolFailure::Error => {
            "blocked by policy"
        }
    }
}

pub(crate) const ORGANISATION_REFUSAL_TEXT: &str = "Blocked by your organisation's policy.";

fn refused_by_organisation(kind: ToolFailure, source: Option<RefusalSource>) -> bool {
    matches!(
        kind,
        ToolFailure::PermissionDenied | ToolFailure::PolicyDenied
    ) && source.is_none_or(|source| source == RefusalSource::Organisation)
}

fn refusal_detail(
    kind: ToolFailure,
    source: Option<RefusalSource>,
    error_text: Option<&str>,
    feedback: Option<&str>,
) -> Option<String> {
    if refused_by_organisation(kind, source) {
        return Some(String::from(ORGANISATION_REFUSAL_TEXT));
    }
    let (label, raw) = match kind {
        ToolFailure::PermissionRejected => ("your reason", feedback),
        ToolFailure::PermissionDenied | ToolFailure::PolicyDenied => ("reason", error_text),
        ToolFailure::QuestionDismissed | ToolFailure::Error => return None,
    };
    plain_text(raw?, REFUSAL_TEXT_LIMIT).map(|reason| format!("{label}: {reason}"))
}

fn tool_header(
    tool: &str,
    input: &serde_json::Value,
    meta: Option<&ToolMetadata>,
    title: Option<&str>,
) -> (String, String, Option<String>) {
    let quoted = |value: Option<String>| value.map(|v| format!("\"{v}\"")).unwrap_or_default();
    let in_path = |value: &serde_json::Value| {
        json_str(value, "path")
            .map(|path| format!(" in {path}"))
            .unwrap_or_default()
    };
    match tool {
        "bash" => {
            let arg = json_str(input, "description")
                .or_else(|| json_str(input, "command").map(|c| first_line(&c)))
                .unwrap_or_default();
            let measure = shell_output(meta)
                .map(|out| format!("{} ln", format_count(out.split('\n').count() as u64)));
            (String::from("Shell"), arg, measure)
        }
        "write" => {
            let arg = json_str(input, "filePath").unwrap_or_default();
            let measure = diff_stats(meta).or_else(|| {
                json_str(input, "content")
                    .map(|c| format!("{} ln", format_count(c.split('\n').count() as u64)))
            });
            (String::from("Wrote"), arg, measure)
        }
        "read" => (
            String::from("Read"),
            json_str(input, "filePath").unwrap_or_default(),
            None,
        ),
        "edit" => {
            let arg = json_str(input, "filePath").unwrap_or_default();
            (String::from("Edit"), arg, diff_stats(meta))
        }
        "apply_patch" => {
            let count = patched_files(meta).len();
            let arg = if count > 0 {
                format!("{count} file{}", if count == 1 { "" } else { "s" })
            } else {
                String::new()
            };
            (String::from("apply_patch"), arg, None)
        }
        "glob" => {
            let arg = format!("{}{}", quoted(json_str(input, "pattern")), in_path(input));
            let count = match meta {
                Some(ToolMetadata::Glob(found)) => Some(found.count),
                _ => None,
            };
            (String::from("Glob"), arg, count.map(hits))
        }
        "grep" => {
            let arg = format!("{}{}", quoted(json_str(input, "pattern")), in_path(input));
            let count = match meta {
                Some(ToolMetadata::Grep(found)) => Some(found.matches),
                _ => None,
            };
            (String::from("Grep"), arg, count.map(hits))
        }
        "list" => (
            String::from("List"),
            json_str(input, "path").unwrap_or_default(),
            None,
        ),
        "webfetch" => (
            String::from("WebFetch"),
            json_str(input, "url").unwrap_or_default(),
            None,
        ),
        "websearch" => (
            String::from("Web Search"),
            quoted(json_str(input, "query")),
            None,
        ),
        "task" => {
            let kind = json_str(input, "subagent_type").unwrap_or_else(|| String::from("unknown"));
            let verb = format!("{} Task", titlecase(&kind));
            let arg = json_str(input, "description").unwrap_or_default();
            (verb, arg, None)
        }
        "todowrite" => (String::from("Todos"), String::new(), None),
        "question" => {
            let count = json_array_len(input, "questions");
            let arg = format!("{count} question{}", if count == 1 { "" } else { "s" });
            (String::from("Asked"), arg, None)
        }
        "skill" => (String::from("Skill"), quoted(json_str(input, "name")), None),
        other => {
            let arg = title
                .map(str::to_string)
                .or_else(|| tool_subtitle(other, input))
                .unwrap_or_default();
            (other.to_string(), arg, None)
        }
    }
}

fn patched_files(
    meta: Option<&ToolMetadata>,
) -> &[ellmgate_engine_api::tool_metadata::PatchedFile] {
    match meta {
        Some(ToolMetadata::ApplyPatch(patch)) => &patch.files,
        _ => &[],
    }
}

fn change_diff(meta: &ToolMetadata) -> Option<String> {
    match meta {
        ToolMetadata::Write(write) => Some(write.diff.clone()),
        ToolMetadata::Edit(edit) => Some(edit.diff.clone()),
        ToolMetadata::ApplyPatch(patch) => Some(patch.diff.clone()),
        _ => None,
    }
    .filter(|diff| !diff.is_empty())
}

fn shell_exit_code(meta: Option<&ToolMetadata>) -> Option<i32> {
    match meta {
        Some(ToolMetadata::Shell(shell)) => shell.exit_code,
        _ => None,
    }
}

fn shell_output(meta: Option<&ToolMetadata>) -> Option<String> {
    match meta {
        Some(ToolMetadata::Shell(shell)) => Some(shell.output.clone()),
        _ => None,
    }
}

fn apply_patch_lines(
    meta: Option<&ToolMetadata>,
    theme: &Theme,
    width: usize,
    diff_wrap: bool,
) -> Vec<Line<'static>> {
    let mut lines = Vec::new();
    for file in patched_files(meta) {
        let path = if file.relative_path.is_empty() {
            &file.file_path
        } else {
            &file.relative_path
        };
        let label = match file.change {
            PatchedFileChange::Delete => format!("    # Deleted {path}"),
            PatchedFileChange::Add => format!("    # Created {path}"),
            PatchedFileChange::Move => format!("    # Moved {path}"),
            PatchedFileChange::Update => format!("    # Patched {path}"),
        };
        lines.push(Line::from(Span::styled(label, theme.diff_meta)));
        if file.change != PatchedFileChange::Delete && !file.diff.is_empty() {
            lines.extend(render_diff(&file.diff, theme, 24, width, diff_wrap));
        }
    }
    lines
}

fn question_answer_lines(
    input: &serde_json::Value,
    meta: Option<&ToolMetadata>,
    width: usize,
    theme: &Theme,
) -> Vec<Line<'static>> {
    let Some(questions) = input.get("questions").and_then(|value| value.as_array()) else {
        return Vec::new();
    };
    let answers = match meta {
        Some(ToolMetadata::Question(question)) => Some(&question.answers),
        _ => None,
    };
    let mut lines = Vec::new();
    for (index, question) in questions.iter().enumerate() {
        if let Some(text) = question.get("question").and_then(|value| value.as_str()) {
            lines.extend(preview_lines(text, width, theme.dim, 4, 2));
        }
        let answer = answers
            .and_then(|list| list.get(index))
            .map(|labels| labels.join(", "))
            .filter(|joined| !joined.is_empty())
            .unwrap_or_else(|| String::from("(no answer)"));
        lines.push(Line::from(Span::styled(
            format!("    {answer}"),
            theme.text,
        )));
    }
    lines
}

fn diff_stats(meta: Option<&ToolMetadata>) -> Option<String> {
    let DiffStats {
        additions,
        deletions,
    } = match meta? {
        ToolMetadata::Write(write) => write.diff_stats,
        ToolMetadata::Edit(edit) => edit.diff_stats,
        _ => return None,
    };
    Some(format!("+{additions} -{deletions}"))
}

fn hits(count: u64) -> String {
    format!(
        "{} {}",
        format_count(count),
        if count == 1 { "hit" } else { "hits" }
    )
}

fn tool_subtitle(tool: &str, input: &serde_json::Value) -> Option<String> {
    let field = match tool {
        "bash" => "command",
        "read" | "write" | "edit" | "multiedit" | "apply_patch" => "filePath",
        "grep" | "glob" => "pattern",
        "webfetch" => "url",
        "websearch" => "query",
        "task" => "description",
        _ => return None,
    };
    input
        .get(field)
        .and_then(|value| value.as_str())
        .map(|text| text.lines().next().unwrap_or(text).to_string())
}

fn todo_lines(input: &serde_json::Value, theme: &Theme) -> Vec<Line<'static>> {
    let Some(todos) = input.get("todos").and_then(|value| value.as_array()) else {
        return Vec::new();
    };
    todos
        .iter()
        .map(|todo| {
            let content = todo.get("content").and_then(|v| v.as_str()).unwrap_or("");
            let status = todo.get("status").and_then(|v| v.as_str()).unwrap_or("");
            let (marker, style) = match status {
                "completed" => ("☑", theme.diff_add),
                "in_progress" => ("◐", theme.tool),
                "cancelled" => ("☒", theme.dim),
                _ => ("☐", theme.dim),
            };
            Line::from(Span::styled(format!("    {marker} {content}"), style))
        })
        .collect()
}
