use ellmgate_engine_api::harness::HarnessTriggerRanEvent;

use super::trigger::{Tone, TriggerNote};

fn ran(mut value: serde_json::Value) -> HarnessTriggerRanEvent {
    value["resultId"] = serde_json::json!("tr_1");
    serde_json::from_value(value).expect("event")
}

#[test]
fn a_failed_check_shows_its_exit_code_and_event() {
    let note = TriggerNote::from_event(
        &ran(serde_json::json!({
            "sessionId": "s", "event": "before_finish", "action": "run_script",
            "name": "lint", "outcome": "failed", "exitCode": 2
        })),
        false,
    );
    assert_eq!(
        note.text,
        "✖ Check `lint` failed (exit 2) · before finishing"
    );
    assert_eq!(note.tone, Tone::Failed);
}

#[test]
fn a_passed_check_and_a_delegated_reviewer_read_plainly() {
    let passed = TriggerNote::from_event(
        &ran(serde_json::json!({
            "sessionId": "s", "event": "file_changed", "action": "run_script",
            "name": "test", "outcome": "passed"
        })),
        false,
    );
    assert_eq!(passed.text, "✔ Check `test` passed · after a file changed");
    let delegated = TriggerNote::from_event(
        &ran(serde_json::json!({
            "sessionId": "s", "event": "subagent_finished", "action": "delegate_check",
            "name": "code-review", "outcome": "delegated", "childSessionId": "c"
        })),
        true,
    );
    assert_eq!(
        delegated.text,
        "→ Reviewer `code-review` started a reviewer sub-agent · after a sub-agent finished · in a sub-agent"
    );
}

#[test]
fn every_refusal_outcome_is_a_warning() {
    for outcome in [
        "rejected",
        "denied",
        "stopped",
        "not_run",
        "limit",
        "unknown_script",
        "digest_mismatch",
        "stage_failed",
        "unsupported_shell",
        "delegation_refused",
    ] {
        let note = TriggerNote::from_event(
            &ran(serde_json::json!({
                "sessionId": "s", "event": "check_failed", "action": "remind",
                "name": "reminder", "outcome": outcome
            })),
            false,
        );
        assert_eq!(note.tone, Tone::Warning, "{outcome}");
        assert!(note.text.starts_with("! Reminder "), "{}", note.text);
    }
}

#[test]
fn a_hostile_name_never_carries_control_text() {
    let note = TriggerNote::from_event(
        &ran(serde_json::json!({
            "sessionId": "s", "event": "before_finish", "action": "run_script",
            "name": "\u{1b}]0;evil\u{7}lint", "outcome": "passed"
        })),
        false,
    );
    assert_eq!(note.text, "✔ Check `lint` passed · before finishing");
}
