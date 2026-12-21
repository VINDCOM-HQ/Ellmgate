use std::collections::HashMap;
use std::sync::{LazyLock, Mutex, PoisonError};

use super::history::Stored;

struct Held {
    result_id: String,
    stored: Stored,
}

static HELD: LazyLock<Mutex<HashMap<String, Vec<Held>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

pub(crate) struct StepResults {
    session_id: String,
    result_ids: Vec<String>,
}

impl StepResults {
    pub(crate) fn new(session_id: &str) -> Self {
        Self {
            session_id: session_id.to_string(),
            result_ids: Vec::new(),
        }
    }

    pub(crate) fn hold(&mut self, result_id: &str, stored: Stored) {
        let mut held = HELD.lock().unwrap_or_else(PoisonError::into_inner);
        held.entry(self.session_id.clone()).or_default().push(Held {
            result_id: result_id.to_string(),
            stored,
        });
        self.result_ids.push(result_id.to_string());
    }
}

impl Drop for StepResults {
    fn drop(&mut self) {
        let mut held = HELD.lock().unwrap_or_else(PoisonError::into_inner);
        let emptied = held.get_mut(&self.session_id).is_some_and(|entries| {
            entries.retain(|entry| !self.result_ids.contains(&entry.result_id));
            entries.is_empty()
        });
        if emptied {
            held.remove(&self.session_id);
        }
    }
}

pub(crate) fn held(session_id: &str) -> Vec<(String, Stored)> {
    HELD.lock()
        .unwrap_or_else(PoisonError::into_inner)
        .get(session_id)
        .map(|entries| {
            entries
                .iter()
                .map(|entry| (entry.result_id.clone(), entry.stored.clone()))
                .collect()
        })
        .unwrap_or_default()
}

#[cfg(test)]
#[path = "in_flight_tests.rs"]
mod tests;
