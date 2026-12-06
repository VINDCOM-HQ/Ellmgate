use futures::future::BoxFuture;

pub const REDACTED_CONTINUATION: &str = "***REDACTED***";

const MIN_SCAN_STEP: usize = 32;
const MAX_HELD_BYTES: usize = 16 * 1024;
const MIN_CONTEXT_BYTES: usize = 128;
const MAX_CONTEXT_BYTES: usize = 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReplySpan {
    pub start: usize,
    pub end: usize,
    pub replacement: Option<String>,
    pub tag: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReplyScan {
    Spans(Vec<ReplySpan>),
    Block,
}

pub trait ReplyDetector: Send {
    fn holdback(&self) -> usize;
    fn scan(&mut self, text: &str, window_start: usize) -> ReplyScan;
    fn commit(&mut self, span: &ReplySpan);
    fn report(self: Box<Self>) -> BoxFuture<'static, ()>;

    fn fork(&self) -> Option<Box<dyn ReplyDetector>> {
        None
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RedactStep {
    Emit(String),
    Block,
}

struct Held {
    start: usize,
    end: usize,
    replacement: Option<String>,
    members: Vec<ReplySpan>,
}

struct Cut {
    at: usize,
    suppress: bool,
}

pub struct StreamRedactor {
    detector: Box<dyn ReplyDetector>,
    context: String,
    pending: String,
    pending_significant: usize,
    unscanned: usize,
    suppressing: bool,
    blocked: bool,
}

impl StreamRedactor {
    #[must_use]
    pub fn new(detector: Box<dyn ReplyDetector>) -> Self {
        Self {
            detector,
            context: String::new(),
            pending: String::new(),
            pending_significant: 0,
            unscanned: 0,
            suppressing: false,
            blocked: false,
        }
    }

    pub fn feed(&mut self, delta: &str) -> RedactStep {
        if self.blocked {
            return RedactStep::Block;
        }
        let accepted = self.accept(delta);
        if accepted.is_empty() {
            return RedactStep::Emit(String::new());
        }
        self.pending_significant += significant(accepted);
        self.unscanned += accepted.len();
        self.pending.push_str(accepted);
        if !self.due() {
            return RedactStep::Emit(String::new());
        }
        self.advance(false)
    }

    pub fn finish(&mut self) -> RedactStep {
        if self.blocked {
            return RedactStep::Block;
        }
        self.suppressing = false;
        if self.pending.is_empty() {
            return RedactStep::Emit(String::new());
        }
        self.advance(true)
    }

    #[must_use]
    pub fn is_blocked(&self) -> bool {
        self.blocked
    }

    pub fn report(self) -> BoxFuture<'static, ()> {
        self.detector.report()
    }

    fn accept<'a>(&mut self, delta: &'a str) -> &'a str {
        if !self.suppressing {
            return delta;
        }
        match delta.char_indices().find(|(_, c)| c.is_whitespace()) {
            Some((at, _)) => {
                self.suppressing = false;
                &delta[at..]
            }
            None => "",
        }
    }

    fn hold(&self) -> usize {
        self.detector.holdback().max(1)
    }

    fn due(&self) -> bool {
        let hold = self.hold();
        let step = (hold / 4).max(MIN_SCAN_STEP).max(self.pending.len() / 4);
        self.pending.len() > MAX_HELD_BYTES
            || (self.unscanned >= step && self.pending_significant > hold)
    }

    fn advance(&mut self, complete: bool) -> RedactStep {
        let window_start = self.context.len();
        let mut text = String::with_capacity(window_start + self.pending.len());
        text.push_str(&self.context);
        text.push_str(&self.pending);
        let spans = match self.detector.scan(&text, window_start) {
            ReplyScan::Block => {
                self.blocked = true;
                self.pending.clear();
                return RedactStep::Block;
            }
            ReplyScan::Spans(spans) => held_spans(&text, spans, window_start),
        };
        let cut = if complete {
            Cut {
                at: self.pending.len(),
                suppress: false,
            }
        } else {
            self.choose_cut(&spans)
        };
        let emitted = render(&self.pending, cut.at, &spans);
        for held in spans.iter().filter(|held| held.end <= cut.at) {
            for member in &held.members {
                self.detector.commit(member);
            }
        }
        let rest = self.pending.split_off(cut.at);
        let head = std::mem::replace(&mut self.pending, rest);
        self.remember(&head);
        self.pending_significant = significant(&self.pending);
        self.unscanned = 0;
        self.suppressing = cut.suppress;
        RedactStep::Emit(emitted)
    }

    fn choose_cut(&self, spans: &[Held]) -> Cut {
        let len = self.pending.len();
        let forced = len > MAX_HELD_BYTES;
        let limit = hold_limit(&self.pending, self.hold());
        let candidate = match last_boundary(&self.pending, limit) {
            Some(at) => at,
            None if forced => limit,
            None => {
                return Cut {
                    at: 0,
                    suppress: false,
                };
            }
        };
        match spans
            .iter()
            .find(|held| held.start < candidate && candidate < held.end)
        {
            None => Cut {
                at: candidate,
                suppress: false,
            },
            Some(held) if !forced || held.start > 0 => Cut {
                at: held.start,
                suppress: false,
            },
            Some(held) => Cut {
                at: held.end,
                suppress: held.end >= len,
            },
        }
    }

    fn remember(&mut self, emitted_raw: &str) {
        let keep = self.hold().clamp(MIN_CONTEXT_BYTES, MAX_CONTEXT_BYTES);
        self.context.push_str(emitted_raw);
        if self.context.len() > keep {
            let from = ceil_boundary(&self.context, self.context.len() - keep);
            self.context = self.context.split_off(from);
        }
    }
}

fn significant(text: &str) -> usize {
    text.chars().filter(|c| !c.is_whitespace()).count()
}

fn floor_boundary(text: &str, at: usize) -> usize {
    let mut at = at.min(text.len());
    while at > 0 && !text.is_char_boundary(at) {
        at -= 1;
    }
    at
}

fn ceil_boundary(text: &str, at: usize) -> usize {
    let mut at = at.min(text.len());
    while at < text.len() && !text.is_char_boundary(at) {
        at += 1;
    }
    at
}

fn hold_limit(pending: &str, hold: usize) -> usize {
    let byte_floor = floor_boundary(pending, pending.len().saturating_sub(MAX_HELD_BYTES / 2));
    let mut seen = 0usize;
    for (at, c) in pending.char_indices().rev() {
        if c.is_whitespace() {
            continue;
        }
        seen += 1;
        if seen >= hold {
            return at.max(byte_floor);
        }
    }
    byte_floor
}

fn is_boundary(pending: &str, at: usize) -> bool {
    let Some(next) = pending[at..].chars().next() else {
        return false;
    };
    if next.is_whitespace() {
        return true;
    }
    let previous = pending[..at].chars().next_back();
    !next.is_ascii() && previous.is_some_and(|c| !c.is_ascii())
}

fn last_boundary(pending: &str, limit: usize) -> Option<usize> {
    let limit = floor_boundary(pending, limit);
    (1..=limit)
        .rev()
        .filter(|at| pending.is_char_boundary(*at))
        .find(|at| is_boundary(pending, *at))
}

fn held_spans(text: &str, spans: Vec<ReplySpan>, window_start: usize) -> Vec<Held> {
    let mut items: Vec<Held> = spans
        .into_iter()
        .filter_map(|span| {
            let start = floor_boundary(text, span.start);
            let end = ceil_boundary(text, span.end);
            if end <= start || end <= window_start {
                return None;
            }
            let reaches_back = start < window_start;
            let replacement = match (&span.replacement, reaches_back) {
                (Some(_), true) => Some(String::from(REDACTED_CONTINUATION)),
                (replacement, _) => replacement.clone(),
            };
            Some(Held {
                start: start.max(window_start) - window_start,
                end: end - window_start,
                replacement,
                members: vec![span],
            })
        })
        .collect();
    items.sort_by_key(|held| (held.start, std::cmp::Reverse(held.end)));
    let mut merged: Vec<Held> = Vec::with_capacity(items.len());
    for item in items {
        match merged.last_mut() {
            Some(last) if item.start < last.end => {
                last.end = last.end.max(item.end);
                if last.replacement.is_none() {
                    last.replacement = item.replacement;
                }
                last.members.extend(item.members);
            }
            _ => merged.push(item),
        }
    }
    merged
}

fn render(pending: &str, cut: usize, spans: &[Held]) -> String {
    let mut out = String::with_capacity(cut);
    let mut at = 0usize;
    for held in spans.iter().filter(|held| held.end <= cut) {
        out.push_str(&pending[at..held.start]);
        match &held.replacement {
            Some(replacement) => out.push_str(replacement),
            None => out.push_str(&pending[held.start..held.end]),
        }
        at = held.end;
    }
    out.push_str(&pending[at..cut]);
    out
}

#[cfg(test)]
#[path = "reply_redactor_tests.rs"]
mod tests;
