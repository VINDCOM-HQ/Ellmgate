use std::collections::HashMap;
use std::sync::{LazyLock, Mutex, PoisonError};

pub(crate) const ACTIONS_PER_STEP: usize = 4;
pub(crate) const ACTIONS_PER_TURN: usize = 16;
pub(crate) const CONTINUATIONS_PER_TURN: u32 = 3;
const TURNS_KEPT: usize = 512;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct TurnBudget {
    actions: usize,
    continuations: u32,
    born: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Limit {
    Step,
    Turn,
}

impl Limit {
    pub(crate) fn message(self) -> String {
        match self {
            Self::Step => {
                format!(
                    "Not run: the harness runs at most {ACTIONS_PER_STEP} checks after one step."
                )
            }
            Self::Turn => {
                format!("Not run: the harness runs at most {ACTIONS_PER_TURN} checks in one turn.")
            }
        }
    }
}

impl TurnBudget {
    pub(crate) fn take(&mut self, step_used: usize) -> Result<(), Limit> {
        if step_used >= ACTIONS_PER_STEP {
            return Err(Limit::Step);
        }
        if self.actions >= ACTIONS_PER_TURN {
            return Err(Limit::Turn);
        }
        self.actions += 1;
        Ok(())
    }

    pub(crate) fn continue_turn(&mut self, max_retries: Option<u32>) -> bool {
        let allowed = max_retries.map_or(CONTINUATIONS_PER_TURN, |retries| {
            retries.min(CONTINUATIONS_PER_TURN)
        });
        if self.continuations >= allowed {
            return false;
        }
        self.continuations += 1;
        true
    }
}

type Key = (String, String);

struct Turns {
    budgets: HashMap<Key, TurnBudget>,
    counter: u64,
}

static TURNS: LazyLock<Mutex<Turns>> = LazyLock::new(|| {
    Mutex::new(Turns {
        budgets: HashMap::new(),
        counter: 0,
    })
});

fn key(session_id: &str, turn_id: &str) -> Key {
    (session_id.to_string(), turn_id.to_string())
}

fn evict_oldest(budgets: &mut HashMap<Key, TurnBudget>) {
    let oldest = budgets
        .iter()
        .min_by_key(|(_, budget)| budget.born)
        .map(|(key, _)| key.clone());
    if let Some(oldest) = oldest {
        budgets.remove(&oldest);
    }
}

pub(crate) fn with_turn<T>(
    session_id: &str,
    turn_id: &str,
    change: impl FnOnce(&mut TurnBudget) -> T,
) -> T {
    let mut turns = TURNS.lock().unwrap_or_else(PoisonError::into_inner);
    let turns = &mut *turns;
    let key = key(session_id, turn_id);
    if !turns.budgets.contains_key(&key) && turns.budgets.len() >= TURNS_KEPT {
        evict_oldest(&mut turns.budgets);
    }
    turns.counter += 1;
    let born = turns.counter;
    let budget = turns.budgets.entry(key).or_insert(TurnBudget {
        born,
        ..TurnBudget::default()
    });
    change(budget)
}

pub(crate) fn end_turn(session_id: &str, turn_id: &str) {
    let mut turns = TURNS.lock().unwrap_or_else(PoisonError::into_inner);
    turns.budgets.remove(&key(session_id, turn_id));
}
