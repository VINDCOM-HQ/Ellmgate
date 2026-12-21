use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, PoisonError};

use serde_json::{Value, json};

use crate::harness::limits::RunLimits;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ProbeMark {
    pub loop_id: String,
    pub index: u8,
    pub limits: RunLimits,
}

pub(crate) const REQUEST_LIFETIME_MS: u64 = 15 * 60 * 1000;
const MAX_REQUESTS: usize = 1024;

static PROBES: Mutex<Option<HashMap<String, ProbeMark>>> = Mutex::new(None);
static REQUESTS: Mutex<Option<HashMap<(String, String), u64>>> = Mutex::new(None);
static LOOPS: Mutex<Option<HashSet<String>>> = Mutex::new(None);

fn with<T, R>(cell: &Mutex<Option<T>>, work: impl FnOnce(&mut T) -> R) -> R
where
    T: Default,
{
    let mut guard = cell.lock().unwrap_or_else(PoisonError::into_inner);
    work(guard.get_or_insert_with(T::default))
}

pub(crate) fn mark_probe(session_id: &str, mark: ProbeMark) {
    with(&PROBES, |probes| {
        probes.insert(session_id.to_string(), mark)
    });
}

pub(crate) fn unmark_probe(session_id: &str) {
    with(&PROBES, |probes| probes.remove(session_id));
}

pub(crate) fn probe(session_id: &str) -> Option<ProbeMark> {
    with(&PROBES, |probes| probes.get(session_id).cloned())
}

pub(crate) fn label(session_id: &str) -> Option<Value> {
    probe(session_id).map(|mark| json!({ "loopId": mark.loop_id, "index": mark.index }))
}

pub(crate) fn limits(session_id: &str) -> RunLimits {
    probe(session_id)
        .map(|mark| mark.limits)
        .unwrap_or_default()
}

pub(crate) struct ProbeGuard {
    pub session_id: String,
}

impl Drop for ProbeGuard {
    fn drop(&mut self) {
        unmark_probe(&self.session_id);
    }
}

pub(crate) fn guarded(session_id: &str, mark: ProbeMark) -> ProbeGuard {
    mark_probe(session_id, mark);
    ProbeGuard {
        session_id: session_id.to_string(),
    }
}

fn fresh(made: u64, now_ms: u64) -> bool {
    now_ms.saturating_sub(made) <= REQUEST_LIFETIME_MS
}

pub(crate) fn request_at(session_id: &str, message_id: &str, now_ms: u64) {
    with(&REQUESTS, |requests| {
        requests.retain(|_, made| fresh(*made, now_ms));
        if requests.len() < MAX_REQUESTS {
            requests.insert((session_id.to_string(), message_id.to_string()), now_ms);
        }
    });
}

pub(crate) fn take_request_at(session_id: &str, message_id: &str, now_ms: u64) -> bool {
    with(&REQUESTS, |requests| {
        requests
            .remove(&(session_id.to_string(), message_id.to_string()))
            .is_some_and(|made| fresh(made, now_ms))
    })
}

pub(crate) fn request(session_id: &str, message_id: &str) {
    request_at(session_id, message_id, crate::clock::now_ms());
}

pub(crate) fn withdraw(session_id: &str, message_id: &str) {
    with(&REQUESTS, |requests| {
        requests.remove(&(session_id.to_string(), message_id.to_string()))
    });
}

pub(crate) fn take_request(session_id: &str, message_id: &str) -> bool {
    take_request_at(session_id, message_id, crate::clock::now_ms())
}

pub(crate) struct LoopGuard {
    root: String,
}

impl Drop for LoopGuard {
    fn drop(&mut self) {
        with(&LOOPS, |loops| loops.remove(&self.root));
    }
}

pub(crate) fn begin_loop(root: &str) -> Option<LoopGuard> {
    with(&LOOPS, |loops| loops.insert(root.to_string())).then(|| LoopGuard {
        root: root.to_string(),
    })
}

pub(crate) fn loop_running(root: &str) -> bool {
    with(&LOOPS, |loops| loops.contains(root))
}

#[cfg(test)]
#[path = "registry_tests.rs"]
mod tests;
