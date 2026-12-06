use base64::Engine as _;
use serde_json::{Value, json};

pub(crate) const MAX_ATTACHMENT_COUNT: usize = 10;
pub(crate) const MAX_ATTACHMENT_BYTES: usize = 10 * 1024 * 1024;
pub(crate) const MAX_TOTAL_ATTACHMENT_BYTES: usize = 30 * 1024 * 1024;
pub(crate) const MAX_INLINE_TEXT_BYTES: usize = 2 * 1024 * 1024;
pub(crate) const TURN_BODY_LIMIT: usize = 44 * 1024 * 1024;

pub(crate) const TOO_LARGE_MESSAGE: &str = "The attachments are larger, or more numerous, than the gateway accepts. Remove some and try again.";
pub(crate) const TYPE_MESSAGE: &str =
    "This file type cannot be sent to the model. Attach an image, a PDF or a text file.";
pub(crate) const UNREADABLE_MESSAGE: &str =
    "An attachment could not be read, so the message was not sent. Attach the file again.";

const BINARY_TYPES: [&str; 6] = [
    "image/png",
    "image/jpeg",
    "image/jpg",
    "image/gif",
    "image/webp",
    "application/pdf",
];

const TEXT_APPLICATION_TYPES: [&str; 6] = [
    "application/json",
    "application/xml",
    "application/yaml",
    "application/x-yaml",
    "application/toml",
    "application/x-sh",
];

const MAX_FILE_NAME_CHARS: usize = 200;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum AttachmentRefusal {
    TooLarge,
    Type,
    Unreadable,
}

impl AttachmentRefusal {
    pub(crate) const fn message(self) -> &'static str {
        match self {
            Self::TooLarge => TOO_LARGE_MESSAGE,
            Self::Type => TYPE_MESSAGE,
            Self::Unreadable => UNREADABLE_MESSAGE,
        }
    }
}

struct Inline {
    mime: String,
    file_name: String,
    data_base64: String,
    bytes: usize,
}

fn part_type(part: &Value) -> &str {
    part.get("type").and_then(Value::as_str).unwrap_or("")
}

fn normalised_mime(raw: &str) -> String {
    raw.split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase()
}

fn is_text_type(mime: &str) -> bool {
    mime.starts_with("text/") || TEXT_APPLICATION_TYPES.contains(&mime)
}

fn is_carried_type(mime: &str) -> bool {
    BINARY_TYPES.contains(&mime) || is_text_type(mime)
}

fn extension(mime: &str) -> &'static str {
    match mime {
        "image/png" => "png",
        "image/jpeg" | "image/jpg" => "jpg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "application/pdf" => "pdf",
        _ => "txt",
    }
}

fn file_name(part: &Value, index: usize, mime: &str) -> String {
    let raw = part.get("filename").and_then(Value::as_str).unwrap_or("");
    let last = raw.rsplit(['/', '\\']).next().unwrap_or("");
    let cleaned: String = last
        .chars()
        .filter(|ch| !ch.is_control() && *ch != '`')
        .take(MAX_FILE_NAME_CHARS)
        .collect();
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        format!("attachment-{}.{}", index + 1, extension(mime))
    } else {
        cleaned
    }
}

fn inline_data(url: &str) -> Option<&str> {
    let rest = url.strip_prefix("data:")?;
    let (header, data) = rest.split_once(',')?;
    header.ends_with(";base64").then_some(data)
}

fn inline_part(part: &Value, index: usize) -> Option<Result<Inline, AttachmentRefusal>> {
    if part_type(part) != "file" || part.get("ignored").and_then(Value::as_bool) == Some(true) {
        return None;
    }
    let url = part.get("url").and_then(Value::as_str).unwrap_or("");
    if !url.starts_with("data:") {
        return None;
    }
    let mime = normalised_mime(part.get("mime").and_then(Value::as_str).unwrap_or(""));
    Some(decoded(part, index, url, mime))
}

fn decoded(
    part: &Value,
    index: usize,
    url: &str,
    mime: String,
) -> Result<Inline, AttachmentRefusal> {
    let data = inline_data(url).ok_or(AttachmentRefusal::Unreadable)?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data)
        .map_err(|_| AttachmentRefusal::Unreadable)?;
    if !is_carried_type(&mime) {
        return Err(AttachmentRefusal::Type);
    }
    if bytes.len() > MAX_ATTACHMENT_BYTES {
        return Err(AttachmentRefusal::TooLarge);
    }
    if is_text_type(&mime) && std::str::from_utf8(&bytes).is_err() {
        return Err(AttachmentRefusal::Unreadable);
    }
    Ok(Inline {
        file_name: file_name(part, index, &mime),
        mime,
        data_base64: data.to_string(),
        bytes: bytes.len(),
    })
}

fn is_user(message: &Value) -> bool {
    message
        .get("info")
        .and_then(|info| info.get("role"))
        .and_then(Value::as_str)
        == Some("user")
}

fn parts_of(message: &Value) -> &[Value] {
    message
        .get("parts")
        .and_then(Value::as_array)
        .map_or(&[], Vec::as_slice)
}

fn within_limits(inline: &[Inline]) -> Result<(), AttachmentRefusal> {
    let budget = inline
        .iter()
        .fold(Budget::default(), |budget, file| budget.take(file));
    if budget.files > MAX_ATTACHMENT_COUNT
        || budget.bytes > MAX_TOTAL_ATTACHMENT_BYTES
        || budget.text > MAX_INLINE_TEXT_BYTES
    {
        return Err(AttachmentRefusal::TooLarge);
    }
    Ok(())
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
struct Budget {
    files: usize,
    bytes: usize,
    text: usize,
}

impl Budget {
    fn take(self, file: &Inline) -> Self {
        Self {
            files: self.files + 1,
            bytes: self.bytes.saturating_add(file.bytes),
            text: if is_text_type(&file.mime) {
                self.text.saturating_add(file.bytes)
            } else {
                self.text
            },
        }
    }

    fn admits(self, file: &Inline) -> bool {
        let after = self.take(file);
        after.files <= MAX_ATTACHMENT_COUNT
            && after.bytes <= MAX_TOTAL_ATTACHMENT_BYTES
            && after.text <= MAX_INLINE_TEXT_BYTES
    }
}

fn wire(file: Inline) -> Value {
    json!({
        "filename": file.file_name,
        "mimeType": file.mime,
        "dataBase64": file.data_base64,
    })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct TurnFiles {
    pub(crate) by_message: Vec<Vec<Value>>,
    pub(crate) omitted: u32,
}

struct Carry {
    budget: Budget,
    stopped: bool,
    omitted: u32,
}

impl Carry {
    fn keep(&mut self, found: Option<Result<Inline, AttachmentRefusal>>) -> Option<Inline> {
        let file = match found? {
            Ok(file) if !self.stopped && self.budget.admits(&file) => file,
            Ok(_) => {
                self.stopped = true;
                self.omitted = self.omitted.saturating_add(1);
                return None;
            }
            Err(_) => {
                self.omitted = self.omitted.saturating_add(1);
                return None;
            }
        };
        self.budget = self.budget.take(&file);
        Some(file)
    }

    fn message(&mut self, parts: &[Value]) -> Vec<Value> {
        let mut kept: Vec<Value> = parts
            .iter()
            .enumerate()
            .rev()
            .filter_map(|(index, part)| self.keep(inline_part(part, index)))
            .map(wire)
            .collect();
        kept.reverse();
        kept
    }
}

pub(crate) fn turn_files(history: &[Value]) -> Result<TurnFiles, AttachmentRefusal> {
    let latest = history.iter().rposition(is_user);
    let current = latest
        .and_then(|index| history.get(index))
        .map(parts_of)
        .unwrap_or_default()
        .iter()
        .enumerate()
        .filter_map(|(index, part)| inline_part(part, index))
        .collect::<Result<Vec<Inline>, AttachmentRefusal>>()?;
    within_limits(&current)?;
    let mut carry = Carry {
        budget: current
            .iter()
            .fold(Budget::default(), |budget, file| budget.take(file)),
        stopped: false,
        omitted: 0,
    };
    let mut by_message: Vec<Vec<Value>> = vec![Vec::new(); history.len()];
    for (index, message) in history.iter().enumerate().rev() {
        if Some(index) == latest || !is_user(message) {
            continue;
        }
        if let Some(slot) = by_message.get_mut(index) {
            *slot = carry.message(parts_of(message));
        }
    }
    if let Some(slot) = latest.and_then(|index| by_message.get_mut(index)) {
        *slot = current.into_iter().map(wire).collect();
    }
    Ok(TurnFiles {
        by_message,
        omitted: carry.omitted,
    })
}

#[cfg(test)]
#[path = "turn_attachments_tests.rs"]
mod tests;
