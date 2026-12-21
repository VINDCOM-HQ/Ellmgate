use std::path::Path;

use ellmgate_local_storage::device_key::MacPurpose;
use serde_json::{Value, json};

pub(crate) const SEAL_FIELD: &str = "delegationSeal";

#[cfg(not(test))]
pub(crate) fn key_dir(_storage: &crate::storage::Storage) -> std::path::PathBuf {
    crate::config::state_dir()
}

#[cfg(test)]
pub(crate) fn key_dir(storage: &crate::storage::Storage) -> std::path::PathBuf {
    storage.root().to_path_buf()
}

fn sealed_body(session_id: &str, record: &Value) -> Option<String> {
    let body = json!({
        "sessionId": session_id,
        "parentId": record.get("parentId").cloned().unwrap_or(Value::Null),
        "delegation": record.get(super::RECORD_FIELD).cloned().unwrap_or(Value::Null),
        "permission": record.get("permission").cloned().unwrap_or(Value::Null),
    });
    crate::session_export::jcs::canonicalize(&body).ok()
}

fn record_id(record: &Value) -> Option<&str> {
    record
        .get("id")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
}

pub(crate) fn seal(key_dir: &Path, mut record: Value) -> Value {
    let mac = record_id(&record)
        .and_then(|id| sealed_body(id, &record))
        .and_then(|body| {
            crate::local_integrity::key(key_dir).and_then(|key| {
                crate::provision::hmac_sign(MacPurpose::SessionDelegation, &body, &key)
            })
        });
    if let Some(fields) = record.as_object_mut() {
        match mac {
            Some(mac) => {
                fields.insert(String::from(SEAL_FIELD), Value::String(mac));
            }
            None => {
                fields.remove(SEAL_FIELD);
            }
        }
    }
    record
}

pub(crate) fn claims_parent(record: &Value) -> bool {
    record
        .get("parentId")
        .and_then(Value::as_str)
        .is_some_and(|parent| !parent.is_empty())
}

pub(crate) fn intact(key_dir: &Path, record: &Value) -> bool {
    if !claims_parent(record) && record.get(super::RECORD_FIELD).is_none() {
        return true;
    }
    let Some(mac) = record.get(SEAL_FIELD).and_then(Value::as_str) else {
        return false;
    };
    let Some(body) = record_id(record).and_then(|id| sealed_body(id, record)) else {
        return false;
    };
    crate::local_integrity::key(key_dir).is_some_and(|key| {
        crate::provision::hmac_verify(MacPurpose::SessionDelegation, &body, mac, &key)
    })
}
