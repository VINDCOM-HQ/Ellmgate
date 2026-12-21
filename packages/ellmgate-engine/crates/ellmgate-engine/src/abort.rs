use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, OnceLock};

use tokio_util::sync::CancellationToken;

mod stop_watch;
pub(crate) use stop_watch::StopWatch;

static REGISTRY: OnceLock<Mutex<HashMap<String, CancellationToken>>> = OnceLock::new();
static STEERED: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
static PARENTS: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();

fn registry() -> &'static Mutex<HashMap<String, CancellationToken>> {
    REGISTRY.get_or_init(|| Mutex::new(HashMap::new()))
}

fn parents() -> &'static Mutex<HashMap<String, String>> {
    PARENTS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn parent_of(session_id: &str) -> Option<String> {
    parents()
        .lock()
        .ok()
        .and_then(|guard| guard.get(session_id).cloned())
}

fn children_of(session_id: &str) -> Vec<String> {
    parents()
        .lock()
        .map(|guard| {
            guard
                .iter()
                .filter(|(_, parent)| parent.as_str() == session_id)
                .map(|(child, _)| child.clone())
                .collect()
        })
        .unwrap_or_default()
}

fn ancestor_stopped(session_id: &str) -> bool {
    let mut seen = HashSet::new();
    let mut cursor = parent_of(session_id);
    while let Some(parent) = cursor {
        if !seen.insert(parent.clone()) {
            return false;
        }
        if current(&parent).is_some_and(|token| token.is_cancelled()) {
            return true;
        }
        cursor = parent_of(&parent);
    }
    false
}

pub fn link_child(parent_session_id: &str, child_session_id: &str) {
    if parent_session_id == child_session_id {
        return;
    }
    if let Ok(mut guard) = parents().lock() {
        guard.insert(child_session_id.to_string(), parent_session_id.to_string());
    }
}

pub fn current(session_id: &str) -> Option<CancellationToken> {
    registry()
        .lock()
        .ok()
        .and_then(|guard| guard.get(session_id).cloned())
}

pub fn steer_pending(session_id: &str) -> bool {
    steered()
        .lock()
        .map(|guard| guard.contains(session_id))
        .unwrap_or(false)
}

pub fn turn_stopped(session_id: &str) -> bool {
    current(session_id).is_some_and(|token| token.is_cancelled())
}

pub fn stop_requested(token: &CancellationToken, session_id: &str) -> bool {
    token.is_cancelled() && !steer_pending(session_id)
}

fn stop_reaches(session_id: &str) -> bool {
    current(session_id).is_some_and(|token| stop_requested(&token, session_id))
        || ancestor_stopped(session_id)
}

pub async fn stopped(token: &CancellationToken, session_id: &str) {
    token.cancelled().await;
    if steer_pending(session_id) {
        std::future::pending::<()>().await;
    }
}

fn steered() -> &'static Mutex<HashSet<String>> {
    STEERED.get_or_init(|| Mutex::new(HashSet::new()))
}

pub fn steer(session_id: &str) {
    let fresh = CancellationToken::new();
    if let Ok(mut guard) = registry().lock()
        && let Some(existing) = guard.insert(session_id.to_string(), fresh)
    {
        existing.cancel();
    }
    if let Ok(mut guard) = steered().lock() {
        guard.insert(session_id.to_string());
    }
}

pub fn take_steer(session_id: &str) -> Option<CancellationToken> {
    let was_steered = steered()
        .lock()
        .map(|mut guard| guard.remove(session_id))
        .unwrap_or(false);
    if was_steered {
        registry()
            .lock()
            .ok()
            .and_then(|guard| guard.get(session_id).cloned())
    } else {
        None
    }
}

pub fn register(session_id: &str) -> CancellationToken {
    let token = CancellationToken::new();
    if let Ok(mut guard) = registry().lock()
        && let Some(existing) = guard.insert(session_id.to_string(), token.clone())
    {
        existing.cancel();
    }
    if ancestor_stopped(session_id) {
        token.cancel();
    }
    token
}

pub fn join_or_register(session_id: &str) -> (CancellationToken, bool) {
    if let Ok(mut guard) = registry().lock() {
        if let Some(existing) = guard.get(session_id)
            && !existing.is_cancelled()
        {
            return (existing.clone(), false);
        }
        let token = CancellationToken::new();
        guard.insert(session_id.to_string(), token.clone());
        return (token, true);
    }
    (CancellationToken::new(), true)
}

pub fn trigger(session_id: &str) {
    let mut pending = vec![session_id.to_string()];
    let mut seen = HashSet::new();
    while let Some(next) = pending.pop() {
        if !seen.insert(next.clone()) {
            continue;
        }
        if let Some(token) = current(&next) {
            token.cancel();
        }
        stop_watch::stop_watching(&next);
        pending.extend(children_of(&next));
    }
}

pub fn trigger_all() {
    if let Ok(guard) = registry().lock() {
        for token in guard.values() {
            token.cancel();
        }
    }
    stop_watch::stop_all();
    if let Ok(mut guard) = steered().lock() {
        guard.clear();
    }
}

pub fn clear(session_id: &str) {
    if let Ok(mut guard) = registry().lock() {
        guard.remove(session_id);
    }
    if let Ok(mut guard) = steered().lock() {
        guard.remove(session_id);
    }
    if let Ok(mut guard) = parents().lock() {
        guard.remove(session_id);
    }
}

#[cfg(test)]
mod join_tests {
    use super::{clear, join_or_register, register, trigger};

    #[test]
    fn a_nested_stream_shares_the_turn_token_instead_of_cancelling_it() {
        let session = "abort-join-shares-turn-token";
        let turn = register(session);
        let (nested, owns) = join_or_register(session);
        assert!(!owns);
        assert!(!turn.is_cancelled());
        trigger(session);
        assert!(turn.is_cancelled());
        assert!(nested.is_cancelled());
        clear(session);
    }

    #[test]
    fn a_standalone_stream_registers_and_owns_its_token() {
        let session = "abort-join-standalone";
        clear(session);
        let (token, owns) = join_or_register(session);
        assert!(owns);
        assert!(!token.is_cancelled());
        clear(session);
    }
}

#[cfg(test)]
mod stop_tests {
    use super::{clear, current, link_child, register, steer, stop_requested, stopped, trigger};
    use std::time::Duration;

    #[tokio::test]
    async fn a_stop_wakes_a_tool_waiting_on_the_turn() {
        let session = "abort-stopped-wakes";
        clear(session);
        let token = register(session);
        trigger(session);
        let woke = tokio::time::timeout(Duration::from_secs(1), stopped(&token, session)).await;
        assert!(woke.is_ok());
        clear(session);
    }

    #[tokio::test]
    async fn a_steer_does_not_wake_a_tool_waiting_on_the_turn() {
        let session = "abort-steer-keeps-tool";
        clear(session);
        let token = register(session);
        steer(session);
        let woke = tokio::time::timeout(Duration::from_millis(200), stopped(&token, session)).await;
        assert!(woke.is_err());
        clear(session);
    }

    #[test]
    fn the_running_turn_token_can_be_looked_up_by_session() {
        let session = "abort-current-lookup";
        clear(session);
        assert!(current(session).is_none());
        let token = register(session);
        trigger(session);
        assert!(token.is_cancelled());
        assert!(current(session).is_some_and(|found| found.is_cancelled()));
        clear(session);
        assert!(current(session).is_none());
    }

    #[test]
    fn a_stop_is_told_apart_from_a_steer() {
        let session = "abort-stop-vs-steer";
        clear(session);
        let token = register(session);
        assert!(!stop_requested(&token, session));
        steer(session);
        assert!(token.is_cancelled());
        assert!(!stop_requested(&token, session));
        clear(session);
        let token = register(session);
        trigger(session);
        assert!(stop_requested(&token, session));
        clear(session);
    }

    #[test]
    fn stopping_a_turn_stops_the_subagent_it_is_waiting_on() {
        let parent = "abort-cascade-parent";
        let child = "abort-cascade-child";
        let grandchild = "abort-cascade-grandchild";
        let parent_token = register(parent);
        link_child(parent, child);
        let child_token = register(child);
        link_child(child, grandchild);
        let grandchild_token = register(grandchild);
        trigger(parent);
        assert!(parent_token.is_cancelled());
        assert!(child_token.is_cancelled());
        assert!(grandchild_token.is_cancelled());
        clear(grandchild);
        clear(child);
        clear(parent);
    }

    #[test]
    fn a_subagent_that_starts_after_the_stop_starts_stopped() {
        let parent = "abort-late-parent";
        let child = "abort-late-child";
        let _parent_token = register(parent);
        link_child(parent, child);
        trigger(parent);
        let child_token = register(child);
        assert!(child_token.is_cancelled());
        clear(child);
        clear(parent);
    }

    #[test]
    fn stopping_a_subagent_leaves_its_parent_running() {
        let parent = "abort-upward-parent";
        let child = "abort-upward-child";
        let parent_token = register(parent);
        link_child(parent, child);
        let child_token = register(child);
        trigger(child);
        assert!(child_token.is_cancelled());
        assert!(!parent_token.is_cancelled());
        clear(child);
        let unlinked = register(child);
        trigger(parent);
        assert!(!unlinked.is_cancelled());
        clear(child);
        clear(parent);
    }
}
