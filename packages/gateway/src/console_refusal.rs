use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

pub const LICENCE_REFUSAL_CODE: &str = "license_required";

const MAX_REFUSAL_BODY_BYTES: usize = 8 * 1024;

#[must_use]
pub fn is_licence_refusal_body(body: &[u8]) -> bool {
    if body.len() > MAX_REFUSAL_BODY_BYTES {
        return false;
    }
    ellmgate_engine_api::errors::ErrorResponse::decode(body)
        .is_some_and(|refusal| refusal.code() == LICENCE_REFUSAL_CODE)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Refusal {
    pub first: bool,
    pub retry_after: Duration,
    pub dropped_while_paused: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Recovery {
    pub dropped_while_paused: u64,
}

#[derive(Debug)]
struct State {
    paused_until: Option<Instant>,
    next_delay: Duration,
    refusing: bool,
    accepted_once: bool,
    dropped_while_paused: u64,
}

#[derive(Debug)]
pub struct RefusalBackoff {
    initial: Duration,
    max: Duration,
    max_after_acceptance: Duration,
    state: Mutex<State>,
}

impl RefusalBackoff {
    #[must_use]
    pub const fn new(initial: Duration, max: Duration, max_after_acceptance: Duration) -> Self {
        Self {
            initial,
            max,
            max_after_acceptance,
            state: Mutex::new(State {
                paused_until: None,
                next_delay: initial,
                refusing: false,
                accepted_once: false,
                dropped_while_paused: 0,
            }),
        }
    }

    pub fn is_paused(&self, now: Instant) -> bool {
        let state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        state.paused_until.is_some_and(|until| now < until)
    }

    pub fn admit(&self, now: Instant) -> bool {
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        if state.paused_until.is_some_and(|until| now < until) {
            state.dropped_while_paused = state.dropped_while_paused.saturating_add(1);
            return false;
        }
        true
    }

    pub fn refused(&self, now: Instant) -> Refusal {
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        let cap = if state.accepted_once {
            self.max.min(self.max_after_acceptance)
        } else {
            self.max
        };
        let retry_after = state.next_delay.min(cap);
        let first = !state.refusing;
        state.refusing = true;
        state.paused_until = Some(now + retry_after);
        state.next_delay = retry_after.saturating_mul(2).min(cap);
        Refusal {
            first,
            retry_after,
            dropped_while_paused: state.dropped_while_paused,
        }
    }

    pub fn reset(&self) {
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        state.refusing = false;
        state.paused_until = None;
        state.next_delay = self.initial;
    }

    pub fn recovered(&self) -> Option<Recovery> {
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        let was_refusing = state.refusing;
        let dropped_while_paused = state.dropped_while_paused;
        state.refusing = false;
        state.accepted_once = true;
        state.paused_until = None;
        state.next_delay = self.initial;
        state.dropped_while_paused = 0;
        was_refusing.then_some(Recovery {
            dropped_while_paused,
        })
    }
}

#[cfg(test)]
#[path = "console_refusal_tests.rs"]
mod tests;
