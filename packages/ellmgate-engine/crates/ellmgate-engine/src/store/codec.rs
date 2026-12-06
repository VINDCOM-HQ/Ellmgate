use serde_json::{Map, Value, json};

use super::error::{RepoError, RepoResult};

pub(crate) const BODY_VERSION: u64 = 1;
pub(crate) const UNSUPPORTED_BLOCK: &str = "unsupported";

const VERSION_FIELD: &str = "v";
const ORDER_FIELD: &str = "order";
const TIME_FIELD: &str = "time";

pub(crate) fn text<'a>(record: &'a Value, field: &str) -> Option<&'a str> {
    record
        .get(field)
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
}

pub(crate) fn required<'a>(record: &'a Value, field: &'static str) -> RepoResult<&'a str> {
    text(record, field).ok_or(RepoError::InvalidRecord(field))
}

pub(crate) fn time_ms(record: &Value, field: &str) -> Option<i64> {
    record
        .get(TIME_FIELD)
        .and_then(|time| time.get(field))
        .and_then(Value::as_u64)
        .and_then(|value| i64::try_from(value).ok())
}

pub(crate) fn number_ms(record: &Value, field: &str) -> Option<i64> {
    record
        .get(field)
        .and_then(Value::as_u64)
        .and_then(|value| i64::try_from(value).ok())
}

fn object(record: &Value) -> RepoResult<&Map<String, Value>> {
    record.as_object().ok_or(RepoError::InvalidRecord("record"))
}

pub(crate) fn seal(
    record: &Value,
    top: &[&str],
    time: &[&str],
    renames: &[(&str, &str)],
) -> RepoResult<Vec<u8>> {
    let mut body = Map::new();
    body.insert(VERSION_FIELD.to_owned(), json!(BODY_VERSION));
    for (key, value) in object(record)? {
        if key == VERSION_FIELD || key == ORDER_FIELD || top.contains(&key.as_str()) {
            continue;
        }
        let stored_key = renames
            .iter()
            .find(|(from, _)| *from == key)
            .map(|(_, to)| *to)
            .unwrap_or(key.as_str());
        if key == TIME_FIELD
            && let Value::Object(fields) = value
        {
            let remaining: Map<String, Value> = fields
                .iter()
                .filter(|(name, _)| !time.contains(&name.as_str()))
                .map(|(name, value)| (name.clone(), value.clone()))
                .collect();
            if !remaining.is_empty() {
                body.insert(TIME_FIELD.to_owned(), Value::Object(remaining));
            }
            continue;
        }
        body.insert(stored_key.to_owned(), value.clone());
    }
    serde_json::to_vec(&Value::Object(body)).map_err(|_| RepoError::InvalidRecord("record"))
}

pub(crate) fn open(bytes: &[u8]) -> RepoResult<Map<String, Value>> {
    let value: Value =
        serde_json::from_slice(bytes).map_err(|_| RepoError::InvalidRecord("stored record"))?;
    let Value::Object(mut body) = value else {
        return Err(RepoError::InvalidRecord("stored record"));
    };
    if body.remove(VERSION_FIELD).and_then(|value| value.as_u64()) != Some(BODY_VERSION) {
        return Err(RepoError::InvalidRecord("stored record version"));
    }
    Ok(body)
}

pub(crate) struct Rebuild {
    fields: Map<String, Value>,
    time: Map<String, Value>,
}

impl Rebuild {
    pub(crate) fn new() -> Self {
        Self {
            fields: Map::new(),
            time: Map::new(),
        }
    }

    pub(crate) fn field(mut self, key: &str, value: Value) -> Self {
        self.fields.insert(key.to_owned(), value);
        self
    }

    pub(crate) fn optional(self, key: &str, value: Option<Value>) -> Self {
        match value {
            Some(value) => self.field(key, value),
            None => self,
        }
    }

    pub(crate) fn time(mut self, key: &str, value: Option<i64>) -> Self {
        if let Some(value) = value {
            self.time.insert(key.to_owned(), json!(value));
        }
        self
    }

    pub(crate) fn order(self, seq: i64) -> Self {
        self.field(ORDER_FIELD, json!(seq))
    }

    pub(crate) fn finish(self, body: Map<String, Value>, renames: &[(&str, &str)]) -> Value {
        let Self {
            mut fields,
            mut time,
        } = self;
        for (key, value) in body {
            let restored = renames
                .iter()
                .find(|(_, to)| *to == key)
                .map(|(from, _)| *from)
                .unwrap_or(key.as_str())
                .to_owned();
            if restored == TIME_FIELD {
                if let Value::Object(extra) = value {
                    for (name, value) in extra {
                        time.entry(name).or_insert(value);
                    }
                }
                continue;
            }
            fields.entry(restored).or_insert(value);
        }
        if !time.is_empty() {
            fields.insert(TIME_FIELD.to_owned(), Value::Object(time));
        }
        Value::Object(fields)
    }
}

pub(crate) const SESSION_TOP: &[&str] = &["id", "projectId", "parentId"];
pub(crate) const SESSION_TIME: &[&str] = &["created", "updated", "archived"];
pub(crate) const MESSAGE_TOP: &[&str] = &["id", "sessionId", "role"];
pub(crate) const MESSAGE_TIME: &[&str] = &["created"];
pub(crate) const BLOCK_TOP: &[&str] = &["id", "sessionId", "messageId", "type"];
pub(crate) const CHECKPOINT_TOP: &[&str] = &["id", "sessionId", "messageId"];
pub(crate) const CHECKPOINT_TIME: &[&str] = &["created"];
pub(crate) const CHECKPOINT_RENAMES: &[(&str, &str)] = &[("hash", "tree")];
pub(crate) const ID_ONLY: &[&str] = &["id"];

pub(crate) fn unsupported_block(
    id: &str,
    message_id: &str,
    session_id: &str,
    block_type: &str,
    seq: i64,
) -> Value {
    json!({
        "id": id,
        "sessionId": session_id,
        "messageId": message_id,
        "type": UNSUPPORTED_BLOCK,
        "originalType": block_type,
        "order": seq,
    })
}

#[cfg(test)]
#[path = "codec_tests.rs"]
mod tests;
