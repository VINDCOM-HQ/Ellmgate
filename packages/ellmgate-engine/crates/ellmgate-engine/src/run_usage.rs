use std::collections::BTreeMap;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::AppState;

const USAGE_FIELD: &str = "usage";
const MAX_ANCESTORS: usize = 32;

static SETTLING: Mutex<()> = Mutex::new(());

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct Cache {
    pub read: u64,
    pub write: u64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct Tokens {
    pub input: u64,
    pub output: u64,
    pub reasoning: u64,
    pub cache: Cache,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct UsageTotals {
    pub cost: f64,
    pub tokens: Tokens,
}

impl UsageTotals {
    fn add(&mut self, other: &Self) {
        self.cost += other.cost;
        self.tokens.input += other.tokens.input;
        self.tokens.output += other.tokens.output;
        self.tokens.reasoning += other.tokens.reasoning;
        self.tokens.cache.read += other.tokens.cache.read;
        self.tokens.cache.write += other.tokens.cache.write;
    }
}

type ByPersona = BTreeMap<String, UsageTotals>;

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct Contribution {
    pub subtree: UsageTotals,
    pub by_persona: ByPersona,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct Usage {
    pub own: UsageTotals,
    pub subtree: UsageTotals,
    pub by_persona: ByPersona,
    pub children: BTreeMap<String, Contribution>,
}

fn merge(into: &mut ByPersona, from: &ByPersona) {
    for (persona, totals) in from {
        into.entry(persona.clone()).or_default().add(totals);
    }
}

fn step_tokens(parts: &[Value]) -> Tokens {
    let mut totals = UsageTotals::default();
    for part in parts {
        if part.get("type").and_then(Value::as_str) != Some("step-finish") {
            continue;
        }
        let tokens = part
            .get("tokens")
            .cloned()
            .and_then(|tokens| serde_json::from_value::<Tokens>(tokens).ok())
            .unwrap_or_default();
        totals.add(&UsageTotals { cost: 0.0, tokens });
    }
    totals.tokens
}

fn turn_totals(message: &Value) -> Option<(String, UsageTotals)> {
    let info = message.get("info")?;
    if info.get("role").and_then(Value::as_str) != Some("assistant") {
        return None;
    }
    let agent = info
        .get("agent")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let parts = message
        .get("parts")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default();
    let totals = UsageTotals {
        cost: info.get("cost").and_then(Value::as_f64).unwrap_or(0.0),
        tokens: step_tokens(parts),
    };
    Some((agent, totals))
}

fn own_usage(state: &AppState, directory: &str, session_id: &str) -> (UsageTotals, ByPersona) {
    let mut own = UsageTotals::default();
    let mut by_persona = ByPersona::new();
    for message in crate::session::assemble_messages(state, directory, session_id) {
        if let Some((agent, totals)) = turn_totals(&message) {
            own.add(&totals);
            by_persona.entry(agent).or_default().add(&totals);
        }
    }
    (own, by_persona)
}

fn settled(mut usage: Usage, own: UsageTotals, own_by_persona: ByPersona) -> Usage {
    let mut subtree = own;
    let mut by_persona = own_by_persona;
    for child in usage.children.values() {
        subtree.add(&child.subtree);
        merge(&mut by_persona, &child.by_persona);
    }
    usage.own = own;
    usage.subtree = subtree;
    usage.by_persona = by_persona;
    usage
}

fn stored(record: &Value) -> Usage {
    record
        .get(USAGE_FIELD)
        .cloned()
        .and_then(|usage| serde_json::from_value(usage).ok())
        .unwrap_or_default()
}

fn store(state: &AppState, directory: &str, session_id: &str, usage: &Usage) {
    let Ok(value) = serde_json::to_value(usage) else {
        return;
    };
    crate::session::modify_session(state, directory, session_id, &mut |record| {
        let Some(fields) = record.as_object_mut() else {
            return false;
        };
        fields.insert(String::from(USAGE_FIELD), value.clone());
        true
    });
}

fn settle_one(
    state: &AppState,
    directory: &str,
    session_id: &str,
    child: Option<(String, Contribution)>,
) -> Option<(Option<String>, Contribution)> {
    let record = crate::session::session_record(state, directory, session_id)?;
    let mut usage = stored(&record);
    if let Some((child_id, contribution)) = child {
        usage.children.insert(child_id, contribution);
    }
    let (own, own_by_persona) = own_usage(state, directory, session_id);
    let usage = settled(usage, own, own_by_persona);
    store(state, directory, session_id, &usage);
    let parent = record
        .get("parentId")
        .and_then(Value::as_str)
        .filter(|parent| !parent.is_empty() && *parent != session_id)
        .map(str::to_string);
    let contribution = Contribution {
        subtree: usage.subtree,
        by_persona: usage.by_persona,
    };
    Some((parent, contribution))
}

pub(crate) fn roll_up(state: &AppState, directory: &str, session_id: &str) {
    let _settling = SETTLING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let mut current = session_id.to_string();
    let mut child: Option<(String, Contribution)> = None;
    for _ in 0..MAX_ANCESTORS {
        let Some((parent, contribution)) = settle_one(state, directory, &current, child.take())
        else {
            return;
        };
        let Some(parent) = parent else {
            return;
        };
        child = Some((current, contribution));
        current = parent;
    }
}

pub(crate) async fn settle(state: &AppState, directory: &str, session_id: &str) {
    let state = state.clone();
    let directory = directory.to_string();
    let session_id = session_id.to_string();
    let rolled = tokio::task::spawn_blocking(move || {
        roll_up(&state, &directory, &session_id);
    })
    .await;
    if rolled.is_err() {
        tracing::warn!("the usage roll-up did not finish");
    }
}

#[cfg(test)]
#[path = "run_usage_tests.rs"]
mod tests;
