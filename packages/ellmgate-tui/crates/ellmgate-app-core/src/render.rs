use ellmgate_engine_api::block::{AttachmentBlock, FileChangesBlock, MessageBlock};
use ratatui::style::{Modifier, Style};
use ratatui::text::{Line, Span};
use unicode_width::{UnicodeWidthChar, UnicodeWidthStr};

use crate::message_view::Entry;
use crate::theme::Theme;

#[cfg(test)]
mod block_tests;
mod diff;
mod markdown;
#[cfg(test)]
mod markdown_tests;
mod tool;
#[cfg(test)]
mod tool_tests;

use diff::render_diff;
pub use markdown::markdown_lines;

pub fn error_lines(entry: &Entry, theme: &Theme, width: usize) -> Vec<Line<'static>> {
    let Some(message) = entry.error_message() else {
        return Vec::new();
    };
    let mut lines = vec![Line::from(Span::styled("  ✖ error", theme.tool_err))];
    lines.extend(preview_lines(&message, width, theme.tool_err, 4, 6));
    lines
}

pub fn policy_stop_lines(entry: &Entry, theme: &Theme, width: usize) -> Vec<Line<'static>> {
    let Some(notice) = entry
        .policy_stop()
        .and_then(|(reason, class)| crate::policy_text::policy_stop_notice(reason, class))
    else {
        return Vec::new();
    };
    let mut lines = vec![
        Line::from(""),
        Line::from(Span::styled(
            "  ■ stopped by your organisation's policy",
            theme.conn_warn,
        )),
    ];
    lines.extend(preview_lines(&notice, width, theme.text, 4, 4));
    lines
}

pub fn header_line(role: &str, agent: Option<&str>, theme: &Theme) -> Line<'static> {
    let (text, style) = match role {
        "user" => (String::from("▎ you"), theme.role_user),
        "assistant" => {
            let label = match agent {
                Some("build") => "Build Agent",
                Some("plan") => "Plan Agent",
                Some(label) => label,
                None => "Assistant",
            };
            (format!("▎ {label}"), theme.role_assistant)
        }
        other => (format!("▎ {other}"), theme.accent),
    };
    Line::from(Span::styled(text, style))
}

pub fn awaiting_response_line(spinner: &str, theme: &Theme) -> Line<'static> {
    Line::from(Span::styled(format!("  {spinner} thinking…"), theme.dim))
}

#[derive(Clone, Copy)]
pub struct PartRender<'a> {
    pub details: bool,
    pub spinner: &'a str,
    pub pending: bool,
    pub diff_wrap: bool,
    pub conceal: bool,
    pub show_thinking: bool,
    pub child_summary: Option<&'a str>,
}

fn spaced(lines: Vec<Line<'static>>) -> Vec<Line<'static>> {
    if lines.len() <= 1 {
        return lines;
    }
    std::iter::once(Line::from("")).chain(lines).collect()
}

fn reasoning_lines(text: &str, theme: &Theme, width: usize) -> Vec<Line<'static>> {
    let cleaned = text.replace("[REDACTED]", "").trim().to_string();
    let mut lines = vec![Line::from(Span::styled("Thinking", theme.reasoning))];
    lines.extend(wrap_text(&cleaned, width, theme.reasoning, 0));
    lines
}

fn compaction_lines(theme: &Theme, width: usize) -> Vec<Line<'static>> {
    let text = "context compaction requested";
    let dashes = width.saturating_sub(text.len() + 4) / 2;
    let bar = "\u{2500}".repeat(dashes.max(2));
    vec![
        Line::from(""),
        Line::from(Span::styled(format!("{bar} {text} {bar}"), theme.conn_warn)),
    ]
}

pub fn block_lines(
    block: &MessageBlock,
    theme: &Theme,
    width: usize,
    opts: &PartRender,
) -> Vec<Line<'static>> {
    match block {
        MessageBlock::Text(text) if text.ignored == Some(true) => Vec::new(),
        MessageBlock::Text(text) => markdown_lines(&text.text, theme, width, opts.conceal),
        MessageBlock::Reasoning(reasoning) if opts.show_thinking => {
            reasoning_lines(&reasoning.text, theme, width)
        }
        MessageBlock::ToolCall(tool) => spaced(tool::tool_lines(tool, theme, width, opts)),
        MessageBlock::FileChanges(changes) => file_change_lines(changes, theme, width),
        MessageBlock::Attachment(attachment) => attachment_lines(attachment, theme),
        MessageBlock::AgentMention(mention) => vec![Line::from(Span::styled(
            format!("  @ {}", mention.agent_name),
            theme.accent,
        ))],
        MessageBlock::ContextCompaction(_) => compaction_lines(theme, width),
        _ => Vec::new(),
    }
}

fn file_change_lines(
    changes: &FileChangesBlock,
    theme: &Theme,
    width: usize,
) -> Vec<Line<'static>> {
    if changes.paths.is_empty() {
        return vec![Line::from(Span::styled("  ± code change", theme.patch))];
    }
    let count = changes.paths.len();
    let header = format!(
        "  ± {count} file{} changed",
        if count == 1 { "" } else { "s" }
    );
    let mut lines = vec![Line::from(Span::styled(header, theme.patch))];
    lines.extend(preview_lines(
        &changes.paths.join(", "),
        width,
        theme.dim,
        4,
        2,
    ));
    lines
}

fn attachment_lines(attachment: &AttachmentBlock, theme: &Theme) -> Vec<Line<'static>> {
    let name = attachment
        .file_name
        .clone()
        .unwrap_or_else(|| String::from("file"));
    vec![Line::from(vec![
        Span::styled(String::from("  📎 "), theme.dim),
        Span::styled(name, theme.accent),
        Span::styled(format!(" ({})", attachment.media_type), theme.dim),
    ])]
}

fn numbered_lines(content: &str, width: usize, theme: &Theme, max: usize) -> Vec<Line<'static>> {
    let total = content.split('\n').count();
    let mut lines = Vec::new();
    for (index, raw) in content.split('\n').take(max).enumerate() {
        let gutter = format!("  {:>4} │ ", index + 1);
        let available = width
            .saturating_sub(UnicodeWidthStr::width(gutter.as_str()))
            .max(1);
        let shown: String = raw.chars().take(available).collect();
        lines.push(Line::from(vec![
            Span::styled(gutter, theme.dim),
            Span::styled(shown, theme.code),
        ]));
    }
    if total > max {
        lines.push(Line::from(Span::styled(
            format!("    … {} more lines", format_count((total - max) as u64)),
            theme.dim,
        )));
    }
    lines
}

fn capped_lines(
    text: &str,
    width: usize,
    style: Style,
    indent: usize,
    max: usize,
) -> Vec<Line<'static>> {
    let pad = " ".repeat(indent);
    let available = width.saturating_sub(indent).max(1);
    let all: Vec<&str> = text.split('\n').collect();
    let mut lines = Vec::new();
    for raw in all.iter().take(max) {
        let shown: String = raw.chars().take(available).collect();
        lines.push(Line::from(Span::styled(format!("{pad}{shown}"), style)));
    }
    if all.len() > max {
        lines.push(Line::from(Span::styled(
            format!(
                "{pad}… {} more lines",
                format_count((all.len() - max) as u64)
            ),
            Style::new().add_modifier(Modifier::DIM),
        )));
    }
    lines
}

fn json_str(value: &serde_json::Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(|inner| inner.as_str())
        .map(str::to_string)
}

fn json_array_len(value: &serde_json::Value, key: &str) -> usize {
    value
        .get(key)
        .and_then(|inner| inner.as_array())
        .map(|list| list.len())
        .unwrap_or(0)
}

fn first_line(text: &str) -> String {
    text.lines().next().unwrap_or(text).to_string()
}

fn titlecase(text: &str) -> String {
    let mut chars = text.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
        None => String::new(),
    }
}

fn format_count(value: u64) -> String {
    if value >= 1_000_000 {
        format!("{:.1}M", value as f64 / 1_000_000.0)
    } else if value >= 1_000 {
        format!("{:.1}k", value as f64 / 1_000.0)
    } else {
        value.to_string()
    }
}

fn preview_lines(
    text: &str,
    width: usize,
    style: Style,
    indent: usize,
    max: usize,
) -> Vec<Line<'static>> {
    let pad = " ".repeat(indent);
    let available = width.saturating_sub(indent).max(1);
    let mut out: Vec<Line> = Vec::new();
    let mut truncated = false;
    'outer: for raw in text.split('\n') {
        for chunk in wrap_words(raw, available) {
            if out.len() >= max {
                truncated = true;
                break 'outer;
            }
            out.push(Line::from(Span::styled(format!("{pad}{chunk}"), style)));
        }
    }
    if truncated {
        out.push(Line::from(Span::styled(format!("{pad}…"), style)));
    }
    out
}

fn wrap_text(text: &str, width: usize, style: Style, indent: usize) -> Vec<Line<'static>> {
    let pad = " ".repeat(indent);
    let available = width.saturating_sub(indent).max(1);
    let mut lines = Vec::new();
    for raw in text.split('\n') {
        for chunk in wrap_words(raw, available) {
            lines.push(Line::from(Span::styled(format!("{pad}{chunk}"), style)));
        }
    }
    lines
}

pub fn wrap_words(text: &str, width: usize) -> Vec<String> {
    if width == 0 {
        return vec![String::new()];
    }
    let mut out: Vec<String> = Vec::new();
    let mut line = String::new();
    let mut line_width = 0usize;
    for word in text.split(' ') {
        let word_width = UnicodeWidthStr::width(word);
        if word_width > width {
            if !line.is_empty() {
                out.push(std::mem::take(&mut line));
                line_width = 0;
            }
            for chunk in hard_break(word, width) {
                out.push(chunk);
            }
            continue;
        }
        let needed = if line.is_empty() {
            word_width
        } else {
            line_width + 1 + word_width
        };
        if needed > width && !line.is_empty() {
            out.push(std::mem::take(&mut line));
            line_width = 0;
        }
        if !line.is_empty() {
            line.push(' ');
            line_width += 1;
        }
        line.push_str(word);
        line_width += word_width;
    }
    if !line.is_empty() || out.is_empty() {
        out.push(line);
    }
    out
}

fn hard_break(word: &str, width: usize) -> Vec<String> {
    let mut out = Vec::new();
    let mut chunk = String::new();
    let mut chunk_width = 0usize;
    for ch in word.chars() {
        let char_width = ch.width().unwrap_or(0);
        if chunk_width + char_width > width && !chunk.is_empty() {
            out.push(std::mem::take(&mut chunk));
            chunk_width = 0;
        }
        chunk.push(ch);
        chunk_width += char_width;
    }
    if !chunk.is_empty() {
        out.push(chunk);
    }
    out
}
