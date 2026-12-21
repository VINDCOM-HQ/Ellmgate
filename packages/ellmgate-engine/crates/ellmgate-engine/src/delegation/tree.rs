use std::sync::Arc;

use serde_json::Value;

use super::*;

pub(crate) fn redelegate(
    state: &AppState,
    directory: &str,
    child_session_id: &str,
    agent: &str,
    recomputed: &Value,
) -> anyhow::Result<()> {
    let key_dir = seal::key_dir(&state.storage);
    let floor = freshness_floor(child_session_id);
    let mut tampered = false;
    let mut committed: Option<Value> = None;
    let written =
        crate::session::modify_session(state, directory, child_session_id, &mut |record| {
            if !seal::intact(&key_dir, record) || generation_of(record) < floor {
                tampered = true;
                return false;
            }
            let delegation = delegation_record(agent, Some(record), None);
            let permission = narrowed(record.get("permission").unwrap_or(&Value::Null), recomputed);
            let Some(fields) = record.as_object_mut() else {
                return false;
            };
            fields.insert(String::from(RECORD_FIELD), delegation);
            fields.insert(String::from("permission"), permission);
            *record = seal::seal(&key_dir, record.take());
            committed = Some(record.clone());
            true
        });
    if written.is_some()
        && let Some(record) = &committed
    {
        note_fresh_since(record, floor);
    }
    if tampered {
        return Err(refuse(
            directory,
            child_session_id,
            INTEGRITY_PERMISSION,
            integrity_message(),
        ));
    }
    written
        .map(|_| ())
        .ok_or_else(|| anyhow::anyhow!("the sub-agent session could not be updated"))
}

pub(crate) fn note_root_turn(root_session_id: &str, agent: &str) {
    let mut trees = locked(&TREES);
    let entry = trees
        .entry(root_session_id.to_string())
        .or_insert_with(|| (0, agent.to_string()));
    if entry.1 != agent {
        let epoch = TREE_EPOCH.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
        *entry = (epoch, agent.to_string());
    }
}

pub(crate) fn tree_state(root_session_id: &str) -> Option<(u64, String)> {
    locked(&TREES).get(root_session_id).cloned()
}

pub(crate) struct TreeWatch {
    pub generation: u64,
}

impl TreeWatch {
    pub(crate) fn start() -> Self {
        Self {
            generation: TREE_EPOCH.load(std::sync::atomic::Ordering::SeqCst),
        }
    }
}

pub(crate) fn refresh(
    state: &AppState,
    directory: &str,
    session_id: &str,
    agent: &str,
    watch: &mut TreeWatch,
) -> bool {
    let root = approval_session(session_id);
    if root == session_id {
        return false;
    }
    let Some((generation, root_agent)) = tree_state(&root) else {
        return false;
    };
    if generation <= watch.generation {
        return false;
    }
    watch.generation = generation;
    let governed = lineage_checked(state, directory, session_id);
    let direct_child = governed
        .lineage
        .ancestors
        .first()
        .is_some_and(|parent| parent.id == root);
    if direct_child {
        let child_rules = crate::agent::agent_get(directory, agent)
            .and_then(|value| value.get("permission").and_then(Value::as_array).cloned())
            .unwrap_or_default();
        let read_only = delegations_read_only(directory, &root_agent);
        let restrictions = child_restrictions(&child_rules, read_only);
        if redelegate(state, directory, session_id, &root_agent, &restrictions).is_err() {
            stop_unrefreshed(directory, session_id);
            return true;
        }
    }
    govern(state, directory, session_id, agent);
    true
}

fn stop_unrefreshed(directory: &str, session_id: &str) {
    audit_refusal(
        directory,
        session_id,
        REFRESH_PERMISSION,
        &refresh_message(),
    );
    if let Some(scope) = scopes().get_mut(session_id) {
        let mut layers = scope.ceilings.to_vec();
        layers.extend(read_only_ceiling().iter().cloned());
        scope.ceilings = Arc::from(layers);
    }
    crate::abort::trigger(session_id);
}

pub(crate) fn refresh_message() -> String {
    String::from(
        "This sub-agent could not take on its root session's new mode, so it was stopped and is read-only until it is resumed.",
    )
}

fn generation_of(record: &Value) -> u64 {
    record
        .get(RECORD_FIELD)
        .and_then(|delegation| delegation.get(GENERATION_FIELD))
        .and_then(Value::as_u64)
        .unwrap_or(0)
}

pub(crate) fn freshness_floor(session_id: &str) -> u64 {
    locked(&FRESHEST).get(session_id).copied().unwrap_or(0)
}

fn note_fresh_since(record: &Value, floor: u64) -> bool {
    let Some(id) = record.get("id").and_then(Value::as_str) else {
        return true;
    };
    let generation = generation_of(record);
    if generation < floor {
        return false;
    }
    let mut freshest = locked(&FRESHEST);
    let known = freshest.entry(id.to_string()).or_insert(0);
    *known = (*known).max(generation);
    true
}

#[cfg(test)]
pub(crate) fn sealed(state: &AppState, record: &Value) -> bool {
    let floor = record
        .get("id")
        .and_then(Value::as_str)
        .map_or(0, freshness_floor);
    sealed_since(state, record, floor)
}

pub(crate) fn sealed_since(state: &AppState, record: &Value, floor: u64) -> bool {
    let intact = seal::intact(&seal::key_dir(&state.storage), record);
    intact && (record.get(RECORD_FIELD).is_none() || note_fresh_since(record, floor))
}

pub(crate) fn read_fresh(
    state: &AppState,
    directory: &str,
    session_id: &str,
) -> Option<(Value, u64)> {
    let floor = freshness_floor(session_id);
    crate::session::session_record(state, directory, session_id).map(|record| (record, floor))
}
