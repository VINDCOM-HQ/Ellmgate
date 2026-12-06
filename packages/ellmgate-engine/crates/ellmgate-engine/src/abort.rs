use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, OnceLock};

use tokio_util::sync::CancellationToken;

static REGISTRY: OnceLock<Mutex<HashMap<String, CancellationToken>>> = OnceLock::new();
static STEERED: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

fn registry() -> &'static Mutex<HashMap<String, CancellationToken>> {
    REGISTRY.get_or_init(|| Mutex::new(HashMap::new()))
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
    if let Ok(guard) = registry().lock()
        && let Some(token) = guard.get(session_id)
    {
        token.cancel();
    }
}

pub fn trigger_all() {
    if let Ok(guard) = registry().lock() {
        for token in guard.values() {
            token.cancel();
        }
    }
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
