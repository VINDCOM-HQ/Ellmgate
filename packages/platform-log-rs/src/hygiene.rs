use std::sync::OnceLock;

use regex::{Captures, Regex};

use crate::redaction::{Finding, Severity};

mod pii;

pub use pii::{contains_personal_data, personal_data_kinds};

pub const MAX_CHUNK_BYTES: usize = 256 * 1024;
const BOUNDARY_WINDOW_BYTES: usize = 16 * 1024;

const MIN_PASSWORD_CHARS: usize = 3;
const MIN_SECRET_CHARS: usize = 8;
const MIN_PRIVATE_KEY_BODY_CHARS: usize = 16;

#[derive(Clone, Copy)]
enum Check {
    Always,
    Password,
    Secret,
    Userinfo,
    PrivateKey,
    AuthHeader,
    Cookie,
    CliFlag,
    CardNumber,
    CardTrack,
}

struct RuleSpec {
    kind: &'static str,
    label: &'static str,
    severity: Severity,
    pattern: &'static str,
    check: Check,
}

struct Rule {
    spec: &'static RuleSpec,
    regex: Regex,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Span {
    start: usize,
    end: usize,
    rule: usize,
}

const ASSIGNED_VALUE: &str = r#"["']?[ \t]*(?:=>|[:=])[ \t]*(?:"([^"\r\n]{1,512})"|'([^'\r\n]{1,512})'|([^\s"',;&<>()\[\]{}]{1,512}))"#;

const RULE_SPECS: &[RuleSpec] = &[
    RuleSpec {
        kind: "private_key",
        label: "Private Key (PEM)",
        severity: Severity::Critical,
        pattern: r"-----BEGIN[ A-Z]{0,40}PRIVATE KEY-----[\s\S]*?-----END[ A-Z]{0,40}PRIVATE KEY-----",
        check: Check::PrivateKey,
    },
    RuleSpec {
        kind: "private_key",
        label: "Private Key (PEM)",
        severity: Severity::Critical,
        pattern: r"-----BEGIN[ A-Z]{0,40}PRIVATE KEY-----[A-Za-z0-9+/=\r\n]{16,}",
        check: Check::PrivateKey,
    },
    RuleSpec {
        kind: "anthropic_key",
        label: "Anthropic API Key",
        severity: Severity::Critical,
        pattern: r"\bsk-ant-[A-Za-z0-9_-]{20,}",
        check: Check::Always,
    },
    RuleSpec {
        kind: "openai_key",
        label: "OpenAI API Key",
        severity: Severity::Critical,
        pattern: r"\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}",
        check: Check::Always,
    },
    RuleSpec {
        kind: "github_token",
        label: "GitHub Token",
        severity: Severity::Critical,
        pattern: r"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b",
        check: Check::Always,
    },
    RuleSpec {
        kind: "github_pat",
        label: "GitHub Fine-Grained PAT",
        severity: Severity::Critical,
        pattern: r"\bgithub_pat_[A-Za-z0-9_]{40,}\b",
        check: Check::Always,
    },
    RuleSpec {
        kind: "gitlab_pat",
        label: "GitLab Personal Access Token",
        severity: Severity::Critical,
        pattern: r"\bglpat-[A-Za-z0-9_-]{20,}",
        check: Check::Always,
    },
    RuleSpec {
        kind: "slack_token",
        label: "Slack Token",
        severity: Severity::Critical,
        pattern: r"\bxox[abeprs]-[A-Za-z0-9-]{10,}",
        check: Check::Always,
    },
    RuleSpec {
        kind: "aws_access_key",
        label: "AWS Access Key ID",
        severity: Severity::Critical,
        pattern: r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b",
        check: Check::Always,
    },
    RuleSpec {
        kind: "google_api_key",
        label: "Google API Key",
        severity: Severity::High,
        pattern: r"\bAIza[0-9A-Za-z_-]{35}",
        check: Check::Always,
    },
    RuleSpec {
        kind: "stripe_key",
        label: "Stripe API Key",
        severity: Severity::Critical,
        pattern: r"\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b",
        check: Check::Always,
    },
    RuleSpec {
        kind: "enrollment_token",
        label: "Ellmgate Enrollment Token",
        severity: Severity::Critical,
        pattern: r"\begt_[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{16,}",
        check: Check::Always,
    },
    RuleSpec {
        kind: "integration_key",
        label: "Ellmgate Integration Key",
        severity: Severity::Critical,
        pattern: r"\bigk_[0-9a-f]{32,}",
        check: Check::Always,
    },
    RuleSpec {
        kind: "jwt",
        label: "JSON Web Token",
        severity: Severity::High,
        pattern: r"\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}",
        check: Check::Always,
    },
    RuleSpec {
        kind: "bearer_token",
        label: "Bearer Token",
        severity: Severity::High,
        pattern: r"(?i)\bbearer[ \t]+([A-Za-z0-9._~+/-]{20,}=*)",
        check: Check::Secret,
    },
    RuleSpec {
        kind: "connection_string_credentials",
        label: "Database Connection String with Credentials",
        severity: Severity::Critical,
        pattern: r"(?i)\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?|mssql|sqlserver|clickhouse|cockroachdb)://([^\s:/@?#]{0,256}:[^\s@/?#]{1,256})@",
        check: Check::Userinfo,
    },
    RuleSpec {
        kind: "url_credentials",
        label: "URL Credentials",
        severity: Severity::High,
        pattern: r"(?i)\b(?:https?|ftps?|sftp|ssh|git|wss?|smtps?|ldaps?)://([^\s:/@?#]{0,256}:[^\s@/?#]{1,256})@",
        check: Check::Userinfo,
    },
    RuleSpec {
        kind: "auth_header",
        label: "Authorization Header",
        severity: Severity::High,
        pattern: r#"(?i)\b(?:proxy-)?authorization["']?[ \t]*(?:=>|[:=])[ \t]*["'`]?(?:(?:basic|bearer|token|digest|negotiate|apikey|api-key|dpop)[ \t]+)?([^\s"'`,;)]{4,512})"#,
        check: Check::AuthHeader,
    },
    RuleSpec {
        kind: "cookie_header",
        label: "Cookie Header",
        severity: Severity::High,
        pattern: r#"(?i)\b(?:set-)?cookie["']?[ \t]*:[ \t]*["']?([^\r\n"']{3,4096})"#,
        check: Check::Cookie,
    },
    RuleSpec {
        kind: "connection_string_password",
        label: "Connection String Password",
        severity: Severity::Critical,
        pattern: r#"(?im);[ \t]*(?:password|pwd)[ \t]*=([^;\r\n"']{1,256})|(?:^|["'])[ \t]*(?:password|pwd)[ \t]*=([^;\r\n"']{1,256});"#,
        check: Check::Password,
    },
    RuleSpec {
        kind: "cli_secret_flag",
        label: "Secret Command-Line Flag",
        severity: Severity::High,
        pattern: r#"(?i)(?:^|\s)--(?:password|passwd|token|secret|api-key|client-secret)(?:=|[ \t]+)(?:"([^"\r\n]{1,512})"|'([^'\r\n]{1,512})'|([^\s"']{1,512}))"#,
        check: Check::CliFlag,
    },
    RuleSpec {
        kind: "card_track1",
        label: "Payment Card Track 1 Data",
        severity: Severity::Critical,
        pattern: r"%?B\d{13,19}\^[^^\r\n]{2,26}\^\d{7}[^?\s]{0,79}\??",
        check: Check::CardTrack,
    },
    RuleSpec {
        kind: "card_track2",
        label: "Payment Card Track 2 Data",
        severity: Severity::Critical,
        pattern: r";?\b\d{13,19}=\d{7}\d{0,30}\??",
        check: Check::CardTrack,
    },
    RuleSpec {
        kind: "payment_card_number",
        label: "Payment Card Number",
        severity: Severity::Critical,
        pattern: r"\b\d(?:[ -]?\d){12,18}\b",
        check: Check::CardNumber,
    },
    RuleSpec {
        kind: "assigned_password",
        label: "Password Assignment",
        severity: Severity::Medium,
        pattern: "",
        check: Check::Password,
    },
    RuleSpec {
        kind: "assigned_secret",
        label: "Secret Assignment",
        severity: Severity::Medium,
        pattern: "",
        check: Check::Secret,
    },
];

const PASSWORD_KEY: &str = r"(?i)\b(?:[a-z0-9_.-]{0,40}?(?:password|passwd|passphrase|pwd)|(?:[a-z0-9_.-]{0,40}?[_.-])?pass)";
const SECRET_KEY: &str =
    r"(?i)\b[a-z0-9_.-]{0,40}?(?:secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key)";

const AUTH_SCHEMES: &[&str] = &[
    "basic",
    "bearer",
    "token",
    "digest",
    "negotiate",
    "apikey",
    "api-key",
    "dpop",
];

const DOCUMENTED_EXAMPLE_KEYS: &[&str] = &["AKIAIOSFODNN7EXAMPLE"];

const PLACEHOLDER_WORDS: &[&str] = &[
    "redacted",
    "changeme",
    "change_me",
    "change-me",
    "replaceme",
    "replace_me",
    "replace-me",
    "placeholder",
    "your_key",
    "your_token",
    "your_secret",
    "your_password",
    "your-api-key",
    "your_api_key",
    "insert_here",
];

const CODE_WORDS: &[&str] = &[
    "null",
    "nil",
    "none",
    "undefined",
    "true",
    "false",
    "string",
    "str",
    "bool",
    "required",
    "optional",
    "empty",
    "hidden",
    "masked",
    "secret",
    "password",
    "token",
];

fn pattern_for(spec: &RuleSpec) -> String {
    match spec.kind {
        "assigned_password" => format!("{PASSWORD_KEY}{ASSIGNED_VALUE}"),
        "assigned_secret" => format!("{SECRET_KEY}{ASSIGNED_VALUE}"),
        _ => spec.pattern.to_string(),
    }
}

fn rules() -> &'static [Rule] {
    static RULES: OnceLock<Vec<Rule>> = OnceLock::new();
    RULES.get_or_init(|| {
        RULE_SPECS
            .iter()
            .filter_map(|spec| {
                Regex::new(&pattern_for(spec))
                    .ok()
                    .map(|regex| Rule { spec, regex })
            })
            .collect()
    })
}

fn is_filler(value: &str) -> bool {
    let mut characters = value.chars();
    let Some(first) = characters.next() else {
        return true;
    };
    value.chars().count() >= 4 && characters.all(|character| character == first)
}

fn is_placeholder(value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    is_filler(value)
        || PLACEHOLDER_WORDS.iter().any(|word| lower.contains(word))
        || lower.contains("xxxxxx")
        || lower.contains("${")
        || lower.contains("{{")
        || lower.contains("%s")
}

fn looks_like_code(value: &str) -> bool {
    let lower = value.to_ascii_lowercase();
    CODE_WORDS.contains(&lower.as_str())
        || value.starts_with(['$', '%', ':', '=', '*', '.'])
        || lower.starts_with("process.env")
        || lower.starts_with("env.")
        || lower.starts_with("os.environ")
}

fn accepts_password(value: &str) -> bool {
    value.chars().count() >= MIN_PASSWORD_CHARS && !is_placeholder(value) && !looks_like_code(value)
}

fn accepts_secret(value: &str) -> bool {
    value.chars().count() >= MIN_SECRET_CHARS
        && !value.chars().all(|character| character.is_ascii_digit())
        && !is_placeholder(value)
        && !looks_like_code(value)
}

fn accepts_auth_header(value: &str) -> bool {
    !AUTH_SCHEMES.contains(&value.to_ascii_lowercase().as_str()) && accepts_password(value)
}

fn accepts_cookie(value: &str) -> bool {
    accepts_password(value.trim())
}

fn accepts_cli_flag(value: &str) -> bool {
    !value.starts_with('-') && accepts_password(value)
}

fn accepts_userinfo(userinfo: &str) -> bool {
    userinfo
        .split_once(':')
        .is_some_and(|(_, password)| !password.is_empty() && !is_placeholder(password))
}

fn accepts_private_key(block: &str) -> bool {
    let body_start = block.find("KEY-----").map_or(0, |index| index + 8);
    let body_end = block
        .rfind("-----END")
        .unwrap_or(block.len())
        .max(body_start);
    let body = &block[body_start..body_end];
    let base64_chars = body
        .chars()
        .filter(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '+' | '/' | '=')
        })
        .count();
    base64_chars >= MIN_PRIVATE_KEY_BODY_CHARS && !is_placeholder(body.trim())
}

const CARD_DIGITS_MIN: usize = 13;
const CARD_DIGITS_MAX: usize = 19;

const ISSUER_RANGES: &[(usize, u32, u32)] = &[
    (1, 4, 4),
    (2, 51, 55),
    (4, 2221, 2720),
    (2, 34, 34),
    (2, 37, 37),
    (3, 300, 305),
    (2, 36, 36),
    (2, 38, 39),
    (4, 3528, 3589),
    (2, 50, 50),
    (2, 56, 69),
];

fn card_length(digits: &str) -> bool {
    (CARD_DIGITS_MIN..=CARD_DIGITS_MAX).contains(&digits.len())
}

fn has_issuer_prefix(digits: &str) -> bool {
    ISSUER_RANGES.iter().any(|(length, low, high)| {
        digits
            .get(..*length)
            .and_then(|prefix| prefix.parse::<u32>().ok())
            .is_some_and(|prefix| prefix >= *low && prefix <= *high)
    })
}

fn passes_luhn(digits: &str) -> bool {
    let sum: u32 = digits
        .bytes()
        .rev()
        .enumerate()
        .map(|(index, byte)| {
            let digit = u32::from(byte.saturating_sub(b'0'));
            let value = if index % 2 == 1 { digit * 2 } else { digit };
            if value > 9 {
                value - 9
            } else {
                value
            }
        })
        .sum();
    sum.is_multiple_of(10)
}

fn is_card_number(digits: &str) -> bool {
    card_length(digits)
        && digits.bytes().all(|byte| byte.is_ascii_digit())
        && has_issuer_prefix(digits)
        && passes_luhn(digits)
}

fn accepts_card_number(value: &str) -> bool {
    if value.contains(' ') && value.contains('-') {
        return false;
    }
    let digits: String = value.chars().filter(char::is_ascii_digit).collect();
    is_card_number(&digits)
}

fn accepts_card_track(value: &str) -> bool {
    value
        .split(|character: char| !character.is_ascii_digit())
        .find(|run| card_length(run))
        .is_some_and(is_card_number)
}

fn value_match<'h>(captures: &Captures<'h>) -> Option<regex::Match<'h>> {
    (1..captures.len())
        .rev()
        .find_map(|index| captures.get(index))
        .or_else(|| captures.get(0))
}

fn accepts(check: Check, value: &str) -> bool {
    match check {
        Check::Always => !is_placeholder(value) && !DOCUMENTED_EXAMPLE_KEYS.contains(&value),
        Check::Password => accepts_password(value),
        Check::Secret => accepts_secret(value),
        Check::Userinfo => accepts_userinfo(value),
        Check::PrivateKey => accepts_private_key(value),
        Check::AuthHeader => accepts_auth_header(value),
        Check::Cookie => accepts_cookie(value),
        Check::CliFlag => accepts_cli_flag(value),
        Check::CardNumber => accepts_card_number(value),
        Check::CardTrack => accepts_card_track(value),
    }
}

fn rule_spans(index: usize, rule: &Rule, text: &str) -> Vec<Span> {
    rule.regex
        .captures_iter(text)
        .filter_map(|captures| value_match(&captures))
        .filter(|found| accepts(rule.spec.check, found.as_str()))
        .map(|found| Span {
            start: found.start(),
            end: found.end(),
            rule: index,
        })
        .collect()
}

fn merge(spans: Vec<Span>) -> Vec<Span> {
    let mut sorted = spans;
    sorted.sort_by(|left, right| left.start.cmp(&right.start).then(right.end.cmp(&left.end)));
    let mut kept: Vec<Span> = Vec::with_capacity(sorted.len());
    let mut end = 0usize;
    for span in sorted {
        if kept.is_empty() || span.start >= end {
            end = span.end;
            kept.push(span);
        }
    }
    kept
}

fn spans(text: &str) -> Vec<Span> {
    if text.is_empty() {
        return Vec::new();
    }
    merge(
        rules()
            .iter()
            .enumerate()
            .flat_map(|(index, rule)| rule_spans(index, rule, text))
            .collect(),
    )
}

fn floor_boundary(text: &str, index: usize) -> usize {
    let mut at = index.min(text.len());
    while !text.is_char_boundary(at) {
        at -= 1;
    }
    at
}

fn ceil_boundary(text: &str, index: usize) -> usize {
    let mut at = index.min(text.len());
    while !text.is_char_boundary(at) {
        at += 1;
    }
    at
}

fn past_crossing_span(text: &str, cut: usize) -> usize {
    let start = floor_boundary(text, cut.saturating_sub(BOUNDARY_WINDOW_BYTES));
    let end = ceil_boundary(text, cut.saturating_add(BOUNDARY_WINDOW_BYTES));
    spans(&text[start..end])
        .into_iter()
        .map(|span| (start + span.start, start + span.end))
        .filter(|(span_start, span_end)| *span_start < cut && *span_end > cut)
        .map(|(_, span_end)| span_end)
        .max()
        .unwrap_or(cut)
}

fn split_point(text: &str) -> usize {
    if text.len() <= MAX_CHUNK_BYTES {
        return text.len();
    }
    let limit = floor_boundary(text, MAX_CHUNK_BYTES);
    let half = floor_boundary(text, limit / 2);
    let cut = text[half..limit]
        .rfind('\n')
        .map_or(limit, |offset| half + offset + 1);
    past_crossing_span(text, cut)
}

fn chunks(text: &str) -> Vec<&str> {
    let mut pieces = Vec::new();
    let mut rest = text;
    while !rest.is_empty() {
        let (head, tail) = rest.split_at(split_point(rest));
        pieces.push(head);
        rest = tail;
    }
    pieces
}

fn placeholder(kind: &str) -> String {
    format!("[REDACTED:{kind}]")
}

fn kind_of(span: &Span) -> &'static str {
    rules()[span.rule].spec.kind
}

fn redact_chunk(chunk: &str) -> String {
    let found = spans(chunk);
    if found.is_empty() {
        return chunk.to_string();
    }
    let (pieces, cursor) = found.iter().fold(
        (String::with_capacity(chunk.len()), 0),
        |(out, cursor), span| {
            (
                out + &chunk[cursor..span.start] + &placeholder(kind_of(span)),
                span.end,
            )
        },
    );
    pieces + &chunk[cursor..]
}

pub fn redact(text: &str) -> String {
    chunks(text).into_iter().map(redact_chunk).collect()
}

pub fn contains_credential(text: &str) -> bool {
    chunks(text)
        .into_iter()
        .any(|chunk| !spans(chunk).is_empty())
}

fn newline_offsets(chunk: &str) -> Vec<usize> {
    chunk
        .bytes()
        .enumerate()
        .filter(|(_, byte)| *byte == b'\n')
        .map(|(index, _)| index)
        .collect()
}

fn chunk_findings(chunk: &str, line_base: usize) -> Vec<Finding> {
    let newlines = newline_offsets(chunk);
    spans(chunk)
        .into_iter()
        .map(|span| {
            let spec = rules()[span.rule].spec;
            Finding {
                kind: spec.kind.to_string(),
                pattern: spec.label.to_string(),
                severity: spec.severity,
                line: line_base + newlines.partition_point(|offset| *offset < span.start),
                redacted: placeholder(spec.kind),
            }
        })
        .collect()
}

pub fn detect(text: &str) -> Vec<Finding> {
    chunks(text)
        .into_iter()
        .scan(1usize, |line_base, chunk| {
            let findings = chunk_findings(chunk, *line_base);
            *line_base += chunk.bytes().filter(|byte| *byte == b'\n').count();
            Some(findings)
        })
        .flatten()
        .collect()
}

#[cfg(test)]
#[path = "hygiene_tests.rs"]
mod tests;
