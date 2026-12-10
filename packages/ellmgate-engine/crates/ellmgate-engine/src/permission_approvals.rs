use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use serde_json::Value;

pub(crate) const SESSION_APPROVAL_ACTION: &str = "ask_allow_session";
pub(crate) const ASK_EVERY_TIME: &str = "ask_every_time";

static APPROVED: OnceLock<Mutex<HashMap<String, Vec<Value>>>> = OnceLock::new();

fn approved() -> &'static Mutex<HashMap<String, Vec<Value>>> {
    APPROVED.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(crate) fn remembers_for_session(action: &str) -> bool {
    action == "ask" || action == SESSION_APPROVAL_ACTION
}

pub(crate) fn snapshot(session_id: &str) -> Vec<Value> {
    approved()
        .lock()
        .ok()
        .and_then(|guard| guard.get(session_id).cloned())
        .unwrap_or_default()
}

pub(crate) fn remember(session_id: &str, rules: Vec<Value>) {
    if rules.is_empty() {
        return;
    }
    if let Ok(mut guard) = approved().lock() {
        let existing = guard.get(session_id).cloned().unwrap_or_default();
        let combined: Vec<Value> = existing.into_iter().chain(rules).collect();
        guard.insert(session_id.to_string(), combined);
    }
}

pub(crate) fn revoke_all() {
    if let Ok(mut guard) = approved().lock() {
        guard.clear();
    }
}

pub(crate) fn revoke_session(session_id: &str) {
    if let Ok(mut guard) = approved().lock() {
        guard.remove(session_id);
    }
}

#[cfg(test)]
pub(crate) fn session_count() -> usize {
    approved().lock().map(|guard| guard.len()).unwrap_or(0)
}
