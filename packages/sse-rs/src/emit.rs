use std::fmt;
use std::sync::atomic::{AtomicU64, Ordering};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EncodeError {
    InvalidField,
}

impl fmt::Display for EncodeError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("an SSE event name or id must be one non-empty line")
    }
}

impl std::error::Error for EncodeError {}

fn is_single_line(value: &str) -> bool {
    !value.is_empty() && !value.contains(['\r', '\n'])
}

fn push_data(frame: &mut String, data: &str) {
    for line in data.split("\r\n").flat_map(|part| part.split(['\r', '\n'])) {
        frame.push_str("data: ");
        frame.push_str(line);
        frame.push('\n');
    }
    frame.push('\n');
}

pub fn encode_event(event: &str, id: &str, data: &str) -> Result<String, EncodeError> {
    if !is_single_line(event) || !is_single_line(id) || id.contains('\0') {
        return Err(EncodeError::InvalidField);
    }
    let mut frame = format!("id: {id}\nevent: {event}\n");
    push_data(&mut frame, data);
    Ok(frame)
}

pub fn encode_named(event: &str, data: &str) -> Result<String, EncodeError> {
    if !is_single_line(event) {
        return Err(EncodeError::InvalidField);
    }
    let mut frame = format!("event: {event}\n");
    push_data(&mut frame, data);
    Ok(frame)
}

#[must_use]
pub fn encode_data(data: &str) -> String {
    let mut frame = String::new();
    push_data(&mut frame, data);
    frame
}

#[must_use]
pub fn encode_retry(retry_ms: u64) -> String {
    format!("retry: {retry_ms}\n\n")
}

pub fn encode_comment(text: &str) -> Result<String, EncodeError> {
    if text.contains(['\r', '\n']) {
        return Err(EncodeError::InvalidField);
    }
    Ok(format!(":{text}\n\n"))
}

#[derive(Debug, Default)]
pub struct EventIds {
    last: AtomicU64,
}

impl EventIds {
    #[must_use]
    pub fn starting_after(last: u64) -> Self {
        Self {
            last: AtomicU64::new(last),
        }
    }

    pub fn next(&self) -> u64 {
        self.last.fetch_add(1, Ordering::SeqCst).saturating_add(1)
    }
}
