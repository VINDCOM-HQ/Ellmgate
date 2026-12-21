use ellmgate_engine_api::harness::{
    HarnessTriggerAction, HarnessTriggerEvent, HarnessTriggerOutcome,
};
use serde_json::{Value, json};

use super::harness::{check_labels, trigger_ran};
use crate::harness_triggers::label;

const RESULT_ID: &str = "tr_01ka2czh01001g000000000000";

fn asked(kind: &str, name: &str, event: &str) -> Value {
    let text = if kind == label::SCRIPT_KIND {
        label::text(name, event)
    } else {
        label::delegated_text(name, event)
    };
    json!({
        "id": "ap_1",
        "sessionId": "sn_1",
        "harnessCheck": text,
        "harnessCheckSource": { "kind": kind, "name": name, "event": event },
    })
}

#[test]
fn a_check_script_ask_carries_the_script_and_event() {
    let labels = check_labels(&asked(label::SCRIPT_KIND, "run-tests", "before_finish"));
    let script = labels.script.expect("the script label");
    assert_eq!(script.script, "run-tests");
    assert_eq!(script.event, HarnessTriggerEvent::BeforeFinish);
    assert_eq!(labels.sub_agent, None);
}

#[test]
fn a_reviewer_ask_carries_the_persona_and_event() {
    let labels = check_labels(&asked(label::SUB_AGENT_KIND, "code-review", "file_changed"));
    let reviewer = labels.sub_agent.expect("the reviewer label");
    assert_eq!(reviewer.persona, "code-review");
    assert_eq!(reviewer.event, HarnessTriggerEvent::FileChanged);
    assert_eq!(labels.script, None);
}

#[test]
fn every_trigger_event_round_trips_through_the_label() {
    for event in HarnessTriggerEvent::ALL {
        let labels = check_labels(&asked(label::SCRIPT_KIND, "lint", event.as_str()));
        assert_eq!(labels.script.map(|found| found.event), Some(event));
    }
}

#[test]
fn a_script_name_with_backticks_keeps_its_name() {
    let labels = check_labels(&asked(label::SCRIPT_KIND, "a` after `b", "before_finish"));
    assert_eq!(
        labels.script.map(|found| found.script),
        Some(String::from("a` after `b"))
    );
}

#[test]
fn an_ask_outside_a_harness_check_has_no_check_labels() {
    let labels = check_labels(&json!({ "id": "ap_1", "sessionId": "sn_1" }));
    assert_eq!(labels.script, None);
    assert_eq!(labels.sub_agent, None);
}

#[test]
fn a_label_the_engine_did_not_write_is_left_out() {
    for source in [
        json!({ "kind": "script", "name": "", "event": "before_finish" }),
        json!({ "kind": "script", "name": "lint", "event": "on_save" }),
        json!({ "kind": "other", "name": "lint", "event": "before_finish" }),
        json!({ "kind": "script", "event": "before_finish" }),
        json!("Harness check `lint` after `before_finish`"),
    ] {
        let labels = check_labels(&json!({ "harnessCheckSource": source }));
        assert_eq!(labels.script, None, "{source}");
        assert_eq!(labels.sub_agent, None, "{source}");
    }
    let text_only = json!({ "harnessCheck": label::text("lint", "before_finish") });
    assert_eq!(
        check_labels(&text_only),
        super::harness::CheckLabels::default()
    );
}

fn ran(extra: Value) -> Value {
    let mut base = json!({
        "resultId": RESULT_ID,
        "sessionId": "sn_01jcz8k3m5n6p7q8r9s0t00001",
        "event": "check_failed",
        "action": "run_script",
        "name": "run-tests",
        "outcome": "failed",
        "depth": 1,
        "exitCode": 2,
    });
    if let (Value::Object(map), Value::Object(more)) = (&mut base, extra) {
        map.extend(more);
    }
    base
}

#[test]
fn a_failed_check_reports_its_exit_code_and_nothing_internal() {
    let event = trigger_ran(&ran(json!({}))).expect("the result maps");
    assert_eq!(event.session_id, "sn_01jcz8k3m5n6p7q8r9s0t00001");
    assert_eq!(event.result_id, RESULT_ID);
    assert_eq!(event.event, HarnessTriggerEvent::CheckFailed);
    assert_eq!(event.action, HarnessTriggerAction::RunScript);
    assert_eq!(event.name, "run-tests");
    assert_eq!(event.outcome, HarnessTriggerOutcome::Failed);
    assert_eq!(event.exit_code, Some(2));
    assert_eq!(event.child_session_id, None);
    assert_eq!(event.root_session_id, None);
    let wire = serde_json::to_value(&event).expect("serialises");
    assert!(wire.get("depth").is_none());
}

#[test]
fn a_delegated_check_names_the_reviewer_session() {
    let event = trigger_ran(&ran(json!({
        "event": "file_changed",
        "action": "delegate_check",
        "name": "code-review",
        "outcome": "delegated",
        "exitCode": null,
        "childSessionId": "sn_01jcz8k3m5n6p7q8r9s0t00002",
    })))
    .expect("the result maps");
    assert_eq!(event.action, HarnessTriggerAction::DelegateCheck);
    assert_eq!(event.outcome, HarnessTriggerOutcome::Delegated);
    assert_eq!(
        event.child_session_id.as_deref(),
        Some("sn_01jcz8k3m5n6p7q8r9s0t00002")
    );
    assert_eq!(event.exit_code, None);
}

#[test]
fn every_outcome_the_engine_writes_is_a_public_outcome() {
    let codes = [
        ("passed", HarnessTriggerOutcome::Passed),
        ("delegated", HarnessTriggerOutcome::Delegated),
        ("reminded", HarnessTriggerOutcome::Reminded),
        ("rejected", HarnessTriggerOutcome::Rejected),
        ("denied", HarnessTriggerOutcome::Denied),
        ("stopped", HarnessTriggerOutcome::Stopped),
        ("not_run", HarnessTriggerOutcome::NotRun),
        ("limit", HarnessTriggerOutcome::Limit),
        ("unknown_script", HarnessTriggerOutcome::UnknownScript),
        ("digest_mismatch", HarnessTriggerOutcome::DigestMismatch),
        ("stage_failed", HarnessTriggerOutcome::StageFailed),
        ("unsupported_shell", HarnessTriggerOutcome::UnsupportedShell),
        (
            "delegation_refused",
            HarnessTriggerOutcome::DelegationRefused,
        ),
    ];
    for (code, outcome) in codes {
        let event = trigger_ran(&ran(json!({ "outcome": code }))).expect(code);
        assert_eq!(event.outcome, outcome, "{code}");
        assert_eq!(event.exit_code, None, "{code}");
    }
    let unknown = trigger_ran(&ran(json!({ "outcome": "exploded" }))).expect("maps");
    assert_eq!(unknown.outcome, HarnessTriggerOutcome::NotRun);
}

#[test]
fn a_result_without_its_fields_is_not_published() {
    for missing in ["resultId", "sessionId", "event", "action", "name"] {
        let mut properties = ran(json!({}));
        if let Some(map) = properties.as_object_mut() {
            map.remove(missing);
        }
        assert!(trigger_ran(&properties).is_none(), "{missing}");
    }
    assert!(trigger_ran(&ran(json!({ "event": "on_save" }))).is_none());
    assert!(trigger_ran(&ran(json!({ "action": "run_code" }))).is_none());
    assert!(trigger_ran(&ran(json!({ "name": "" }))).is_none());
    for malformed in ["", "tr_short", "sn_01jcz8k3m5n6p7q8r9s0t00001"] {
        assert!(
            trigger_ran(&ran(json!({ "resultId": malformed }))).is_none(),
            "{malformed}"
        );
    }
}
