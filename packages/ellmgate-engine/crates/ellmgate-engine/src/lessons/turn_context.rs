use std::collections::VecDeque;
use std::sync::{Mutex, PoisonError};

const MAX_PENDING: usize = 256;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct TurnContext {
    pub session_id: String,
    pub query: String,
}

static PENDING: Mutex<VecDeque<TurnContext>> = Mutex::new(VecDeque::new());

pub(crate) fn hand_over(context: TurnContext) {
    let mut pending = PENDING.lock().unwrap_or_else(PoisonError::into_inner);
    pending.retain(|held| held.session_id != context.session_id);
    if pending.len() >= MAX_PENDING {
        pending.pop_front();
    }
    pending.push_back(context);
}

pub(crate) fn take(session_id: &str) -> Option<TurnContext> {
    let mut pending = PENDING.lock().unwrap_or_else(PoisonError::into_inner);
    let position = pending
        .iter()
        .position(|held| held.session_id == session_id)?;
    pending.remove(position)
}

#[cfg(test)]
#[path = "turn_context_tests.rs"]
mod tests;
