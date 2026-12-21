use std::collections::HashMap;

use serde_json::{Value, json};

use super::action::{ActionKind, ActionOutcome, ActionResult};
use super::events::TriggerEvent;
use super::history::{FIELD, forked, held_now, record, stored};
use crate::id_mint::{EidKind, mint_string};

fn result(kind: ActionKind, name: &str, outcome: ActionOutcome, detail: &str) -> ActionResult {
    ActionResult {
        id: mint_string(EidKind::TriggerResult),
        event: TriggerEvent::BeforeFinish,
        kind,
        name: name.to_string(),
        index: 0,
        outcome,
        detail: detail.to_string(),
        finished_ms: 0,
    }
}

fn finished_at(finished_ms: u64, found: ActionResult) -> ActionResult {
    ActionResult {
        finished_ms,
        ..found
    }
}

fn message(id: &str, session_id: &str, role: &str, created: u64, extra: Option<Value>) -> Value {
    let mut info = json!({
        "id": id,
        "sessionId": session_id,
        "role": role,
        "time": { "created": created },
    });
    if let Some(found) = extra {
        info[FIELD] = found;
    }
    json!({ "info": info, "parts": [] })
}

#[test]
fn the_record_keeps_the_public_facts_and_never_the_script_output() {
    let stored = record(
        "msg_after",
        "sn_one",
        &[
            result(
                ActionKind::Script,
                "lint",
                ActionOutcome::Failed { exit: 2 },
                "SECRET-OUTPUT error[E0308]",
            ),
            result(
                ActionKind::Remind,
                "reminder",
                ActionOutcome::Reminded,
                "SECRET-REMINDER run the tests",
            ),
            result(
                ActionKind::Delegate,
                "code-review",
                ActionOutcome::Delegated {
                    child: String::from("sn_child"),
                },
                "SECRET-REVIEW",
            ),
        ],
    );
    let text = stored.to_string();
    assert!(!text.contains("SECRET"), "{text}");
    assert_eq!(stored["after"], "msg_after");
    let results = stored["results"].as_array().cloned().unwrap_or_default();
    assert_eq!(results.len(), 3);
    assert_eq!(results[0]["name"], "lint");
    assert_eq!(results[0]["action"], "run_script");
    assert_eq!(results[0]["outcome"], "failed");
    assert_eq!(results[0]["exitCode"], 2);
    assert_eq!(results[1]["outcome"], "reminded");
    assert_eq!(results[2]["childSessionId"], "sn_child");
}

#[test]
fn each_stored_result_keeps_the_id_and_time_of_its_live_event() {
    let lint = finished_at(
        41,
        result(ActionKind::Script, "lint", ActionOutcome::Passed, ""),
    );
    let stored = record("msg_after", "sn_one", std::slice::from_ref(&lint));
    let live = super::feedback::ran_payload("sn_one", &lint);
    assert_eq!(stored["results"][0]["resultId"], lint.id.as_str());
    assert_eq!(live["resultId"], lint.id.as_str());
    assert!(live.get("createdAt").is_none(), "{live}");
    assert_eq!(stored["results"][0]["createdAt"], 41);
    assert!(
        ellmgate_eid::is_eid(&lint.id, EidKind::TriggerResult),
        "{}",
        lint.id
    );
}

#[test]
fn a_result_held_during_its_step_reads_like_the_stored_one() {
    let lint = finished_at(
        41,
        result(
            ActionKind::Script,
            "lint",
            ActionOutcome::Failed { exit: 3 },
            "SECRET-OUTPUT",
        ),
    );
    let held = held_now("msg_after", "sn_one", &lint);
    let transcript = vec![
        message("msg_after", "sn_one", "assistant", 10, None),
        message(
            "msg_u1",
            "sn_one",
            "user",
            50,
            Some(record("msg_after", "sn_one", std::slice::from_ref(&lint))),
        ),
    ];
    assert_eq!(stored(&transcript), vec![held.clone()]);
    assert_eq!(held.created_ms, 41);
    assert_eq!(held.after.as_deref(), Some("msg_after"));
    assert!(!held.properties.to_string().contains("SECRET"));
}

fn without_times(mut stored: Value) -> Value {
    if let Some(results) = stored.get_mut("results").and_then(Value::as_array_mut) {
        for entry in results.iter_mut().filter_map(Value::as_object_mut) {
            entry.remove("createdAt");
        }
    }
    stored
}

#[test]
fn stored_results_without_their_own_time_take_the_message_time_and_session() {
    let first = without_times(record(
        "msg_a1",
        "sn_elsewhere",
        &[result(
            ActionKind::Script,
            "lint",
            ActionOutcome::Passed,
            "",
        )],
    ));
    let second = without_times(record(
        "msg_gone",
        "sn_one",
        &[result(
            ActionKind::Script,
            "test",
            ActionOutcome::Failed { exit: 1 },
            "",
        )],
    ));
    let transcript = vec![
        message("msg_a1", "sn_one", "assistant", 10, None),
        message("msg_u1", "sn_one", "user", 11, Some(first)),
        message("msg_u2", "sn_one", "user", 12, None),
        message("msg_u3", "sn_one", "user", 13, Some(second)),
        message(
            "msg_u4",
            "sn_one",
            "user",
            14,
            Some(json!({ "results": 3 })),
        ),
    ];
    let found = stored(&transcript);
    assert_eq!(found.len(), 2);
    assert_eq!(found[0].properties["sessionId"], "sn_one");
    assert_eq!(found[0].properties["name"], "lint");
    assert_eq!(found[0].created_ms, 11);
    assert_eq!(found[0].after.as_deref(), Some("msg_a1"));
    assert_eq!(found[1].properties["name"], "test");
    assert_eq!(found[1].created_ms, 13);
    assert_eq!(found[1].after, None);
}

#[test]
fn a_transcript_without_trigger_records_has_no_results() {
    let transcript = vec![message("msg_a1", "sn_one", "assistant", 1, None)];
    assert!(stored(&transcript).is_empty());
}

fn fork_map() -> HashMap<String, String> {
    HashMap::from([
        (String::from("msg_old_after"), String::from("msg_new_after")),
        (String::from("msg_old_other"), String::from("msg_new_other")),
    ])
}

#[test]
fn a_forked_record_follows_the_copied_message_and_leaves_the_reviewer_behind() {
    let source = record(
        "msg_old_after",
        "sn_one",
        &[
            finished_at(
                7,
                result(ActionKind::Script, "lint", ActionOutcome::Passed, ""),
            ),
            result(
                ActionKind::Delegate,
                "code-review",
                ActionOutcome::Delegated {
                    child: String::from("sn_reviewer"),
                },
                "",
            ),
        ],
    );
    let copy = forked(&source, &fork_map());
    assert_eq!(copy["after"], "msg_new_after");
    let copied = copy["results"].as_array().cloned().unwrap_or_default();
    let originals = source["results"].as_array().cloned().unwrap_or_default();
    assert_eq!(copied.len(), 2);
    assert_eq!(copied[1]["outcome"], "delegated");
    assert!(copied[1].get("childSessionId").is_none(), "{copy}");
    for (old, new) in originals.iter().zip(&copied) {
        assert_eq!(old["name"], new["name"]);
        assert_eq!(old["createdAt"], new["createdAt"]);
        assert_ne!(old["resultId"], new["resultId"]);
        assert!(
            new["resultId"]
                .as_str()
                .is_some_and(|id| ellmgate_eid::is_eid(id, EidKind::TriggerResult)),
            "{new}"
        );
    }
}

#[test]
fn a_forked_record_whose_message_was_not_copied_points_nowhere() {
    let source = record(
        "msg_not_copied",
        "sn_one",
        &[result(
            ActionKind::Script,
            "lint",
            ActionOutcome::Passed,
            "",
        )],
    );
    let copy = forked(&source, &fork_map());
    assert!(copy.get("after").is_none(), "{copy}");
    assert_eq!(copy["results"][0]["name"], "lint");
}

#[test]
fn a_malformed_record_is_copied_unchanged() {
    let source = json!({ "results": 3 });
    assert_eq!(forked(&source, &fork_map()), source);
}
