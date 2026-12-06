use std::fmt;

use crate::DEFAULT_EVENT;

const BOM: &[u8] = b"\xEF\xBB\xBF";
const CR: u8 = 0x0D;
const LF: u8 = 0x0A;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Event {
    pub event: String,
    pub data: String,
    pub id: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limits {
    pub max_line_bytes: usize,
    pub max_event_bytes: usize,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            max_line_bytes: 1024 * 1024,
            max_event_bytes: 1024 * 1024,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ParseError {
    LineTooLong,
    EventTooLarge,
    Failed,
}

impl fmt::Display for ParseError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::LineTooLong => "an SSE line is longer than the stream allows",
            Self::EventTooLarge => "an SSE event is larger than the stream allows",
            Self::Failed => "the SSE stream already failed",
        })
    }
}

impl std::error::Error for ParseError {}

#[derive(Debug)]
pub struct Parser {
    limits: Limits,
    buffer: Vec<u8>,
    bom_checked: bool,
    failed: bool,
    event: String,
    data: String,
    has_data: bool,
    last_event_id: String,
    retry_ms: Option<u64>,
}

impl Parser {
    #[must_use]
    pub fn new(limits: Limits) -> Self {
        Self {
            limits,
            buffer: Vec::new(),
            bom_checked: false,
            failed: false,
            event: String::new(),
            data: String::new(),
            has_data: false,
            last_event_id: String::new(),
            retry_ms: None,
        }
    }

    #[must_use]
    pub fn retry_ms(&self) -> Option<u64> {
        self.retry_ms
    }

    #[must_use]
    pub fn last_event_id(&self) -> &str {
        &self.last_event_id
    }

    pub fn push(&mut self, chunk: &[u8]) -> Result<Vec<Event>, ParseError> {
        if self.failed {
            return Err(ParseError::Failed);
        }
        self.buffer.extend_from_slice(chunk);
        if !self.skip_bom() {
            return Ok(Vec::new());
        }
        let result = self.drain_lines();
        if result.is_err() {
            self.failed = true;
            self.buffer.clear();
        }
        result
    }

    pub fn finish(&mut self) -> Vec<Event> {
        let mut events = Vec::new();
        if !self.failed && self.buffer.last() == Some(&CR) {
            self.buffer.push(LF);
            events = self.drain_lines().unwrap_or_default();
        }
        self.buffer.clear();
        self.reset_frame();
        events
    }

    fn skip_bom(&mut self) -> bool {
        if self.bom_checked {
            return true;
        }
        if self.buffer.len() < BOM.len() && BOM.starts_with(&self.buffer) {
            return false;
        }
        if self.buffer.starts_with(BOM) {
            self.buffer.drain(..BOM.len());
        }
        self.bom_checked = true;
        true
    }

    fn drain_lines(&mut self) -> Result<Vec<Event>, ParseError> {
        let mut events = Vec::new();
        let mut start = 0;
        while let Some((end, next)) = line_end(&self.buffer, start) {
            let line = String::from_utf8_lossy(&self.buffer[start..end]).into_owned();
            start = next;
            if let Some(event) = self.process_line(&line)? {
                events.push(event);
            }
        }
        self.buffer.drain(..start);
        if self.buffer.len() > self.limits.max_line_bytes {
            return Err(ParseError::LineTooLong);
        }
        Ok(events)
    }

    fn process_line(&mut self, line: &str) -> Result<Option<Event>, ParseError> {
        if line.is_empty() {
            return Ok(self.dispatch());
        }
        if line.starts_with(':') {
            return Ok(None);
        }
        let (field, value) = match line.split_once(':') {
            Some((field, value)) => (field, value.strip_prefix(' ').unwrap_or(value)),
            None => (line, ""),
        };
        match field {
            "event" => value.clone_into(&mut self.event),
            "data" => self.append_data(value)?,
            "id" if !value.contains('\0') => value.clone_into(&mut self.last_event_id),
            "retry" if !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit()) => {
                self.retry_ms = value.parse().ok();
            }
            _ => {}
        }
        Ok(None)
    }

    fn append_data(&mut self, value: &str) -> Result<(), ParseError> {
        let separator = usize::from(self.has_data);
        if self.data.len() + separator + value.len() > self.limits.max_event_bytes {
            return Err(ParseError::EventTooLarge);
        }
        if self.has_data {
            self.data.push('\n');
        }
        self.data.push_str(value);
        self.has_data = true;
        Ok(())
    }

    fn dispatch(&mut self) -> Option<Event> {
        if !self.has_data {
            self.reset_frame();
            return None;
        }
        let event = if self.event.is_empty() {
            DEFAULT_EVENT.to_string()
        } else {
            std::mem::take(&mut self.event)
        };
        let dispatched = Event {
            event,
            data: std::mem::take(&mut self.data),
            id: self.last_event_id.clone(),
        };
        self.reset_frame();
        Some(dispatched)
    }

    fn reset_frame(&mut self) {
        self.event.clear();
        self.data.clear();
        self.has_data = false;
    }
}

fn line_end(buffer: &[u8], start: usize) -> Option<(usize, usize)> {
    let offset = buffer[start..]
        .iter()
        .position(|byte| matches!(byte, b'\r' | b'\n'))?;
    let end = start + offset;
    if buffer[end] == b'\n' {
        return Some((end, end + 1));
    }
    match buffer.get(end + 1) {
        Some(b'\n') => Some((end, end + 2)),
        Some(_) => Some((end, end + 1)),
        None => None,
    }
}
