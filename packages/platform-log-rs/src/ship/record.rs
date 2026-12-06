use std::collections::BTreeMap;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::Value;
use tracing::Level;

pub const MAX_ENTRIES: usize = 100;
pub const MAX_BATCH_BYTES: usize = 524_288;
pub const MAX_TIMESTAMP_BYTES: usize = 64;
pub const MAX_MESSAGE_BYTES: usize = 8192;
pub const MAX_SERVICE_BYTES: usize = 128;
pub const MAX_REQUEST_ID_BYTES: usize = 128;
pub const MAX_TRACE_ID_BYTES: usize = 64;
pub const MAX_SESSION_ID_BYTES: usize = 255;
pub const MAX_ATTRIBUTES: usize = 32;
pub const MAX_ATTRIBUTE_KEY_BYTES: usize = 128;
pub const MAX_ATTRIBUTE_STRING_BYTES: usize = 2048;
pub const MAX_ATTRIBUTE_BYTES: usize = 16_384;

const DENIED_KEY_FRAGMENTS: [&str; 15] = [
    "authorization",
    "token",
    "bearer",
    "password",
    "secret",
    "cookie",
    "api_key",
    "apikey",
    "credential",
    "dpop",
    "prompt",
    "content",
    "messages",
    "body",
    "completion",
];

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShippedLog {
    pub occurred_at: String,
    pub level: &'static str,
    pub message: String,
    pub service: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trace_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub attributes: BTreeMap<String, Value>,
}

#[derive(Debug, Default, Clone)]
pub struct RawEvent {
    pub message: Option<String>,
    pub fields: Vec<(String, Value)>,
}

pub fn level_name(level: &Level) -> &'static str {
    match *level {
        Level::ERROR => "error",
        Level::WARN => "warn",
        Level::INFO => "info",
        Level::DEBUG | Level::TRACE => "debug",
    }
}

pub fn is_denied_key(key: &str) -> bool {
    let lower = key.to_ascii_lowercase();
    DENIED_KEY_FRAGMENTS
        .iter()
        .any(|fragment| lower.contains(fragment))
}

pub fn truncate_bytes(text: &str, max: usize) -> String {
    if text.len() <= max {
        return text.to_string();
    }
    let end = (0..=max)
        .rev()
        .find(|index| text.is_char_boundary(*index))
        .unwrap_or(0);
    text[..end].to_string()
}

fn json_len<T: Serialize + ?Sized>(value: &T) -> usize {
    serde_json::to_vec(value).map_or(usize::MAX, |bytes| bytes.len())
}

pub fn attribute_bytes(attributes: &BTreeMap<String, Value>) -> usize {
    json_len(attributes)
}

pub fn record_bytes(record: &ShippedLog) -> usize {
    json_len(record)
}

fn within(value: Option<&str>, max: usize) -> bool {
    value.is_none_or(|text| text.len() <= max)
}

pub fn is_attribute_key(key: &str) -> bool {
    let mut characters = key.chars();
    characters
        .next()
        .is_some_and(|first| first.is_ascii_lowercase())
        && characters.all(|character| character.is_ascii_alphanumeric())
        && key.len() <= MAX_ATTRIBUTE_KEY_BYTES
}

pub fn attribute_key(field: &str) -> Option<String> {
    let mut key = String::with_capacity(field.len());
    let mut upper_next = false;
    for character in field.chars() {
        if character == '_' || character == '.' || character == '-' {
            upper_next = !key.is_empty();
            continue;
        }
        if !character.is_ascii_alphanumeric() {
            return None;
        }
        if upper_next {
            key.push(character.to_ascii_uppercase());
            upper_next = false;
        } else if key.is_empty() {
            key.push(character.to_ascii_lowercase());
        } else {
            key.push(character);
        }
    }
    is_attribute_key(&key).then_some(key)
}

fn valid_attribute(key: &str, value: &Value) -> bool {
    let value_fits = match value {
        Value::String(text) => text.len() <= MAX_ATTRIBUTE_STRING_BYTES,
        Value::Bool(_) | Value::Number(_) => true,
        _ => false,
    };
    is_attribute_key(key) && value_fits
}

pub fn fits_limits(record: &ShippedLog) -> bool {
    !record.message.is_empty()
        && record.message.len() <= MAX_MESSAGE_BYTES
        && !record.occurred_at.is_empty()
        && record.occurred_at.len() <= MAX_TIMESTAMP_BYTES
        && !record.service.is_empty()
        && record.service.len() <= MAX_SERVICE_BYTES
        && within(record.request_id.as_deref(), MAX_REQUEST_ID_BYTES)
        && within(record.trace_id.as_deref(), MAX_TRACE_ID_BYTES)
        && within(record.session_id.as_deref(), MAX_SESSION_ID_BYTES)
        && record.attributes.len() <= MAX_ATTRIBUTES
        && record
            .attributes
            .iter()
            .all(|(key, value)| valid_attribute(key, value))
        && attribute_bytes(&record.attributes) <= MAX_ATTRIBUTE_BYTES
}

fn redact_text(text: &str, max: usize) -> String {
    truncate_bytes(&crate::redaction::redact_text(text), max)
}

fn redact_value(value: Value) -> Option<Value> {
    match value {
        Value::String(text) => Some(Value::String(redact_text(
            &text,
            MAX_ATTRIBUTE_STRING_BYTES,
        ))),
        Value::Bool(_) | Value::Number(_) => Some(value),
        _ => None,
    }
}

fn bounded_id(value: &Value, max: usize) -> Option<String> {
    let text = match value {
        Value::String(text) => text.clone(),
        Value::Number(number) => number.to_string(),
        _ => return None,
    };
    let redacted = redact_text(text.trim(), max);
    (!redacted.is_empty()).then_some(redacted)
}

struct AttributeBudget {
    attributes: BTreeMap<String, Value>,
    bytes: usize,
}

impl AttributeBudget {
    fn new() -> Self {
        Self {
            attributes: BTreeMap::new(),
            bytes: 2,
        }
    }

    fn offer(&mut self, key: String, value: Value) {
        if key.is_empty()
            || self.attributes.len() >= MAX_ATTRIBUTES
            || self.attributes.contains_key(&key)
        {
            return;
        }
        let separator = usize::from(!self.attributes.is_empty());
        let added = json_len(key.as_str())
            .saturating_add(1)
            .saturating_add(json_len(&value))
            .saturating_add(separator);
        let next = self.bytes.saturating_add(added);
        if next > MAX_ATTRIBUTE_BYTES {
            return;
        }
        self.bytes = next;
        self.attributes.insert(key, value);
    }
}

pub fn build_record(
    service: &str,
    level: &Level,
    target: &str,
    event: RawEvent,
    occurred_at: String,
) -> ShippedLog {
    let message_source = event
        .message
        .filter(|message| !message.trim().is_empty())
        .unwrap_or_else(|| target.to_string());
    let message = {
        let redacted = redact_text(&message_source, MAX_MESSAGE_BYTES);
        if redacted.is_empty() {
            String::from("event")
        } else {
            redacted
        }
    };

    let mut request_id = None;
    let mut trace_id = None;
    let mut session_id = None;
    let mut budget = AttributeBudget::new();
    budget.offer(
        String::from("target"),
        Value::String(truncate_bytes(target, MAX_ATTRIBUTE_STRING_BYTES)),
    );

    for (key, value) in event.fields {
        match key.as_str() {
            "request_id" => request_id = bounded_id(&value, MAX_REQUEST_ID_BYTES),
            "trace_id" => trace_id = bounded_id(&value, MAX_TRACE_ID_BYTES),
            "session_id" => session_id = bounded_id(&value, MAX_SESSION_ID_BYTES),
            _ if is_denied_key(&key) => {}
            _ => {
                if let (Some(name), Some(redacted)) = (attribute_key(&key), redact_value(value)) {
                    budget.offer(name, redacted);
                }
            }
        }
    }

    ShippedLog {
        occurred_at: truncate_bytes(&occurred_at, MAX_TIMESTAMP_BYTES),
        level: level_name(level),
        message,
        service: truncate_bytes(service, MAX_SERVICE_BYTES),
        request_id,
        trace_id,
        session_id,
        attributes: budget.attributes,
    }
}

pub fn now_rfc3339() -> String {
    let elapsed = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    format_rfc3339(elapsed.as_secs(), elapsed.subsec_millis())
}

pub fn format_rfc3339(epoch_secs: u64, millis: u32) -> String {
    let days = (epoch_secs / 86_400) as i64;
    let seconds_of_day = epoch_secs % 86_400;
    let (year, month, day) = civil_from_days(days);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{millis:03}Z",
        seconds_of_day / 3600,
        (seconds_of_day % 3600) / 60,
        seconds_of_day % 60
    )
}

fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let shifted = days + 719_468;
    let era = shifted.div_euclid(146_097);
    let day_of_era = shifted.rem_euclid(146_097);
    let year_of_era =
        (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_index = (5 * day_of_year + 2) / 153;
    let day = (day_of_year - (153 * month_index + 2) / 5 + 1) as u32;
    let month = if month_index < 10 {
        month_index + 3
    } else {
        month_index - 9
    } as u32;
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    (year, month, day)
}

#[cfg(test)]
#[path = "record_tests.rs"]
mod tests;
