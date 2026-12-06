use ellmgate_engine_api::Timestamp;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

use super::jcs;

pub(crate) const FORMAT: &str = "ellmgate.session-export";
pub(crate) const VERSION: u32 = 2;
pub(crate) const MEDIA_TYPE: &str = "application/vnd.ellmgate.session-export.v2+json";
pub(crate) const PRODUCER_KIND: &str = "engine";

const KIB: usize = 1024;
const MIB: usize = 1024 * KIB;

pub(crate) const MAX_MESSAGES: usize = 5000;
pub(crate) const MAX_PARTS: usize = 50_000;
pub(crate) const MAX_TITLE_UNITS: usize = 200;
pub(crate) const MAX_TEXT_BYTES: usize = MIB;
pub(crate) const MAX_TOOL_INPUT_BYTES: usize = 16 * KIB;
pub(crate) const MAX_TOOL_OUTPUT_BYTES: usize = 64 * KIB;
pub(crate) const MAX_DIFF_PATH_UNITS: usize = 4096;
pub(crate) const MAX_DIFF_PATCH_BYTES: usize = 256 * KIB;
pub(crate) const MAX_MODELS: usize = 32;
pub(crate) const MAX_ID_UNITS: usize = 128;
pub(crate) const MAX_MODEL_UNITS: usize = 256;
pub(crate) const MAX_MIME_UNITS: usize = 255;
pub(crate) const MAX_COUNTERS: usize = 64;
pub(crate) const MAX_SCANNER_UNITS: usize = 64;
pub(crate) const CEILING_BUNDLE_BYTES: usize = 25 * MIB;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Bundle {
    pub format: String,
    pub version: u32,
    pub producer: Producer,
    #[serde(rename = "exportedAt")]
    pub exported_at: Timestamp,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tag: Option<String>,
    pub session: Session,
    pub messages: Vec<Message>,
    pub stats: Stats,
    pub redaction: Redaction,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Producer {
    pub kind: String,
    pub surface: Surface,
    #[serde(rename = "engineVersion")]
    pub engine_version: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Surface {
    Tui,
    Desktop,
    Vscode,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Session {
    pub title: String,
    #[serde(rename = "createdAt")]
    pub created_at: Timestamp,
    #[serde(rename = "updatedAt")]
    pub updated_at: Timestamp,
    pub models: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Role {
    User,
    Assistant,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Message {
    pub id: String,
    pub role: Role,
    #[serde(rename = "createdAt")]
    pub created_at: Timestamp,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    pub parts: Vec<Part>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum ToolStatus {
    Pending,
    Running,
    Completed,
    Error,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Part {
    Text {
        text: String,
    },
    Reasoning {
        text: String,
    },
    Tool {
        #[serde(rename = "callId")]
        call_id: String,
        name: String,
        status: ToolStatus,
        input: String,
        output: String,
        #[serde(rename = "outputTruncated")]
        output_truncated: bool,
    },
    Diff {
        path: String,
        patch: String,
    },
    AttachmentOmitted {
        mime: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        filename: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        bytes: Option<u64>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Stats {
    pub messages: u64,
    pub parts: u64,
    #[serde(rename = "toolCalls")]
    pub tool_calls: u64,
    pub diffs: u64,
    #[serde(rename = "durationMs")]
    pub duration_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Redaction {
    pub scanner: String,
    pub version: String,
    pub counts: BTreeMap<String, u64>,
}

fn charset_match(value: &str, max: usize, allowed: impl Fn(char) -> bool) -> bool {
    let count = value.chars().count();
    (1..=max).contains(&count) && value.chars().all(allowed)
}

fn is_lower_alnum(c: char) -> bool {
    c.is_ascii_lowercase() || c.is_ascii_digit()
}

fn is_valid_version(value: &str) -> bool {
    charset_match(value, 64, |c| {
        c.is_ascii_alphanumeric() || matches!(c, '.' | '+' | '-')
    })
}

fn starts_with_drive(path: &str) -> bool {
    let mut chars = path.chars();
    matches!(
        (chars.next(), chars.next()),
        (Some(letter), Some(':')) if letter.is_ascii_alphabetic()
    )
}

pub(crate) fn utf16_len(value: &str) -> usize {
    value.encode_utf16().count()
}

pub(crate) fn has_control_characters(value: &str) -> bool {
    value
        .chars()
        .any(|c| (c as u32) <= 0x1f || c as u32 == 0x7f)
}

pub(crate) fn is_valid_tag(tag: &str) -> bool {
    tag.chars().next().is_some_and(is_lower_alnum)
        && charset_match(tag, 64, |c| is_lower_alnum(c) || c == '-')
}

pub(crate) fn is_tool_name_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | ':' | '-')
}

pub(crate) fn is_valid_tool_name(name: &str) -> bool {
    charset_match(name, 128, is_tool_name_char)
}

pub(crate) fn is_valid_count_key(key: &str) -> bool {
    charset_match(key, 64, |c| is_lower_alnum(c) || c == '_')
}

pub(crate) fn is_valid_title(title: &str) -> bool {
    let units = utf16_len(title);
    (1..=MAX_TITLE_UNITS).contains(&units) && !has_control_characters(title)
}

pub(crate) fn is_relative_safe_path(path: &str) -> bool {
    let units = utf16_len(path);
    if units == 0 || units > MAX_DIFF_PATH_UNITS || has_control_characters(path) {
        return false;
    }
    if path.starts_with('/') || path.starts_with('\\') || starts_with_drive(path) {
        return false;
    }
    path.split(['/', '\\']).all(|segment| segment != "..")
}

fn bounded_units(value: &str, max: usize) -> bool {
    (1..=max).contains(&utf16_len(value))
}

impl Part {
    pub(crate) fn is_tool(&self) -> bool {
        matches!(self, Part::Tool { .. })
    }

    pub(crate) fn is_diff(&self) -> bool {
        matches!(self, Part::Diff { .. })
    }

    fn check(&self) -> Result<(), String> {
        match self {
            Part::Text { text } | Part::Reasoning { text } => {
                ensure(text.len() <= MAX_TEXT_BYTES, "text part is too large")
            }
            Part::Tool {
                call_id,
                name,
                input,
                output,
                ..
            } => {
                ensure(
                    bounded_units(call_id, MAX_ID_UNITS),
                    "tool callId is invalid",
                )?;
                ensure(is_valid_tool_name(name), "tool name is invalid")?;
                ensure(
                    input.len() <= MAX_TOOL_INPUT_BYTES,
                    "tool input is too large",
                )?;
                ensure(
                    output.len() <= MAX_TOOL_OUTPUT_BYTES,
                    "tool output is too large",
                )
            }
            Part::Diff { path, patch } => {
                ensure(is_relative_safe_path(path), "diff path must be relative")?;
                ensure(
                    patch.len() <= MAX_DIFF_PATCH_BYTES,
                    "diff patch is too large",
                )
            }
            Part::AttachmentOmitted { mime, filename, .. } => {
                ensure(
                    bounded_units(mime, MAX_MIME_UNITS),
                    "attachment mime is invalid",
                )?;
                match filename {
                    Some(name) => ensure(
                        bounded_units(name, MAX_MIME_UNITS),
                        "attachment filename is invalid",
                    ),
                    None => Ok(()),
                }
            }
        }
    }
}

fn ensure(condition: bool, message: &str) -> Result<(), String> {
    if condition {
        Ok(())
    } else {
        Err(message.to_string())
    }
}

pub(crate) fn compute_stats(messages: &[Message], duration_ms: u64) -> Stats {
    let parts = messages.iter().flat_map(|message| message.parts.iter());
    let (mut total, mut tools, mut diffs) = (0u64, 0u64, 0u64);
    for part in parts {
        total += 1;
        tools += u64::from(part.is_tool());
        diffs += u64::from(part.is_diff());
    }
    Stats {
        messages: messages.len() as u64,
        parts: total,
        tool_calls: tools,
        diffs,
        duration_ms,
    }
}

fn check_message(message: &Message) -> Result<(), String> {
    ensure(
        bounded_units(&message.id, MAX_ID_UNITS),
        "message id is invalid",
    )?;
    if let Some(model) = &message.model {
        ensure(
            bounded_units(model, MAX_MODEL_UNITS),
            "message model is invalid",
        )?;
    }
    ensure(
        message.parts.len() <= MAX_PARTS,
        "too many parts in a message",
    )?;
    message.parts.iter().try_for_each(Part::check)
}

fn check_header(bundle: &Bundle) -> Result<(), String> {
    ensure(bundle.format == FORMAT, "format is not a session export")?;
    ensure(
        bundle.version == VERSION,
        "only version 2 bundles are supported",
    )?;
    ensure(
        bundle.producer.kind == PRODUCER_KIND,
        "producer kind must be engine",
    )?;
    ensure(
        is_valid_version(&bundle.producer.engine_version),
        "engine version is invalid",
    )?;
    if let Some(tag) = &bundle.tag {
        ensure(is_valid_tag(tag), "tag is invalid")?;
    }
    Ok(())
}

fn check_session(session: &Session) -> Result<(), String> {
    ensure(is_valid_title(&session.title), "title is invalid")?;
    ensure(
        session.updated_at >= session.created_at,
        "updatedAt precedes createdAt",
    )?;
    ensure(session.models.len() <= MAX_MODELS, "too many models")?;
    ensure(
        session
            .models
            .iter()
            .all(|model| bounded_units(model, MAX_MODEL_UNITS)),
        "model name is invalid",
    )
}

fn check_redaction(redaction: &Redaction) -> Result<(), String> {
    ensure(
        bounded_units(&redaction.scanner, MAX_SCANNER_UNITS),
        "scanner is invalid",
    )?;
    ensure(
        is_valid_version(&redaction.version),
        "scanner version is invalid",
    )?;
    ensure(
        redaction.counts.len() <= MAX_COUNTERS,
        "too many redaction counters",
    )?;
    ensure(
        redaction.counts.keys().all(|key| is_valid_count_key(key)),
        "redaction counter name is invalid",
    )
}

pub(crate) fn validate(bundle: &Bundle) -> Result<(), String> {
    check_header(bundle)?;
    check_session(&bundle.session)?;
    ensure(bundle.messages.len() <= MAX_MESSAGES, "too many messages")?;
    bundle.messages.iter().try_for_each(check_message)?;
    let expected = compute_stats(&bundle.messages, bundle.stats.duration_ms);
    ensure(
        expected.parts <= MAX_PARTS as u64,
        "too many parts in total",
    )?;
    ensure(expected == bundle.stats, "stats do not match the contents")?;
    check_redaction(&bundle.redaction)
}

#[cfg(test)]
pub(crate) fn parse(raw: &[u8]) -> Result<Bundle, String> {
    let bundle: Bundle =
        serde_json::from_slice(raw).map_err(|_| String::from("bundle is not valid JSON"))?;
    validate(&bundle)?;
    Ok(bundle)
}

#[derive(Debug, Clone)]
pub(crate) struct Canonical {
    pub text: String,
}

pub(crate) fn canonical(bundle: &Bundle) -> Result<Canonical, String> {
    let value = serde_json::to_value(bundle).map_err(|error| error.to_string())?;
    let text = jcs::canonicalize(&value)?;
    Ok(Canonical { text })
}
