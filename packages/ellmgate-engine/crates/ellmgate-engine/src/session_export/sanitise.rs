use std::collections::BTreeMap;

use ellmgate_platform_log::redaction;

use super::bundle::{MAX_COUNTERS, is_valid_count_key};

pub(crate) const SCANNER: &str = "ellmgate-secrets";
pub(crate) const SCANNER_VERSION: &str = "1.0.0";
const TRUNCATION_MARKER: &str = "\n[truncated]";
const OTHER_KIND: &str = "other";

#[derive(Debug, Clone)]
pub(crate) struct PathContext {
    roots: Vec<String>,
    home: Option<String>,
}

fn trimmed_root(path: &str) -> Option<String> {
    let normalised = path.replace('\\', "/");
    let trimmed = normalised.trim_end_matches('/');
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

impl PathContext {
    pub(crate) fn new(roots: &[&str], home: Option<&str>) -> Self {
        let mut list: Vec<String> = roots.iter().filter_map(|root| trimmed_root(root)).collect();
        list.sort_by_key(|root| std::cmp::Reverse(root.len()));
        list.dedup();
        PathContext {
            roots: list,
            home: home.and_then(trimmed_root),
        }
    }

    pub(crate) fn from_environment(roots: &[&str]) -> Self {
        let home = Some(crate::config::home()).filter(|home| !home.is_empty());
        PathContext::new(roots, home.as_deref())
    }

    pub(crate) fn relative_path(&self, path: &str) -> Option<String> {
        let normalised = path.replace('\\', "/");
        self.roots.iter().find_map(|root| {
            normalised
                .strip_prefix(root.as_str())
                .and_then(|rest| rest.strip_prefix('/'))
                .filter(|rest| !rest.is_empty())
                .map(str::to_string)
        })
    }

    pub(crate) fn normalise_text(&self, text: &str) -> String {
        let mut out = text.to_string();
        for root in &self.roots {
            out = replace_prefixed(&out, root, "");
        }
        if let Some(home) = &self.home {
            out = out.replace(home.as_str(), "~");
        }
        out
    }
}

fn replace_prefixed(text: &str, root: &str, replacement: &str) -> String {
    let with_slash = format!("{root}/");
    let replaced = text.replace(&with_slash, replacement);
    let windows_root = root.replace('/', "\\");
    if windows_root == root {
        return replaced;
    }
    replaced.replace(&format!("{windows_root}\\"), replacement)
}

#[derive(Debug, Default, Clone)]
pub(crate) struct RedactionTally {
    counts: BTreeMap<String, u64>,
}

fn counter_key(kind: &str) -> String {
    let lowered: String = kind
        .to_ascii_lowercase()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' {
                c
            } else {
                '_'
            }
        })
        .take(64)
        .collect();
    if is_valid_count_key(&lowered) {
        lowered
    } else {
        String::from(OTHER_KIND)
    }
}

impl RedactionTally {
    pub(crate) fn redact(&mut self, text: &str) -> String {
        if text.is_empty() {
            return String::new();
        }
        let detections = redaction::detect(text);
        if detections.is_empty() {
            return text.to_string();
        }
        for detection in detections {
            let key = counter_key(&detection.kind);
            let key = if self.counts.contains_key(&key) || self.counts.len() < MAX_COUNTERS - 1 {
                key
            } else {
                String::from(OTHER_KIND)
            };
            *self.counts.entry(key).or_insert(0) += 1;
        }
        redaction::redact_text(text)
    }

    pub(crate) fn counts(&self) -> BTreeMap<String, u64> {
        self.counts.clone()
    }

    pub(crate) fn total(&self) -> u64 {
        self.counts.values().sum()
    }
}

fn floor_char_boundary(text: &str, index: usize) -> usize {
    if index >= text.len() {
        return text.len();
    }
    (0..=index)
        .rev()
        .find(|candidate| text.is_char_boundary(*candidate))
        .unwrap_or(0)
}

pub(crate) fn truncate_bytes(text: &str, max: usize) -> (String, bool) {
    if text.len() <= max {
        return (text.to_string(), false);
    }
    let budget = max.saturating_sub(TRUNCATION_MARKER.len());
    let cut = floor_char_boundary(text, budget);
    (format!("{}{TRUNCATION_MARKER}", &text[..cut]), true)
}

pub(crate) fn truncate_units(text: &str, max: usize) -> String {
    let mut units = 0usize;
    let mut out = String::new();
    for c in text.chars() {
        units += c.len_utf16();
        if units > max {
            break;
        }
        out.push(c);
    }
    out
}

pub(crate) fn strip_control(text: &str) -> String {
    text.chars()
        .map(|c| {
            if (c as u32) <= 0x1f || c as u32 == 0x7f {
                ' '
            } else {
                c
            }
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}
