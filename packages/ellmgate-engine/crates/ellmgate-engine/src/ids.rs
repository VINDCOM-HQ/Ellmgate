use crate::id_mint::{EidKind, eid_time_ms};
use axum::response::{IntoResponse, Response};
use ellmgate_eid::is_eid;
use serde_json::Value;

#[path = "ids/route_guard.rs"]
pub(crate) mod route_guard;

pub use route_guard::guard;

pub(crate) const INVALID_ID_CODE: &str = "invalid_id";

const CLIENT_ID_SKEW_MS: u64 = 10 * 60 * 1000;
const FACT_ID_PREFIX: &str = "mem_";
const FACT_ID_HEX_CHARS: usize = 16;
const GLOBAL_PROJECT: &str = "global";
const SHA1_HEX_CHARS: usize = 40;
const SHA256_HEX_CHARS: usize = 64;
const MAX_WORKTREE_ID_CHARS: usize = 64;
const WINDOWS_DEVICE_NAMES: [&str; 4] = ["con", "prn", "aux", "nul"];
const WINDOWS_NUMBERED_DEVICES: [&str; 2] = ["com", "lpt"];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum IdKind {
    Session,
    Message,
    Part,
    Checkpoint,
    Pty,
    Project,
    Worktree,
    MemoryFact,
    Approval,
    Question,
}

impl IdKind {
    pub fn accepts(self, value: &str) -> bool {
        match self {
            Self::Session => is_eid(value, EidKind::Session),
            Self::Message => is_eid(value, EidKind::Message),
            Self::Part => is_eid(value, EidKind::Block),
            Self::Checkpoint => is_eid(value, EidKind::Checkpoint),
            Self::Pty => is_eid(value, EidKind::Terminal),
            Self::Project => is_project_id(value),
            Self::Worktree => is_worktree_id(value),
            Self::MemoryFact => is_fact_id(value),
            Self::Approval => is_eid(value, EidKind::Approval),
            Self::Question => is_eid(value, EidKind::Question),
        }
    }

    pub const fn catalog_name(self) -> &'static str {
        match self {
            Self::Session => "session",
            Self::Message => "message",
            Self::Part => "block",
            Self::Checkpoint => "checkpoint",
            Self::Pty => "terminal",
            Self::Project => "workspace",
            Self::Worktree => "worktree",
            Self::MemoryFact => "memory",
            Self::Approval => "approval",
            Self::Question => "question",
        }
    }
}

fn is_lower_hex(value: &str) -> bool {
    value
        .bytes()
        .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn is_project_id(value: &str) -> bool {
    value == GLOBAL_PROJECT
        || (matches!(value.len(), SHA1_HEX_CHARS | SHA256_HEX_CHARS) && is_lower_hex(value))
}

fn is_windows_device_name(value: &str) -> bool {
    WINDOWS_DEVICE_NAMES.contains(&value)
        || WINDOWS_NUMBERED_DEVICES.iter().any(|prefix| {
            value
                .strip_prefix(prefix)
                .is_some_and(|digit| matches!(digit.as_bytes(), [b'1'..=b'9']))
        })
}

fn is_worktree_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= MAX_WORKTREE_ID_CHARS
        && value.split('-').all(|word| {
            !word.is_empty()
                && word
                    .bytes()
                    .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
        })
        && !is_windows_device_name(value)
}

pub(crate) fn is_fact_id(id: &str) -> bool {
    id.strip_prefix(FACT_ID_PREFIX)
        .is_some_and(|hex| hex.len() == FACT_ID_HEX_CHARS && is_lower_hex(hex))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct InvalidId {
    field: &'static str,
}

impl InvalidId {
    pub(crate) fn new(field: &'static str) -> Self {
        Self { field }
    }

    #[cfg(test)]
    pub(crate) fn field(&self) -> &'static str {
        self.field
    }

    pub(crate) fn field_name(&self) -> &'static str {
        self.field
    }
}

impl std::fmt::Display for InvalidId {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{} is not a valid identifier", self.field)
    }
}

impl std::error::Error for InvalidId {}

impl IntoResponse for InvalidId {
    fn into_response(self) -> Response {
        tracing::warn!(
            field = self.field,
            code = INVALID_ID_CODE,
            "request rejected: invalid identifier"
        );
        crate::api_errors::ApiError::from(self).into_response()
    }
}

pub(crate) fn require(value: &str, kind: IdKind, field: &'static str) -> Result<(), InvalidId> {
    if kind.accepts(value) {
        Ok(())
    } else {
        Err(InvalidId::new(field))
    }
}

pub(crate) fn optional_field(
    body: &Value,
    field: &'static str,
    kind: IdKind,
) -> Result<(), InvalidId> {
    match body.get(field) {
        None | Some(Value::Null) => Ok(()),
        Some(Value::String(value)) => require(value, kind, field),
        Some(_) => Err(InvalidId::new(field)),
    }
}

pub(crate) fn within_clock_skew(value: &str, now_ms: u64) -> bool {
    eid_time_ms(value).is_some_and(|minted| minted.abs_diff(now_ms) <= CLIENT_ID_SKEW_MS)
}

fn proposed_field(
    body: &Value,
    field: &'static str,
    kind: IdKind,
    now_ms: u64,
) -> Result<(), InvalidId> {
    optional_field(body, field, kind)?;
    match body.get(field).and_then(Value::as_str) {
        Some(value) if !within_clock_skew(value, now_ms) => Err(InvalidId::new(field)),
        _ => Ok(()),
    }
}

pub(crate) fn message_input(body: &Value) -> Result<(), InvalidId> {
    message_input_at(body, crate::clock::now_ms())
}

pub(crate) fn message_input_at(body: &Value, now_ms: u64) -> Result<(), InvalidId> {
    proposed_field(body, "messageId", IdKind::Message, now_ms)?;
    optional_field(body, "invocationPartID", IdKind::Part)?;
    let parts = body.get("parts").and_then(Value::as_array);
    for part in parts.into_iter().flatten() {
        proposed_field(part, "id", IdKind::Part, now_ms).map_err(|_| InvalidId::new("parts.id"))?;
    }
    Ok(())
}

pub(crate) fn proposed_ids(body: &Value) -> Vec<String> {
    let message = body
        .get("messageId")
        .and_then(Value::as_str)
        .map(str::to_owned);
    let parts = body
        .get("parts")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|part| part.get("id").and_then(Value::as_str))
        .map(str::to_owned);
    message.into_iter().chain(parts).collect()
}

#[cfg(test)]
#[path = "ids/tests.rs"]
mod tests;

#[cfg(test)]
#[path = "ids/route_tests.rs"]
mod route_tests;
