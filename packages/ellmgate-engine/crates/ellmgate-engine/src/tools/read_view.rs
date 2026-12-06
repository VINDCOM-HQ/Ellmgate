pub const DEFAULT_WINDOW_LINES: usize = 800;
pub const OUTPUT_BUDGET_BYTES: usize = 32 * 1024;
pub const LINE_CHAR_CAP: usize = 500;
const PREVIEW_LINES: usize = 12;

pub struct ReadWindow<'a> {
    pub label: &'a str,
    pub start: usize,
    pub max_lines: Option<usize>,
}

#[derive(Debug, PartialEq, Eq)]
pub struct RenderedWindow {
    pub output: String,
    pub preview: String,
    pub truncated: bool,
    pub first_line: usize,
    pub last_line: usize,
    pub total_lines: usize,
}

enum Stop {
    EndOfFile,
    LineLimit,
    Budget,
}

fn split_lines(text: &str) -> Vec<&str> {
    text.lines()
        .map(|line| line.strip_suffix('\r').unwrap_or(line))
        .collect()
}

fn clip(line: &str) -> String {
    let length = line.chars().count();
    if length <= LINE_CHAR_CAP {
        return line.to_string();
    }
    let kept: String = line.chars().take(LINE_CHAR_CAP).collect();
    format!("{kept}… (+{} chars)", length - LINE_CHAR_CAP)
}

fn collect(lines: &[&str], start: usize, max_lines: usize) -> (Vec<String>, Stop) {
    let mut shown: Vec<String> = Vec::new();
    let mut spent = 0usize;
    for line in lines.iter().skip(start) {
        if shown.len() == max_lines {
            return (shown, Stop::LineLimit);
        }
        let clipped = clip(line);
        if !shown.is_empty() && spent + clipped.len() > OUTPUT_BUDGET_BYTES {
            return (shown, Stop::Budget);
        }
        spent += clipped.len() + 1;
        shown.push(clipped);
    }
    (shown, Stop::EndOfFile)
}

fn footer(stop: &Stop, last_line: usize, total: usize) -> String {
    match stop {
        Stop::EndOfFile => String::from("[end of file]"),
        Stop::LineLimit => {
            let remaining = total - last_line;
            let noun = if remaining == 1 { "line" } else { "lines" };
            format!("[{remaining} more {noun}: read again with offset {last_line}]")
        }
        Stop::Budget => format!(
            "[output budget of {} KiB reached: read again with offset {last_line}]",
            OUTPUT_BUDGET_BYTES / 1024
        ),
    }
}

fn empty_window(window: &ReadWindow<'_>, total: usize) -> RenderedWindow {
    let output = if total == 0 {
        format!("{}: empty file", window.label)
    } else {
        format!(
            "{}: offset {} is past the last line ({total})",
            window.label, window.start
        )
    };
    RenderedWindow {
        output,
        preview: String::new(),
        truncated: false,
        first_line: 0,
        last_line: 0,
        total_lines: total,
    }
}

pub fn render_window(text: &str, window: &ReadWindow<'_>) -> RenderedWindow {
    let lines = split_lines(text);
    let total = lines.len();
    let max_lines = window.max_lines.unwrap_or(DEFAULT_WINDOW_LINES).max(1);
    let (shown, stop) = collect(&lines, window.start, max_lines);
    if shown.is_empty() {
        return empty_window(window, total);
    }
    let first_line = window.start + 1;
    let last_line = window.start + shown.len();
    let width = last_line.to_string().len();
    let body: Vec<String> = shown
        .iter()
        .zip(first_line..)
        .map(|(line, number)| format!("{number:>width$}: {line}"))
        .collect();
    let stop = match stop {
        Stop::LineLimit if last_line == total => Stop::EndOfFile,
        other => other,
    };
    let output = format!(
        "{}: lines {first_line}-{last_line} of {total}\n{}\n{}",
        window.label,
        body.join("\n"),
        footer(&stop, last_line, total)
    );
    RenderedWindow {
        output,
        preview: shown
            .iter()
            .take(PREVIEW_LINES)
            .cloned()
            .collect::<Vec<_>>()
            .join("\n"),
        truncated: !matches!(stop, Stop::EndOfFile),
        first_line,
        last_line,
        total_lines: total,
    }
}
