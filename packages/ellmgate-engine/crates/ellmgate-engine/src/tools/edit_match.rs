use std::ops::Range;

use regex::Regex;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Reindent {
    Keep,
    Prepend(String),
    Strip(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Target {
    pub span: Range<usize>,
    pub reindent: Reindent,
}

impl Target {
    fn verbatim(span: Range<usize>) -> Self {
        Self {
            span,
            reindent: Reindent::Keep,
        }
    }
}

struct LineSpan<'a> {
    text: &'a str,
    start: usize,
    end: usize,
    after_break: Option<usize>,
}

fn line_spans(content: &str) -> Vec<LineSpan<'_>> {
    let mut start = 0;
    content
        .split('\n')
        .map(|raw| {
            let text = raw.strip_suffix('\r').unwrap_or(raw);
            let raw_end = start + raw.len();
            let span = LineSpan {
                text,
                start,
                end: start + text.len(),
                after_break: (raw_end < content.len()).then_some(raw_end + 1),
            };
            start = raw_end + 1;
            span
        })
        .collect()
}

fn leading_space(line: &str) -> &str {
    &line[..line.len() - line.trim_start().len()]
}

fn first_text_line(text: &str) -> Option<&str> {
    text.split('\n').find(|line| !line.trim().is_empty())
}

fn verbatim_targets(content: &str, needle: &str) -> Vec<Target> {
    content
        .match_indices(needle)
        .map(|(start, found)| Target::verbatim(start..start + found.len()))
        .collect()
}

fn indent_relation(file_lines: &[LineSpan], needle_lines: &[&str]) -> Reindent {
    let mut relation: Option<Reindent> = None;
    for (file_line, needle_line) in file_lines.iter().zip(needle_lines) {
        if needle_line.trim().is_empty() {
            continue;
        }
        let file_lead = leading_space(file_line.text);
        let needle_lead = leading_space(needle_line);
        let this = if let Some(extra) = file_lead.strip_suffix(needle_lead) {
            Reindent::Prepend(extra.to_string())
        } else if let Some(extra) = needle_lead.strip_suffix(file_lead) {
            Reindent::Strip(extra.to_string())
        } else {
            return Reindent::Keep;
        };
        match &relation {
            Some(seen) if *seen != this => return Reindent::Keep,
            _ => relation = Some(this),
        }
    }
    match relation {
        Some(Reindent::Prepend(extra) | Reindent::Strip(extra)) if extra.is_empty() => {
            Reindent::Keep
        }
        Some(found) => found,
        None => Reindent::Keep,
    }
}

fn line_window_targets(content: &str, needle: &str) -> Vec<Target> {
    let wants_line_break = needle.ends_with('\n');
    let body = needle.strip_suffix('\n').unwrap_or(needle);
    let needle_lines: Vec<&str> = body.split('\n').collect();
    if needle_lines.iter().all(|line| line.trim().is_empty()) {
        return Vec::new();
    }
    let lines = line_spans(content);
    if lines.len() < needle_lines.len() {
        return Vec::new();
    }
    (0..=lines.len() - needle_lines.len())
        .filter_map(|first| {
            let window = &lines[first..first + needle_lines.len()];
            let aligned = window
                .iter()
                .zip(&needle_lines)
                .all(|(line, wanted)| line.text.trim() == wanted.trim());
            if !aligned {
                return None;
            }
            let last = &window[window.len() - 1];
            let end = match last.after_break {
                Some(next_line) if wants_line_break => next_line,
                _ => last.end,
            };
            Some(Target {
                span: window[0].start..end,
                reindent: indent_relation(window, &needle_lines),
            })
        })
        .collect()
}

fn spacing_pattern(needle: &str) -> Option<Regex> {
    let words: Vec<String> = needle.split_whitespace().map(regex::escape).collect();
    if words.is_empty() {
        return None;
    }
    Regex::new(&words.join(r"\s+")).ok()
}

fn loose_spacing_targets(content: &str, needle: &str) -> Vec<Target> {
    spacing_pattern(needle)
        .map(|pattern| {
            pattern
                .find_iter(content)
                .map(|found| Target::verbatim(found.range()))
                .collect()
        })
        .unwrap_or_default()
}

fn decode_escapes(text: &str) -> String {
    let mut decoded = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        let escaped = match (ch, chars.peek()) {
            ('\\', Some('n')) => Some('\n'),
            ('\\', Some('t')) => Some('\t'),
            ('\\', Some('r')) => Some('\r'),
            ('\\', Some(&quote @ ('"' | '\'' | '`' | '\\'))) => Some(quote),
            _ => None,
        };
        match escaped {
            Some(actual) => {
                chars.next();
                decoded.push(actual);
            }
            None => decoded.push(ch),
        }
    }
    decoded
}

fn targets_for(content: &str, needle: &str) -> Vec<Target> {
    let strategies: [fn(&str, &str) -> Vec<Target>; 3] =
        [verbatim_targets, line_window_targets, loose_spacing_targets];
    strategies
        .iter()
        .map(|strategy| strategy(content, needle))
        .find(|found| !found.is_empty())
        .unwrap_or_default()
}

pub fn locate(content: &str, needle: &str) -> Vec<Target> {
    if needle.is_empty() {
        return Vec::new();
    }
    let found = targets_for(content, needle);
    if !found.is_empty() {
        return found;
    }
    let decoded = decode_escapes(needle);
    if decoded == needle {
        return Vec::new();
    }
    targets_for(content, &decoded)
}

pub fn disjoint(targets: Vec<Target>) -> Vec<Target> {
    let mut kept: Vec<Target> = Vec::with_capacity(targets.len());
    for target in targets {
        let clear = kept
            .last()
            .map(|previous| previous.span.end <= target.span.start)
            .unwrap_or(true);
        if clear {
            kept.push(target);
        }
    }
    kept
}

fn reindented(replacement: &str, needle: &str, reindent: &Reindent) -> String {
    let same_footing = match (first_text_line(replacement), first_text_line(needle)) {
        (Some(new_line), Some(old_line)) => leading_space(new_line) == leading_space(old_line),
        _ => false,
    };
    if !same_footing {
        return replacement.to_string();
    }
    let adjust = |line: &str| -> String {
        if line.trim().is_empty() {
            return line.to_string();
        }
        match reindent {
            Reindent::Keep => line.to_string(),
            Reindent::Prepend(extra) => format!("{extra}{line}"),
            Reindent::Strip(extra) => line
                .strip_prefix(extra.as_str())
                .unwrap_or(line)
                .to_string(),
        }
    };
    replacement
        .split('\n')
        .map(adjust)
        .collect::<Vec<_>>()
        .join("\n")
}

pub fn splice(content: &str, targets: &[Target], needle: &str, replacement: &str) -> String {
    let mut output = String::with_capacity(content.len() + replacement.len());
    let mut next = 0;
    for target in targets {
        output.push_str(&content[next..target.span.start]);
        output.push_str(&reindented(replacement, needle, &target.reindent));
        next = target.span.end;
    }
    output.push_str(&content[next..]);
    output
}
