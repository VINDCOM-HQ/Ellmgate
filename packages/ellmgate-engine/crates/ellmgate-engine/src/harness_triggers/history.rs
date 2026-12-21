use std::collections::{HashMap, HashSet};

use serde_json::{Map, Value, json};

use super::action::ActionResult;
use super::feedback::ran_payload;
use crate::id_mint::{EidKind, mint_string};

pub(crate) const FIELD: &str = "harnessTriggers";
const AFTER: &str = "after";
const RESULTS: &str = "results";
const CREATED_AT: &str = "createdAt";
const RESULT_ID: &str = "resultId";
const CHILD_SESSION: &str = "childSessionId";

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Stored {
    pub(crate) properties: Value,
    pub(crate) created_ms: u64,
    pub(crate) after: Option<String>,
}

impl Stored {
    pub(crate) fn result_id(&self) -> Option<&str> {
        self.properties.get(RESULT_ID).and_then(Value::as_str)
    }
}

fn entry(session_id: &str, result: &ActionResult) -> Value {
    let mut properties = ran_payload(session_id, result);
    if let Value::Object(fields) = &mut properties {
        fields.insert(String::from(CREATED_AT), json!(result.finished_ms));
    }
    properties
}

pub(crate) fn record(after: &str, session_id: &str, results: &[ActionResult]) -> Value {
    let results: Vec<Value> = results
        .iter()
        .map(|result| entry(session_id, result))
        .collect();
    json!({ (AFTER): after, (RESULTS): results })
}

pub(crate) fn held_now(after: &str, session_id: &str, result: &ActionResult) -> Stored {
    Stored {
        properties: entry(session_id, result),
        created_ms: result.finished_ms,
        after: Some(after.to_string()),
    }
}

fn with_session(properties: &Value, session_id: &str) -> Value {
    match properties {
        Value::Object(fields) => {
            let mut fields = fields.clone();
            fields.insert(String::from("sessionId"), json!(session_id));
            Value::Object(fields)
        }
        other => other.clone(),
    }
}

fn read_message(info: &Value, known: &HashSet<&str>) -> Vec<Stored> {
    let Some(found) = info.get(FIELD) else {
        return Vec::new();
    };
    let session_id = info
        .get("sessionId")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let message_ms = info
        .pointer("/time/created")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let after = found
        .get(AFTER)
        .and_then(Value::as_str)
        .filter(|id| known.contains(id))
        .map(str::to_string);
    found
        .get(RESULTS)
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|properties| Stored {
            properties: with_session(properties, session_id),
            created_ms: properties
                .get(CREATED_AT)
                .and_then(Value::as_u64)
                .unwrap_or(message_ms),
            after: after.clone(),
        })
        .collect()
}

pub(crate) fn from_infos(infos: &[Value]) -> Vec<Stored> {
    let known: HashSet<&str> = infos
        .iter()
        .filter_map(|info| info.get("id").and_then(Value::as_str))
        .collect();
    infos
        .iter()
        .flat_map(|info| read_message(info, &known))
        .collect()
}

#[cfg(test)]
pub(crate) fn stored(transcript: &[Value]) -> Vec<Stored> {
    let infos: Vec<Value> = transcript
        .iter()
        .filter_map(|message| message.get("info").cloned())
        .collect();
    from_infos(&infos)
}

fn forked_result(result: &Value) -> Value {
    let Value::Object(fields) = result else {
        return result.clone();
    };
    let mut fields: Map<String, Value> = fields.clone();
    fields.remove(CHILD_SESSION);
    fields.insert(
        String::from(RESULT_ID),
        json!(mint_string(EidKind::TriggerResult)),
    );
    Value::Object(fields)
}

pub(crate) fn forked(record: &Value, copied_ids: &HashMap<String, String>) -> Value {
    let Value::Object(fields) = record else {
        return record.clone();
    };
    let mut fields = fields.clone();
    match fields
        .get(AFTER)
        .and_then(Value::as_str)
        .and_then(|after| copied_ids.get(after))
    {
        Some(copied) => {
            fields.insert(String::from(AFTER), json!(copied));
        }
        None => {
            fields.remove(AFTER);
        }
    }
    if let Some(Value::Array(results)) = fields.get(RESULTS) {
        let copied: Vec<Value> = results.iter().map(forked_result).collect();
        fields.insert(String::from(RESULTS), Value::Array(copied));
    }
    Value::Object(fields)
}

#[cfg(test)]
pub(crate) struct ScriptRun {
    pub(crate) record: Value,
    pub(crate) result_id: String,
    pub(crate) held: Stored,
}

#[cfg(test)]
pub(crate) fn script_run(
    after: &str,
    session_id: &str,
    script: &str,
    exit: Option<i32>,
    finished_ms: u64,
) -> ScriptRun {
    use super::action::{ActionKind, ActionOutcome};
    use super::events::TriggerEvent;
    let outcome = exit.map_or(ActionOutcome::Passed, |exit| ActionOutcome::Failed { exit });
    let result = ActionResult {
        id: mint_string(EidKind::TriggerResult),
        event: TriggerEvent::BeforeFinish,
        kind: ActionKind::Script,
        name: script.to_string(),
        index: 0,
        outcome,
        detail: String::from("SECRET-OUTPUT"),
        finished_ms,
    };
    ScriptRun {
        record: record(after, session_id, std::slice::from_ref(&result)),
        result_id: result.id.clone(),
        held: held_now(after, session_id, &result),
    }
}
