use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde_json::Value;

use crate::api_errors::{ApiError, ApiResult};

const CURSOR_PREFIX: &str = "o:";
const OLDER_CURSOR_PREFIX: &str = "b:";

fn decode_prefixed(raw: &str, prefix: &str) -> ApiResult<usize> {
    URL_SAFE_NO_PAD
        .decode(raw)
        .ok()
        .and_then(|bytes| String::from_utf8(bytes).ok())
        .and_then(|text| text.strip_prefix(prefix).map(str::to_string))
        .and_then(|offset| offset.parse::<usize>().ok())
        .ok_or_else(|| ApiError::invalid_request("cursor", "The cursor is not valid"))
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct Cursor {
    offset: usize,
}

impl Cursor {
    pub(crate) fn decode(raw: Option<&str>) -> ApiResult<Self> {
        let Some(raw) = raw.filter(|raw| !raw.is_empty()) else {
            return Ok(Self::default());
        };
        decode_prefixed(raw, CURSOR_PREFIX).map(|offset| Self { offset })
    }

    fn encode(offset: usize) -> String {
        URL_SAFE_NO_PAD.encode(format!("{CURSOR_PREFIX}{offset}"))
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct OlderCursor {
    before: Option<usize>,
}

impl OlderCursor {
    pub(crate) fn decode(raw: Option<&str>) -> ApiResult<Self> {
        let Some(raw) = raw.filter(|raw| !raw.is_empty()) else {
            return Ok(Self::default());
        };
        decode_prefixed(raw, OLDER_CURSOR_PREFIX).map(|before| Self {
            before: Some(before),
        })
    }

    fn encode(before: usize) -> String {
        URL_SAFE_NO_PAD.encode(format!("{OLDER_CURSOR_PREFIX}{before}"))
    }
}

pub(crate) fn page_newest_first<T>(
    items: Vec<T>,
    cursor: OlderCursor,
    limit: usize,
) -> (Vec<T>, Option<String>) {
    let total = items.len();
    let end = cursor.before.unwrap_or(total).min(total);
    let start = end.saturating_sub(limit);
    let selected = items.into_iter().skip(start).take(end - start).collect();
    let older = (start > 0).then(|| OlderCursor::encode(start));
    (selected, older)
}

pub(crate) fn page<T>(items: Vec<T>, cursor: Cursor, limit: usize) -> (Vec<T>, Option<String>) {
    let total = items.len();
    let end = cursor.offset.saturating_add(limit).min(total);
    let selected = items.into_iter().skip(cursor.offset).take(limit).collect();
    let next = (end < total).then(|| Cursor::encode(end));
    (selected, next)
}

fn unquote_git_path(input: &str) -> String {
    if input.len() < 2 || !input.starts_with('"') || !input.ends_with('"') {
        return input.to_string();
    }
    let body = &input.as_bytes()[1..input.len() - 1];
    let mut out: Vec<u8> = Vec::with_capacity(body.len());
    let mut i = 0;
    while i < body.len() {
        let current = body[i];
        if current != b'\\' {
            out.push(current);
            i += 1;
            continue;
        }
        if i + 1 >= body.len() {
            out.push(b'\\');
            i += 1;
            continue;
        }
        let next = body[i + 1];
        if next.is_ascii_digit() && next <= b'7' {
            let mut end = i + 1;
            while end < body.len() && end < i + 4 && body[end].is_ascii_digit() && body[end] <= b'7'
            {
                end += 1;
            }
            let digits: String = body[(i + 1)..end]
                .iter()
                .map(|&byte| byte as char)
                .collect();
            let value = u16::from_str_radix(&digits, 8).unwrap_or(u16::from(next));
            out.push((value & 0xFF) as u8);
            i = end;
            continue;
        }
        let escaped = match next {
            b'n' => b'\n',
            b'r' => b'\r',
            b't' => b'\t',
            b'b' => 0x08,
            b'f' => 0x0c,
            b'v' => 0x0b,
            b'\\' => b'\\',
            b'"' => b'"',
            other => other,
        };
        out.push(escaped);
        i += 2;
    }
    String::from_utf8_lossy(&out).to_string()
}

pub(crate) fn unquoted_change(item: &Value) -> Value {
    let Some(file) = item.get("file").and_then(Value::as_str) else {
        return item.clone();
    };
    let unquoted = unquote_git_path(file);
    if unquoted == file {
        return item.clone();
    }
    let mut map = item.as_object().cloned().unwrap_or_default();
    map.insert(String::from("file"), Value::String(unquoted));
    Value::Object(map)
}

#[cfg(test)]
pub(crate) fn unquote_for_test(input: &str) -> String {
    unquote_git_path(input)
}
