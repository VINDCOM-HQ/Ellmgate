use serde_json::{Value, json};

use super::trigger_result::trigger_result;
use crate::harness_triggers::history::Stored;

const RESULT_ID: &str = "tr_01ka2czh01001g000000000000";

const ALLOWED: [&str; 11] = [
    "resultId",
    "sessionId",
    "rootSessionId",
    "event",
    "action",
    "name",
    "outcome",
    "exitCode",
    "childSessionId",
    "createdAt",
    "messageId",
];

fn stored(properties: Value, after: Option<&str>) -> Stored {
    Stored {
        properties,
        created_ms: 1_700_000_000_123,
        after: after.map(str::to_string),
    }
}

fn mapped(found: &Stored, conversation: &str) -> Value {
    trigger_result(found, conversation)
        .map(|result| serde_json::to_value(result).unwrap_or_default())
        .unwrap_or_default()
}

#[test]
fn a_result_in_the_conversation_maps_with_its_time_and_message() {
    let found = stored(
        json!({
            "resultId": RESULT_ID,
            "sessionId": "sn_root",
            "event": "before_finish",
            "action": "run_script",
            "name": "lint",
            "outcome": "failed",
            "depth": 1,
            "exitCode": 2,
            "detail": "error output",
            "text": "reminder text",
        }),
        Some("msg_after"),
    );
    let value = mapped(&found, "sn_root");
    assert_eq!(
        value,
        json!({
            "resultId": RESULT_ID,
            "sessionId": "sn_root",
            "event": "before_finish",
            "action": "run_script",
            "name": "lint",
            "outcome": "failed",
            "exitCode": 2,
            "createdAt": "2023-11-14T22:13:20.123Z",
            "messageId": "msg_after",
        })
    );
}

#[test]
fn a_result_in_a_sub_agent_names_the_conversation_root() {
    let found = stored(
        json!({
            "resultId": RESULT_ID,
            "sessionId": "sn_child",
            "event": "file_changed",
            "action": "delegate_check",
            "name": "code-review",
            "outcome": "delegated",
            "childSessionId": "sn_reviewer",
        }),
        None,
    );
    let value = mapped(&found, "sn_root");
    assert_eq!(value["rootSessionId"], "sn_root");
    assert_eq!(value["childSessionId"], "sn_reviewer");
    assert!(value.get("messageId").is_none(), "{value}");
    let keys: Vec<&String> = value
        .as_object()
        .map(|map| map.keys().collect())
        .unwrap_or_default();
    assert!(
        keys.iter().all(|key| ALLOWED.contains(&key.as_str())),
        "{value}"
    );
}

#[test]
fn a_result_the_public_event_cannot_carry_is_left_out() {
    let found = stored(json!({ "sessionId": "sn_root", "name": "lint" }), None);
    assert!(trigger_result(&found, "sn_root").is_none());
}
