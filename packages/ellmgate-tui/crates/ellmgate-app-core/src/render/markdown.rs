use ratatui::style::{Modifier, Style};
use ratatui::text::{Line, Span};
use unicode_width::{UnicodeWidthChar, UnicodeWidthStr};

use crate::theme::Theme;

use super::hard_break;

pub fn markdown_lines(
    text: &str,
    theme: &Theme,
    width: usize,
    conceal: bool,
) -> Vec<Line<'static>> {
    let width = width.max(1);
    let mut out: Vec<Line<'static>> = Vec::new();
    let mut in_code = false;
    let gutter = if conceal { "  " } else { "│ " };

    for raw in text.split('\n') {
        let trimmed = raw.trim_start();

        if trimmed.starts_with("```") {
            in_code = !in_code;
            continue;
        }

        if in_code {
            let content_width = width.saturating_sub(2).max(1);
            let chunks = hard_break(raw, content_width);
            if chunks.is_empty() {
                out.push(Line::from(Span::styled(String::from(gutter), theme.dim)));
            } else {
                for chunk in chunks {
                    let mut spans = vec![Span::styled(String::from(gutter), theme.dim)];
                    spans.extend(highlight_code(&chunk, theme));
                    out.push(Line::from(spans));
                }
            }
            continue;
        }

        if trimmed.is_empty() {
            out.push(Line::from(""));
            continue;
        }

        if trimmed.starts_with('#') {
            let heading = trimmed.trim_start_matches('#').trim_start();
            out.extend(wrap_segments(
                &parse_inline(heading, theme.heading, theme),
                width,
                "",
                "",
                theme.heading,
            ));
            continue;
        }

        if is_thematic_break(trimmed) {
            out.push(Line::from(Span::styled("─".repeat(width), theme.rule)));
            continue;
        }

        if let Some(rest) = trimmed
            .strip_prefix("> ")
            .or_else(|| trimmed.strip_prefix('>'))
        {
            out.extend(wrap_segments(
                &parse_inline(rest.trim_start(), theme.quote, theme),
                width,
                "▏ ",
                "▏ ",
                theme.quote,
            ));
            continue;
        }

        if let Some(rest) = bullet_content(trimmed) {
            out.extend(wrap_segments(
                &parse_inline(rest, Style::default(), theme),
                width,
                "• ",
                "  ",
                theme.accent,
            ));
            continue;
        }

        if let Some((marker, rest)) = ordered_content(trimmed) {
            let cont = " ".repeat(marker.len());
            out.extend(wrap_segments(
                &parse_inline(rest, Style::default(), theme),
                width,
                &marker,
                &cont,
                theme.accent,
            ));
            continue;
        }

        out.extend(wrap_segments(
            &parse_inline(trimmed, Style::default(), theme),
            width,
            "",
            "",
            Style::default(),
        ));
    }

    out
}

fn inline_style(base: Style, theme: &Theme, bold: bool, code: bool) -> Style {
    if code {
        theme.code
    } else if bold {
        base.add_modifier(Modifier::BOLD)
    } else {
        base
    }
}

pub(super) fn parse_inline(text: &str, base: Style, theme: &Theme) -> Vec<(String, Style)> {
    let chars: Vec<char> = text.chars().collect();
    let mut segments: Vec<(String, Style)> = Vec::new();
    let mut current = String::new();
    let mut bold = false;
    let mut code = false;
    let mut i = 0;
    while i < chars.len() {
        if !code && chars[i] == '*' && chars.get(i + 1) == Some(&'*') {
            if !current.is_empty() {
                segments.push((
                    std::mem::take(&mut current),
                    inline_style(base, theme, bold, code),
                ));
            }
            bold = !bold;
            i += 2;
            continue;
        }
        if chars[i] == '`' {
            if !current.is_empty() {
                segments.push((
                    std::mem::take(&mut current),
                    inline_style(base, theme, bold, code),
                ));
            }
            code = !code;
            i += 1;
            continue;
        }
        current.push(chars[i]);
        i += 1;
    }
    if !current.is_empty() {
        segments.push((current, inline_style(base, theme, bold, code)));
    }
    segments
}

pub(super) fn wrap_segments(
    segments: &[(String, Style)],
    width: usize,
    first_prefix: &str,
    cont_prefix: &str,
    prefix_style: Style,
) -> Vec<Line<'static>> {
    let prefix_width =
        UnicodeWidthStr::width(first_prefix).max(UnicodeWidthStr::width(cont_prefix));
    let content_width = width.saturating_sub(prefix_width).max(1);

    let mut chars: Vec<(char, Style)> = Vec::new();
    for (text, style) in segments {
        for ch in text.chars() {
            chars.push((ch, *style));
        }
    }

    let rows = wrap_char_rows(&chars, content_width);
    if rows.is_empty() {
        return vec![Line::from(Span::styled(
            first_prefix.to_string(),
            prefix_style,
        ))];
    }

    let mut lines = Vec::with_capacity(rows.len());
    for (i, row) in rows.iter().enumerate() {
        let prefix = if i == 0 { first_prefix } else { cont_prefix };
        let mut spans = Vec::new();
        if !prefix.is_empty() {
            spans.push(Span::styled(prefix.to_string(), prefix_style));
        }
        spans.extend(row_to_spans(row));
        lines.push(Line::from(spans));
    }
    lines
}

fn wrap_char_rows(chars: &[(char, Style)], width: usize) -> Vec<Vec<(char, Style)>> {
    let width = width.max(1);
    let mut rows: Vec<Vec<(char, Style)>> = Vec::new();
    let mut row: Vec<(char, Style)> = Vec::new();
    let mut row_width = 0usize;
    let mut last_space: Option<usize> = None;
    for &(ch, style) in chars {
        let char_width = ch.width().unwrap_or(0);
        if row_width + char_width > width && !row.is_empty() {
            if let Some(space) = last_space.filter(|&s| s > 0) {
                let tail: Vec<(char, Style)> = row.split_off(space);
                rows.push(std::mem::take(&mut row));
                row = tail.into_iter().skip(1).collect();
                row_width = row.iter().map(|(c, _)| c.width().unwrap_or(0)).sum();
                last_space = None;
            } else {
                rows.push(std::mem::take(&mut row));
                row_width = 0;
            }
        }
        if ch == ' ' {
            last_space = Some(row.len());
        }
        row.push((ch, style));
        row_width += char_width;
    }
    if !row.is_empty() {
        rows.push(row);
    }
    rows
}

fn row_to_spans(row: &[(char, Style)]) -> Vec<Span<'static>> {
    let mut spans = Vec::new();
    let mut text = String::new();
    let mut current: Option<Style> = None;
    for &(ch, style) in row {
        if current != Some(style) {
            if let Some(prev) = current {
                spans.push(Span::styled(std::mem::take(&mut text), prev));
            }
            current = Some(style);
        }
        text.push(ch);
    }
    if let Some(style) = current {
        spans.push(Span::styled(text, style));
    }
    spans
}

fn is_code_keyword(word: &str) -> bool {
    matches!(
        word,
        "fn" | "let"
            | "const"
            | "mut"
            | "pub"
            | "use"
            | "mod"
            | "struct"
            | "enum"
            | "impl"
            | "trait"
            | "type"
            | "where"
            | "as"
            | "dyn"
            | "async"
            | "await"
            | "move"
            | "ref"
            | "self"
            | "Self"
            | "crate"
            | "super"
            | "if"
            | "else"
            | "match"
            | "for"
            | "while"
            | "loop"
            | "break"
            | "continue"
            | "return"
            | "yield"
            | "in"
            | "function"
            | "var"
            | "def"
            | "class"
            | "import"
            | "from"
            | "export"
            | "new"
            | "typeof"
            | "extends"
            | "implements"
            | "interface"
            | "public"
            | "private"
            | "protected"
            | "static"
            | "void"
            | "null"
            | "undefined"
            | "true"
            | "false"
            | "None"
            | "True"
            | "False"
            | "nil"
            | "and"
            | "or"
            | "not"
            | "is"
            | "lambda"
            | "try"
            | "catch"
            | "except"
            | "finally"
            | "throw"
            | "raise"
            | "with"
            | "pass"
            | "elif"
            | "switch"
            | "case"
            | "package"
            | "defer"
            | "func"
    )
}

pub(super) fn highlight_code(text: &str, theme: &Theme) -> Vec<Span<'static>> {
    let chars: Vec<char> = text.chars().collect();
    let mut spans: Vec<Span<'static>> = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        if ch == '/' && chars.get(i + 1) == Some(&'/') {
            let rest: String = chars[i..].iter().collect();
            spans.push(Span::styled(rest, theme.code_comment));
            break;
        }
        if ch == '"' || ch == '\'' || ch == '`' {
            let quote = ch;
            let start = i;
            i += 1;
            while i < chars.len() && chars[i] != quote {
                if chars[i] == '\\' {
                    i += 1;
                }
                i += 1;
            }
            if i < chars.len() {
                i += 1;
            }
            spans.push(Span::styled(
                chars[start..i.min(chars.len())].iter().collect::<String>(),
                theme.code_string,
            ));
            continue;
        }
        if ch.is_ascii_digit() {
            let start = i;
            while i < chars.len()
                && (chars[i].is_alphanumeric() || chars[i] == '.' || chars[i] == '_')
            {
                i += 1;
            }
            spans.push(Span::styled(
                chars[start..i].iter().collect::<String>(),
                theme.code_number,
            ));
            continue;
        }
        if ch.is_alphabetic() || ch == '_' {
            let start = i;
            while i < chars.len() && (chars[i].is_alphanumeric() || chars[i] == '_') {
                i += 1;
            }
            let word: String = chars[start..i].iter().collect();
            let style = if is_code_keyword(&word) {
                theme.code_keyword
            } else {
                theme.code
            };
            spans.push(Span::styled(word, style));
            continue;
        }
        let start = i;
        i += 1;
        while i < chars.len() {
            let next = chars[i];
            if next.is_alphanumeric()
                || next == '_'
                || next == '"'
                || next == '\''
                || next == '`'
                || (next == '/' && chars.get(i + 1) == Some(&'/'))
            {
                break;
            }
            i += 1;
        }
        spans.push(Span::styled(
            chars[start..i].iter().collect::<String>(),
            theme.code,
        ));
    }
    spans
}

fn is_thematic_break(line: &str) -> bool {
    let stripped: String = line.chars().filter(|c| !c.is_whitespace()).collect();
    stripped.len() >= 3
        && (stripped.chars().all(|c| c == '-')
            || stripped.chars().all(|c| c == '*')
            || stripped.chars().all(|c| c == '_'))
}

fn bullet_content(line: &str) -> Option<&str> {
    for marker in ["- ", "* ", "+ "] {
        if let Some(rest) = line.strip_prefix(marker) {
            return Some(rest);
        }
    }
    None
}

fn ordered_content(line: &str) -> Option<(String, &str)> {
    let digits: String = line.chars().take_while(|c| c.is_ascii_digit()).collect();
    if digits.is_empty() {
        return None;
    }
    let rest = &line[digits.len()..];
    let rest = rest
        .strip_prefix(". ")
        .or_else(|| rest.strip_prefix(") "))?;
    Some((format!("{digits}. "), rest))
}
