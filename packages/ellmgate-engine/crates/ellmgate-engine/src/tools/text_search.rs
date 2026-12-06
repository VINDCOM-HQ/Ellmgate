use std::path::Path;
use std::time::{Duration, Instant};

use serde_json::{Value, json};

pub const MAX_FILE_BYTES: u64 = 16 * 1024 * 1024;
const BINARY_SNIFF_BYTES: usize = 8 * 1024;
const MAX_SUBMATCHES_PER_LINE: usize = 100;
pub const DEFAULT_DEADLINE: Duration = Duration::from_secs(20);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Submatch {
    pub text: String,
    pub start: usize,
    pub end: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LineMatch {
    pub path: String,
    pub line_number: usize,
    pub line: String,
    pub line_with_terminator: String,
    pub absolute_offset: usize,
    pub submatches: Vec<Submatch>,
}

impl LineMatch {
    pub fn to_ripgrep_json(&self) -> Value {
        json!({
            "path": { "text": self.path },
            "lines": { "text": self.line_with_terminator },
            "line_number": self.line_number,
            "absolute_offset": self.absolute_offset,
            "submatches": self
                .submatches
                .iter()
                .map(|found| json!({ "match": { "text": found.text }, "start": found.start, "end": found.end }))
                .collect::<Vec<Value>>(),
        })
    }
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct SearchOutcome {
    pub matches: Vec<LineMatch>,
    pub had_errors: bool,
    pub truncated: bool,
}

pub struct SearchRequest<'a> {
    pub root: &'a Path,
    pub pattern: &'a str,
    pub globs: &'a [String],
    pub exclude_git: bool,
    pub max_per_file: Option<usize>,
    pub max_matches: Option<usize>,
    pub deadline: Option<Duration>,
    pub relative_paths: bool,
}

struct Budget {
    remaining: Option<usize>,
    deadline: Option<Instant>,
}

impl Budget {
    fn exhausted(&self) -> bool {
        self.remaining == Some(0)
            || self
                .deadline
                .is_some_and(|deadline| Instant::now() >= deadline)
    }
}

pub fn search(request: &SearchRequest) -> Option<SearchOutcome> {
    let matcher = regex::bytes::Regex::new(request.pattern).ok()?;
    let walk = super::file_walk::walker(request.root, request.globs, request.exclude_git)?;
    let mut budget = Budget {
        remaining: request.max_matches,
        deadline: request.deadline.map(|limit| Instant::now() + limit),
    };
    let mut outcome = SearchOutcome::default();
    for entry in walk {
        if budget.exhausted() {
            outcome.truncated = true;
            break;
        }
        let Ok(entry) = entry else {
            outcome.had_errors = true;
            continue;
        };
        if !entry.file_type().is_some_and(|kind| kind.is_file()) {
            continue;
        }
        match read_searchable(entry.path()) {
            Ok(Some(text)) => {
                let path = display_path(request, entry.path());
                let limit = request
                    .max_per_file
                    .unwrap_or(usize::MAX)
                    .min(budget.remaining.unwrap_or(usize::MAX));
                let found = search_text(&matcher, &text, &path, limit);
                budget.remaining = budget
                    .remaining
                    .map(|left| left.saturating_sub(found.len()));
                outcome.matches.extend(found);
            }
            Ok(None) => {}
            Err(_) => outcome.had_errors = true,
        }
    }
    Some(outcome)
}

fn read_searchable(path: &Path) -> std::io::Result<Option<Vec<u8>>> {
    if std::fs::metadata(path)?.len() > MAX_FILE_BYTES {
        return Ok(None);
    }
    let bytes = std::fs::read(path)?;
    Ok(decode(bytes))
}

fn utf16_to_utf8(bytes: &[u8], little_endian: bool) -> Vec<u8> {
    let units: Vec<u16> = bytes
        .chunks(2)
        .filter(|pair| pair.len() == 2)
        .map(|pair| {
            if little_endian {
                u16::from_le_bytes([pair[0], pair[1]])
            } else {
                u16::from_be_bytes([pair[0], pair[1]])
            }
        })
        .collect();
    String::from_utf16_lossy(&units).into_bytes()
}

fn decode(bytes: Vec<u8>) -> Option<Vec<u8>> {
    if let Some(rest) = bytes.strip_prefix(&[0xFF, 0xFE]) {
        return Some(utf16_to_utf8(rest, true));
    }
    if let Some(rest) = bytes.strip_prefix(&[0xFE, 0xFF]) {
        return Some(utf16_to_utf8(rest, false));
    }
    let text = bytes
        .strip_prefix(&[0xEF, 0xBB, 0xBF])
        .map(<[u8]>::to_vec)
        .unwrap_or(bytes);
    let sniff = &text[..text.len().min(BINARY_SNIFF_BYTES)];
    if sniff.contains(&0) {
        return None;
    }
    Some(match text.iter().position(|byte| *byte == 0) {
        Some(nul) => text[..nul].to_vec(),
        None => text,
    })
}

fn display_path(request: &SearchRequest, path: &Path) -> String {
    let shown = if request.relative_paths {
        path.strip_prefix(request.root)
            .ok()
            .filter(|relative| !relative.as_os_str().is_empty())
            .unwrap_or(path)
    } else {
        path
    };
    shown.to_string_lossy().into_owned()
}

fn search_text(
    matcher: &regex::bytes::Regex,
    bytes: &[u8],
    path: &str,
    limit: usize,
) -> Vec<LineMatch> {
    let mut found = Vec::new();
    let mut offset = 0;
    for (index, raw_line) in bytes.split_inclusive(|byte| *byte == b'\n').enumerate() {
        if found.len() >= limit {
            break;
        }
        let line = raw_line.strip_suffix(b"\n").unwrap_or(raw_line);
        let submatches: Vec<Submatch> = matcher
            .find_iter(line)
            .take(MAX_SUBMATCHES_PER_LINE)
            .map(|hit| Submatch {
                text: String::from_utf8_lossy(hit.as_bytes()).into_owned(),
                start: hit.start(),
                end: hit.end(),
            })
            .collect();
        if !submatches.is_empty() {
            found.push(LineMatch {
                path: path.to_string(),
                line_number: index + 1,
                line: String::from_utf8_lossy(line).into_owned(),
                line_with_terminator: String::from_utf8_lossy(raw_line).into_owned(),
                absolute_offset: offset,
                submatches,
            });
        }
        offset += raw_line.len();
    }
    found
}

#[cfg(test)]
#[path = "text_search_tests.rs"]
mod tests;
