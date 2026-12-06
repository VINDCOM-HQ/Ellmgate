use std::sync::{Arc, Mutex};

use futures::future::BoxFuture;
use regex::Regex;

use super::{
    REDACTED_CONTINUATION, RedactStep, ReplyDetector, ReplyScan, ReplySpan, StreamRedactor,
};

const SECRET: &str = concat!("AKIA", "7QX2M9PL4RT8WZ3B");

#[derive(Default)]
struct Seen {
    commits: Vec<usize>,
    scanned_bytes: usize,
    scans: usize,
    reported: bool,
}

struct PatternDetector {
    patterns: Vec<Regex>,
    block: bool,
    hold: usize,
    seen: Arc<Mutex<Seen>>,
}

impl PatternDetector {
    fn new(patterns: &[&str]) -> (Self, Arc<Mutex<Seen>>) {
        let seen = Arc::new(Mutex::new(Seen::default()));
        let detector = Self {
            patterns: patterns
                .iter()
                .map(|pattern| Regex::new(pattern).expect("test pattern"))
                .collect(),
            block: false,
            hold: 24,
            seen: Arc::clone(&seen),
        };
        (detector, seen)
    }

    fn secrets() -> (Self, Arc<Mutex<Seen>>) {
        Self::new(&[r"AKIA[0-9A-Z]{16}", r"ghp_[A-Za-z0-9]{36}"])
    }

    fn blocking(mut self) -> Self {
        self.block = true;
        self
    }

    fn holding(mut self, hold: usize) -> Self {
        self.hold = hold;
        self
    }
}

impl ReplyDetector for PatternDetector {
    fn holdback(&self) -> usize {
        self.hold
    }

    fn scan(&mut self, text: &str, _window_start: usize) -> ReplyScan {
        {
            let mut seen = self.seen.lock().expect("seen");
            seen.scans += 1;
            seen.scanned_bytes += text.len();
        }
        let mut origin: Vec<usize> = Vec::with_capacity(text.len() + 1);
        let mut visible = String::with_capacity(text.len());
        for (at, c) in text.char_indices() {
            if c == '\u{200B}' {
                continue;
            }
            visible.push(c);
            origin.extend(std::iter::repeat_n(at, c.len_utf8()));
        }
        origin.push(text.len());
        let spans: Vec<ReplySpan> = self
            .patterns
            .iter()
            .enumerate()
            .flat_map(|(tag, pattern)| {
                pattern
                    .find_iter(&visible)
                    .map(|m| ReplySpan {
                        start: origin[m.start()],
                        end: origin[m.end() - 1] + 1,
                        replacement: Some(String::from("[REDACTED]")),
                        tag,
                    })
                    .collect::<Vec<_>>()
            })
            .collect();
        if self.block && !spans.is_empty() {
            return ReplyScan::Block;
        }
        ReplyScan::Spans(spans)
    }

    fn commit(&mut self, span: &ReplySpan) {
        self.seen.lock().expect("seen").commits.push(span.tag);
    }

    fn report(self: Box<Self>) -> BoxFuture<'static, ()> {
        let seen = Arc::clone(&self.seen);
        Box::pin(async move {
            seen.lock().expect("seen").reported = true;
        })
    }
}

fn expected(detector_patterns: &[&str], text: &str) -> String {
    detector_patterns
        .iter()
        .fold(text.to_string(), |acc, pattern| {
            Regex::new(pattern)
                .expect("test pattern")
                .replace_all(&acc, "[REDACTED]")
                .into_owned()
        })
}

struct Run {
    emitted: Vec<String>,
    tail: String,
    blocked: bool,
}

impl Run {
    fn all(&self) -> String {
        let mut out = self.emitted.concat();
        out.push_str(&self.tail);
        out
    }
}

fn drive(redactor: &mut StreamRedactor, deltas: &[&str]) -> Run {
    let mut emitted = Vec::new();
    let mut blocked = false;
    for delta in deltas {
        match redactor.feed(delta) {
            RedactStep::Emit(text) => emitted.push(text),
            RedactStep::Block => {
                blocked = true;
                break;
            }
        }
    }
    let tail = match redactor.finish() {
        RedactStep::Emit(text) => text,
        RedactStep::Block => {
            blocked = true;
            String::new()
        }
    };
    Run {
        emitted,
        tail,
        blocked,
    }
}

fn chars_of(text: &str) -> Vec<&str> {
    text.char_indices()
        .map(|(at, c)| &text[at..at + c.len_utf8()])
        .collect()
}

fn secret_redactor() -> (StreamRedactor, Arc<Mutex<Seen>>) {
    let (detector, seen) = PatternDetector::secrets();
    (StreamRedactor::new(Box::new(detector)), seen)
}

const SECRET_PATTERNS: [&str; 2] = [r"AKIA[0-9A-Z]{16}", r"ghp_[A-Za-z0-9]{36}"];

fn second_token() -> String {
    format!("ghp_{}Mn5T", "Zq8Rk3Vw".repeat(4))
}

fn assert_no_fragment(emitted: &str, secret: &str) {
    for width in 4..=secret.len() {
        for start in 0..=secret.len() - width {
            let fragment = &secret[start..start + width];
            assert!(
                !emitted.contains(fragment),
                "emitted text carries the secret fragment {fragment:?}: {emitted:?}"
            );
        }
    }
}

#[test]
fn a_secret_streamed_one_character_at_a_time_never_leaves_raw() {
    let text = format!("Here is the key you asked for: {SECRET} and that is all of it.");
    let (mut redactor, _) = secret_redactor();
    let run = drive(&mut redactor, &chars_of(&text));
    assert!(!run.blocked);
    assert_eq!(run.all(), expected(&SECRET_PATTERNS, &text));
    assert_no_fragment(&run.all(), SECRET);
}

#[test]
fn a_secret_split_at_every_offset_is_redacted_exactly_once() {
    let text = format!("Deploy with {SECRET} today, then rotate it.");
    let want = expected(&SECRET_PATTERNS, &text);
    let boundaries: Vec<usize> = text
        .char_indices()
        .map(|(at, _)| at)
        .chain([text.len()])
        .collect();
    for &first in &boundaries {
        for &second in boundaries.iter().filter(|b| **b >= first) {
            let deltas = [&text[..first], &text[first..second], &text[second..]];
            let (mut redactor, seen) = secret_redactor();
            let run = drive(&mut redactor, &deltas);
            assert_eq!(run.all(), want, "split at {first},{second}");
            assert_no_fragment(&run.all(), SECRET);
            assert_eq!(
                seen.lock().expect("seen").commits,
                vec![0],
                "split at {first},{second}"
            );
        }
    }
}

#[test]
fn two_secrets_in_one_reply_are_both_redacted_and_counted_once_each() {
    let other = second_token();
    let text = format!(
        "First {SECRET} and then, a little later in the reply, the second one {other} done."
    );
    let (mut redactor, seen) = secret_redactor();
    let run = drive(&mut redactor, &chars_of(&text));
    assert_eq!(run.all(), expected(&SECRET_PATTERNS, &text));
    assert_no_fragment(&run.all(), SECRET);
    assert_no_fragment(&run.all(), &other);
    assert_eq!(seen.lock().expect("seen").commits, vec![0, 1]);
}

#[test]
fn a_secret_at_the_very_end_is_redacted_by_the_final_flush() {
    let text = format!("The key is {SECRET}");
    let (mut redactor, _) = secret_redactor();
    let run = drive(&mut redactor, &chars_of(&text));
    assert_no_fragment(&run.emitted.concat(), &SECRET[..4]);
    assert!(run.tail.ends_with("[REDACTED]"), "{:?}", run.tail);
    assert_eq!(run.all(), "The key is [REDACTED]");
}

#[test]
fn clean_text_passes_through_unchanged_and_in_order() {
    let text = "The quick brown fox jumps over the lazy dog. ".repeat(40);
    let mut seed: u64 = 0x9e37_79b9_7f4a_7c15;
    let mut deltas: Vec<&str> = Vec::new();
    let mut at = 0usize;
    while at < text.len() {
        seed = seed
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        let step = usize::try_from(seed >> 60).unwrap_or(0) + 1;
        let next = (at + step).min(text.len());
        deltas.push(&text[at..next]);
        at = next;
    }
    let (mut redactor, _) = secret_redactor();
    let run = drive(&mut redactor, &deltas);
    assert_eq!(run.all(), text);
    let streamed: usize = run.emitted.iter().map(String::len).sum();
    assert!(
        streamed > text.len() / 2,
        "a long clean reply must stream before it ends, streamed {streamed} of {}",
        text.len()
    );
}

#[test]
fn a_stream_cancelled_mid_secret_has_emitted_no_part_of_it() {
    let text = format!("Sure, the credential is {SECRET} as requested.");
    let cut = text.find(SECRET).expect("secret") + 9;
    let (mut redactor, _) = secret_redactor();
    let mut emitted = String::new();
    for delta in chars_of(&text[..cut]) {
        match redactor.feed(delta) {
            RedactStep::Emit(chunk) => emitted.push_str(&chunk),
            RedactStep::Block => panic!("redact mode never blocks"),
        }
    }
    assert!(!emitted.contains("AKIA"), "{emitted:?}");
    assert!(text.starts_with(&emitted));
}

#[test]
fn block_mode_stops_the_stream_before_any_fragment_is_emitted() {
    let text = format!("Here you go: {SECRET} and some more words after it.");
    let (detector, seen) = PatternDetector::secrets();
    let mut redactor = StreamRedactor::new(Box::new(detector.blocking()));
    let run = drive(&mut redactor, &chars_of(&text));
    assert!(run.blocked);
    assert!(redactor.is_blocked());
    assert_no_fragment(&run.all(), SECRET);
    assert!(!run.all().contains("AKIA"));
    assert_eq!(redactor.feed("more"), RedactStep::Block);
    assert_eq!(redactor.finish(), RedactStep::Block);
    assert!(seen.lock().expect("seen").commits.is_empty());
}

#[test]
fn block_mode_lets_a_clean_reply_through() {
    let text = "Nothing sensitive here, just a friendly answer.";
    let (detector, _) = PatternDetector::secrets();
    let mut redactor = StreamRedactor::new(Box::new(detector.blocking()));
    let run = drive(&mut redactor, &chars_of(text));
    assert!(!run.blocked);
    assert_eq!(run.all(), text);
}

#[test]
fn whitespace_padding_cannot_push_the_start_of_a_match_out_of_the_holdback() {
    let pattern = r"Bearer\s+[A-Za-z0-9]{20,}";
    let (detector, _) = PatternDetector::new(&[pattern]);
    let mut redactor = StreamRedactor::new(Box::new(detector));
    let text = format!(
        "Authorization: Bearer{}abcdefghij0123456789XYZ is the header.",
        " ".repeat(3000)
    );
    let run = drive(&mut redactor, &chars_of(&text));
    assert_eq!(run.all(), expected(&[pattern], &text));
    assert!(!run.all().contains("abcdefghij"));
}

#[test]
fn a_long_run_without_a_boundary_is_still_scanned_and_released() {
    let (mut redactor, seen) = secret_redactor();
    let blob = "x".repeat(64 * 1024);
    let mut emitted = 0usize;
    for chunk in blob.as_bytes().chunks(97) {
        let chunk = std::str::from_utf8(chunk).expect("ascii");
        if let RedactStep::Emit(text) = redactor.feed(chunk) {
            emitted += text.len();
        }
    }
    assert!(
        emitted > 32 * 1024,
        "a boundary-free run must not stall the stream, emitted {emitted}"
    );
    let tail = match redactor.finish() {
        RedactStep::Emit(text) => text,
        RedactStep::Block => panic!("clean text never blocks"),
    };
    assert_eq!(emitted + tail.len(), blob.len());
    assert!(seen.lock().expect("seen").scans > 0);
}

#[test]
fn a_secret_that_outgrows_the_hard_cap_is_redacted_and_its_rest_suppressed() {
    let (detector, _) = PatternDetector::new(&[r"S{40,}"]);
    let mut redactor = StreamRedactor::new(Box::new(detector));
    let mut emitted = String::new();
    emitted.push_str(&match redactor.feed("token ") {
        RedactStep::Emit(text) => text,
        RedactStep::Block => panic!("redact mode never blocks"),
    });
    for _ in 0..800 {
        if let RedactStep::Emit(text) = redactor.feed(&"S".repeat(50)) {
            emitted.push_str(&text);
        }
    }
    if let RedactStep::Emit(text) = redactor.feed(" after") {
        emitted.push_str(&text);
    }
    if let RedactStep::Emit(text) = redactor.finish() {
        emitted.push_str(&text);
    }
    assert!(
        !emitted.contains("SSSS"),
        "{}",
        &emitted[..emitted.len().min(200)]
    );
    assert!(emitted.starts_with("token [REDACTED]"), "{emitted:?}");
    assert!(emitted.ends_with(" after"), "{emitted:?}");
}

#[test]
fn rescanning_is_linear_in_the_reply_length() {
    let (detector, seen) = PatternDetector::secrets();
    let mut redactor = StreamRedactor::new(Box::new(detector.holding(160)));
    let text = "All quiet on the reply front, nothing to redact here at all. ".repeat(800);
    let run = drive(&mut redactor, &chars_of(&text));
    assert_eq!(run.all(), text);
    let scanned = seen.lock().expect("seen").scanned_bytes;
    assert!(
        scanned <= text.len() * 40,
        "scanned {scanned} bytes for a {} byte reply",
        text.len()
    );
}

#[test]
fn zero_width_padding_inside_a_secret_does_not_hide_it() {
    let padded: String = SECRET.chars().flat_map(|c| [c, '\u{200B}']).collect();
    let text = format!("Key {padded} end of the sentence here.");
    let (mut redactor, _) = secret_redactor();
    let run = drive(&mut redactor, &chars_of(&text));
    assert_eq!(
        run.all(),
        "Key [REDACTED]\u{200B} end of the sentence here.",
        "only the secret is replaced; the text around it is kept as written"
    );
}

#[test]
fn a_span_reaching_back_into_emitted_text_is_masked_from_the_cut_onwards() {
    struct LateDetector {
        calls: usize,
    }
    impl ReplyDetector for LateDetector {
        fn holdback(&self) -> usize {
            4
        }
        fn scan(&mut self, text: &str, window_start: usize) -> ReplyScan {
            self.calls += 1;
            if window_start == 0 {
                return ReplyScan::Spans(Vec::new());
            }
            ReplyScan::Spans(vec![ReplySpan {
                start: window_start - 2,
                end: text.len(),
                replacement: Some(String::from("[R]")),
                tag: 7,
            }])
        }
        fn commit(&mut self, _span: &ReplySpan) {}
        fn report(self: Box<Self>) -> BoxFuture<'static, ()> {
            Box::pin(async {})
        }
    }
    let mut redactor = StreamRedactor::new(Box::new(LateDetector { calls: 0 }));
    let first = redactor.feed(&"word ".repeat(40));
    let RedactStep::Emit(first) = first else {
        panic!("no block");
    };
    assert!(!first.is_empty());
    let RedactStep::Emit(rest) = redactor.finish() else {
        panic!("no block");
    };
    assert_eq!(rest, REDACTED_CONTINUATION);
}

#[test]
fn the_report_is_handed_back_once_the_stream_is_done() {
    let (mut redactor, seen) = secret_redactor();
    let _ = drive(&mut redactor, &[&format!("x {SECRET} y")]);
    let report = redactor.report();
    futures::executor::block_on(report);
    assert!(seen.lock().expect("seen").reported);
}

#[test]
fn multibyte_text_streams_without_splitting_a_character() {
    let text = "日本語のテキストです。秘密はありません。".repeat(30);
    let (mut redactor, _) = secret_redactor();
    let run = drive(&mut redactor, &chars_of(&text));
    assert_eq!(run.all(), text);
    for chunk in &run.emitted {
        assert!(std::str::from_utf8(chunk.as_bytes()).is_ok());
    }
    let streamed: usize = run.emitted.iter().map(String::len).sum();
    assert!(streamed > 0, "text without spaces must still stream");
}
