use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use crate::admin::LanguagePolicyManaged;

pub const EM_DASH: char = '\u{2014}';

const NEVER_CLEANED: [char; 5] = [' ', '\t', '\n', '\r', '`'];

pub fn mapped_replacement(c: char) -> Option<&'static str> {
    match c {
        '\u{2013}' => Some("-"),
        '\u{2026}' => Some("..."),
        '\u{201C}' | '\u{201D}' => Some("\""),
        '\u{2018}' | '\u{2019}' => Some("'"),
        _ => None,
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CleanupRules {
    replacements: HashMap<char, &'static str>,
    spacing_dash: bool,
    deleted: HashSet<char>,
}

fn single_cleanable_char(entry: &str) -> Option<char> {
    let mut chars = entry.chars();
    let first = chars.next()?;
    if chars.next().is_some() || NEVER_CLEANED.contains(&first) {
        return None;
    }
    Some(first)
}

impl CleanupRules {
    pub fn from_policy(policy: &LanguagePolicyManaged) -> Option<Arc<Self>> {
        if !policy.enabled {
            return None;
        }
        let cleanable: HashSet<char> = policy
            .forbidden_characters
            .iter()
            .filter_map(|entry| single_cleanable_char(entry))
            .collect();
        if cleanable.is_empty() {
            return None;
        }
        let replacements = cleanable
            .iter()
            .filter_map(|c| mapped_replacement(*c).map(|replacement| (*c, replacement)))
            .collect();
        let deleted = cleanable
            .iter()
            .copied()
            .filter(|c| *c != EM_DASH && mapped_replacement(*c).is_none())
            .collect();
        Some(Arc::new(Self {
            replacements,
            spacing_dash: cleanable.contains(&EM_DASH),
            deleted,
        }))
    }

    fn is_spacing_char(&self, c: char) -> bool {
        (c == EM_DASH && self.spacing_dash) || self.deleted.contains(&c)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Mode {
    LineStart,
    Prose,
    Inline,
    FenceOpen,
    Fence,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum FenceLine {
    Leading,
    Marker,
    Trailing,
    Other,
}

#[derive(Debug, Clone, Default)]
struct SpacingRun {
    has_dash: bool,
    has_deleted: bool,
    has_space: bool,
    text: String,
    at_line_start: bool,
}

fn leading_spaces(text: &str) -> &str {
    let end = text.len() - text.trim_start_matches(' ').len();
    &text[..end]
}

impl SpacingRun {
    fn resolve(&self, at_line_end: bool) -> String {
        if !self.has_dash && !self.has_deleted {
            return self.text.clone();
        }
        let indent = if self.at_line_start {
            leading_spaces(&self.text)
        } else {
            ""
        };
        if self.has_dash {
            let lead = if self.at_line_start { indent } else { " " };
            let trail = if at_line_end { "" } else { " " };
            return format!("{lead}-{trail}");
        }
        if self.at_line_start {
            return if at_line_end {
                String::new()
            } else {
                indent.to_string()
            };
        }
        if self.has_space && !at_line_end {
            " ".to_string()
        } else {
            String::new()
        }
    }
}

#[derive(Debug, Clone)]
pub struct ProseCleaner {
    rules: Arc<CleanupRules>,
    mode: Mode,
    held: String,
    marker_char: Option<char>,
    marker_len: usize,
    line_has_content: bool,
    run: Option<SpacingRun>,
    prose_ticks: usize,
    inline_len: usize,
    inline_ticks: usize,
    fence_char: char,
    fence_len: usize,
    opening_run: bool,
    fence_line: FenceLine,
    fence_line_markers: usize,
}

impl ProseCleaner {
    pub fn new(rules: Arc<CleanupRules>) -> Self {
        Self {
            rules,
            mode: Mode::LineStart,
            held: String::new(),
            marker_char: None,
            marker_len: 0,
            line_has_content: false,
            run: None,
            prose_ticks: 0,
            inline_len: 0,
            inline_ticks: 0,
            fence_char: '`',
            fence_len: 0,
            opening_run: false,
            fence_line: FenceLine::Leading,
            fence_line_markers: 0,
        }
    }

    pub fn push(&mut self, chunk: &str) -> String {
        let mut out = String::with_capacity(chunk.len());
        for c in chunk.chars() {
            self.step(c, &mut out);
        }
        out
    }

    pub fn finish(&mut self) -> String {
        let mut out = String::new();
        if self.mode == Mode::LineStart && !self.held.is_empty() {
            let held = std::mem::take(&mut self.held);
            self.replay_as_prose(&held, &mut out);
        }
        if self.mode == Mode::Prose {
            self.flush_run(true, &mut out);
        }
        self.reset_line_start();
        self.run = None;
        self.prose_ticks = 0;
        self.inline_len = 0;
        self.inline_ticks = 0;
        out
    }

    fn step(&mut self, c: char, out: &mut String) {
        match self.mode {
            Mode::LineStart => self.line_start(c, out),
            Mode::Prose => self.prose(c, out),
            Mode::Inline => self.inline(c, out),
            Mode::FenceOpen => self.fence_open(c, out),
            Mode::Fence => self.fence(c, out),
        }
    }

    fn reset_line_start(&mut self) {
        self.mode = Mode::LineStart;
        self.held.clear();
        self.marker_char = None;
        self.marker_len = 0;
        self.line_has_content = false;
    }

    fn flush_run(&mut self, at_line_end: bool, out: &mut String) {
        let Some(run) = self.run.take() else {
            return;
        };
        let resolved = run.resolve(at_line_end);
        if !resolved.trim().is_empty() {
            self.line_has_content = true;
        }
        out.push_str(&resolved);
    }

    fn extend_run(&mut self, c: char) {
        let at_line_start = !self.line_has_content;
        let is_deleted = self.rules.deleted.contains(&c);
        let run = self.run.get_or_insert_with(|| SpacingRun {
            at_line_start,
            ..SpacingRun::default()
        });
        run.has_dash |= c == EM_DASH;
        run.has_deleted |= is_deleted;
        run.has_space |= c == ' ';
        run.text.push(c);
    }

    fn prose(&mut self, c: char, out: &mut String) {
        if self.prose_ticks > 0 && c != '`' {
            self.inline_len = self.prose_ticks;
            self.inline_ticks = 0;
            self.prose_ticks = 0;
            self.mode = Mode::Inline;
            self.inline(c, out);
            return;
        }
        match c {
            '`' => {
                self.flush_run(false, out);
                self.prose_ticks += 1;
                self.line_has_content = true;
                out.push('`');
            }
            '\n' => {
                self.flush_run(true, out);
                self.reset_line_start();
                out.push('\n');
            }
            '\r' => {
                self.flush_run(true, out);
                out.push('\r');
            }
            _ if c == ' ' || self.rules.is_spacing_char(c) => self.extend_run(c),
            _ => {
                self.flush_run(false, out);
                self.line_has_content = true;
                match self.rules.replacements.get(&c) {
                    Some(replacement) => out.push_str(replacement),
                    None => out.push(c),
                }
            }
        }
    }

    fn inline(&mut self, c: char, out: &mut String) {
        if c == '`' {
            self.inline_ticks += 1;
            out.push(c);
            return;
        }
        if self.inline_ticks > 0 && self.inline_ticks == self.inline_len {
            self.inline_ticks = 0;
            self.inline_len = 0;
            self.mode = Mode::Prose;
            self.prose(c, out);
            return;
        }
        self.inline_ticks = 0;
        if c == '\n' {
            self.inline_len = 0;
            self.reset_line_start();
        }
        out.push(c);
    }

    fn replay_as_prose(&mut self, text: &str, out: &mut String) {
        self.mode = Mode::Prose;
        self.held.clear();
        self.marker_char = None;
        self.marker_len = 0;
        for c in text.chars() {
            self.step(c, out);
        }
    }

    fn line_start(&mut self, c: char, out: &mut String) {
        if self.marker_len == 0 && (c == ' ' || c == '\t') {
            self.held.push(c);
            return;
        }
        if (c == '`' || c == '~') && (self.marker_len == 0 || Some(c) == self.marker_char) {
            self.held.push(c);
            self.marker_char = Some(c);
            self.marker_len += 1;
            if self.marker_len < 3 {
                return;
            }
            out.push_str(&self.held);
            self.fence_char = c;
            self.fence_len = self.marker_len;
            self.opening_run = true;
            self.mode = Mode::FenceOpen;
            self.held.clear();
            self.marker_char = None;
            self.marker_len = 0;
            return;
        }
        let mut replay = std::mem::take(&mut self.held);
        replay.push(c);
        self.replay_as_prose(&replay, out);
    }

    fn reset_fence_line(&mut self) {
        self.fence_line = FenceLine::Leading;
        self.fence_line_markers = 0;
    }

    fn fence_open(&mut self, c: char, out: &mut String) {
        if self.opening_run && c == self.fence_char {
            self.fence_len += 1;
            out.push(c);
            return;
        }
        self.opening_run = false;
        if c == '`' && self.fence_char == '`' {
            self.inline_len = self.fence_len;
            self.inline_ticks = 1;
            self.line_has_content = true;
            self.mode = Mode::Inline;
            out.push(c);
            return;
        }
        if c == '\n' {
            self.mode = Mode::Fence;
            self.reset_fence_line();
        }
        out.push(c);
    }

    fn fence(&mut self, c: char, out: &mut String) {
        out.push(c);
        if c == '\n' {
            let closes = matches!(self.fence_line, FenceLine::Marker | FenceLine::Trailing)
                && self.fence_line_markers >= self.fence_len;
            self.reset_fence_line();
            if closes {
                self.reset_line_start();
            }
            return;
        }
        let blank = matches!(c, ' ' | '\t' | '\r');
        self.fence_line = match self.fence_line {
            FenceLine::Leading if c == self.fence_char => {
                self.fence_line_markers = 1;
                FenceLine::Marker
            }
            FenceLine::Leading if c == ' ' || c == '\t' => FenceLine::Leading,
            FenceLine::Leading => FenceLine::Other,
            FenceLine::Marker if c == self.fence_char => {
                self.fence_line_markers += 1;
                FenceLine::Marker
            }
            FenceLine::Marker if blank => FenceLine::Trailing,
            FenceLine::Marker => FenceLine::Other,
            FenceLine::Trailing if blank => FenceLine::Trailing,
            FenceLine::Trailing | FenceLine::Other => FenceLine::Other,
        };
    }
}

pub fn clean_text(rules: &Arc<CleanupRules>, text: &str) -> String {
    let mut cleaner = ProseCleaner::new(Arc::clone(rules));
    let mut out = cleaner.push(text);
    out.push_str(&cleaner.finish());
    out
}

pub fn clean_with_policy(policy: &LanguagePolicyManaged, text: &str) -> String {
    match CleanupRules::from_policy(policy) {
        Some(rules) => clean_text(&rules, text),
        None => text.to_string(),
    }
}
