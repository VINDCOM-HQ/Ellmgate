use ratatui::style::Style;
use ratatui::text::{Line, Span};
use unicode_width::UnicodeWidthChar;

use crate::theme::Theme;

use super::wrap_words;

const SPLIT_DIFF_MIN_WIDTH: usize = 120;

fn is_diff_header(raw: &str) -> bool {
    raw.starts_with("--- ")
        || raw.starts_with("+++ ")
        || raw.starts_with("diff ")
        || raw.starts_with("Index: ")
        || raw.starts_with("====")
}

pub(super) fn render_diff(
    diff: &str,
    theme: &Theme,
    max: usize,
    width: usize,
    wrap: bool,
) -> Vec<Line<'static>> {
    if !wrap && width > SPLIT_DIFF_MIN_WIDTH {
        split_diff_lines(diff, theme, max, width)
    } else {
        diff_lines(diff, theme, max, width, wrap)
    }
}

fn gutter_lines(
    style: Style,
    old: Option<u32>,
    new: Option<u32>,
    sign: char,
    content: &str,
    width: usize,
    wrap: bool,
) -> Vec<Line<'static>> {
    if !wrap {
        return vec![gutter_line(style, old, new, sign, content)];
    }
    let avail = width.saturating_sub(13).max(8);
    let chunks = wrap_words(content, avail);
    if chunks.len() <= 1 {
        return vec![gutter_line(style, old, new, sign, content)];
    }
    let mut out = Vec::with_capacity(chunks.len());
    for (index, chunk) in chunks.iter().enumerate() {
        if index == 0 {
            out.push(gutter_line(style, old, new, sign, chunk));
        } else {
            out.push(Line::from(Span::styled(
                format!("             {chunk}"),
                style,
            )));
        }
    }
    out
}

pub(super) fn diff_lines(
    diff: &str,
    theme: &Theme,
    max: usize,
    width: usize,
    wrap: bool,
) -> Vec<Line<'static>> {
    let mut out: Vec<Line> = Vec::new();
    let mut old_ln = 0u32;
    let mut new_ln = 0u32;
    for raw in diff.split('\n') {
        if is_diff_header(raw) {
            continue;
        }
        if out.len() >= max {
            out.push(Line::from(Span::styled(String::from("    …"), theme.dim)));
            break;
        }
        if raw.starts_with("@@") {
            if let Some((old_start, new_start)) = parse_hunk_header(raw) {
                old_ln = old_start;
                new_ln = new_start;
            }
            out.push(Line::from(Span::styled(
                format!("           {}", raw.trim()),
                theme.diff_meta,
            )));
            continue;
        }
        match raw.chars().next() {
            Some('+') => {
                out.extend(gutter_lines(
                    theme.diff_add,
                    None,
                    Some(new_ln),
                    '+',
                    &raw[1..],
                    width,
                    wrap,
                ));
                new_ln += 1;
            }
            Some('-') => {
                out.extend(gutter_lines(
                    theme.diff_del,
                    Some(old_ln),
                    None,
                    '-',
                    &raw[1..],
                    width,
                    wrap,
                ));
                old_ln += 1;
            }
            Some('\\') => out.push(Line::from(Span::styled(
                format!("           {raw}"),
                theme.dim,
            ))),
            _ => {
                let content = raw.strip_prefix(' ').unwrap_or(raw);
                out.extend(gutter_lines(
                    theme.dim,
                    Some(old_ln),
                    Some(new_ln),
                    ' ',
                    content,
                    width,
                    wrap,
                ));
                old_ln += 1;
                new_ln += 1;
            }
        }
    }
    out
}

fn gutter_line(
    style: Style,
    old: Option<u32>,
    new: Option<u32>,
    sign: char,
    content: &str,
) -> Line<'static> {
    let old_gutter = old
        .map(|n| format!("{n:>4}"))
        .unwrap_or_else(|| "    ".into());
    let new_gutter = new
        .map(|n| format!("{n:>4}"))
        .unwrap_or_else(|| "    ".into());
    Line::from(Span::styled(
        format!("  {old_gutter} {new_gutter} {sign}{content}"),
        style,
    ))
}

fn split_column_width(width: usize) -> usize {
    width.saturating_sub(15) / 2
}

fn split_side(ln: Option<u32>, content: &str, col: usize) -> String {
    let gutter = ln
        .map(|n| format!("{n:>4}"))
        .unwrap_or_else(|| "    ".into());
    let mut body = String::new();
    let mut used = 0usize;
    for ch in content.chars() {
        let cw = UnicodeWidthChar::width(ch).unwrap_or(0);
        if used + cw > col {
            break;
        }
        body.push(ch);
        used += cw;
    }
    let pad = col.saturating_sub(used);
    format!("{gutter} {body}{}", " ".repeat(pad))
}

fn split_row(
    left: Option<&(u32, String)>,
    right: Option<&(u32, String)>,
    col: usize,
    theme: &Theme,
) -> Line<'static> {
    let (left_style, left_text) = match left {
        Some((n, content)) => (theme.diff_del, split_side(Some(*n), content, col)),
        None => (theme.dim, split_side(None, "", col)),
    };
    let (right_style, right_text) = match right {
        Some((n, content)) => (theme.diff_add, split_side(Some(*n), content, col)),
        None => (theme.dim, split_side(None, "", col)),
    };
    Line::from(vec![
        Span::raw("  "),
        Span::styled(left_text, left_style),
        Span::styled(" │ ", theme.diff_meta),
        Span::styled(right_text, right_style),
    ])
}

fn flush_split(
    out: &mut Vec<Line<'static>>,
    dels: &mut Vec<(u32, String)>,
    adds: &mut Vec<(u32, String)>,
    col: usize,
    theme: &Theme,
) {
    let rows = dels.len().max(adds.len());
    for index in 0..rows {
        out.push(split_row(dels.get(index), adds.get(index), col, theme));
    }
    dels.clear();
    adds.clear();
}

fn split_diff_lines(diff: &str, theme: &Theme, max: usize, width: usize) -> Vec<Line<'static>> {
    let col = split_column_width(width).max(4);
    let mut out: Vec<Line<'static>> = Vec::new();
    let mut dels: Vec<(u32, String)> = Vec::new();
    let mut adds: Vec<(u32, String)> = Vec::new();
    let mut old_ln = 0u32;
    let mut new_ln = 0u32;

    for raw in diff.split('\n') {
        if is_diff_header(raw) {
            continue;
        }
        if raw.starts_with("@@") {
            flush_split(&mut out, &mut dels, &mut adds, col, theme);
            if let Some((old_start, new_start)) = parse_hunk_header(raw) {
                old_ln = old_start;
                new_ln = new_start;
            }
            out.push(Line::from(Span::styled(
                format!("  {}", raw.trim()),
                theme.diff_meta,
            )));
            continue;
        }
        match raw.chars().next() {
            Some('+') => {
                adds.push((new_ln, raw[1..].to_string()));
                new_ln += 1;
            }
            Some('-') => {
                dels.push((old_ln, raw[1..].to_string()));
                old_ln += 1;
            }
            Some('\\') => {}
            _ => {
                flush_split(&mut out, &mut dels, &mut adds, col, theme);
                let content = raw.strip_prefix(' ').unwrap_or(raw);
                out.push(Line::from(vec![
                    Span::raw("  "),
                    Span::styled(split_side(Some(old_ln), content, col), theme.dim),
                    Span::styled(" │ ", theme.diff_meta),
                    Span::styled(split_side(Some(new_ln), content, col), theme.dim),
                ]));
                old_ln += 1;
                new_ln += 1;
            }
        }
    }
    flush_split(&mut out, &mut dels, &mut adds, col, theme);

    if out.len() > max {
        out.truncate(max);
        out.push(Line::from(Span::styled(String::from("    …"), theme.dim)));
    }
    out
}

pub(super) fn parse_hunk_header(line: &str) -> Option<(u32, u32)> {
    let body = line.trim_start_matches('@');
    let counts = body.split("@@").next().unwrap_or(body);
    let mut old = None;
    let mut new = None;
    for token in counts.split_whitespace() {
        if let Some(rest) = token.strip_prefix('-') {
            old = rest.split(',').next().and_then(|n| n.parse().ok());
        } else if let Some(rest) = token.strip_prefix('+') {
            new = rest.split(',').next().and_then(|n| n.parse().ok());
        }
    }
    Some((old?, new?))
}
