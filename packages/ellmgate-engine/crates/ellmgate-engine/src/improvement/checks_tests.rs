use serde_json::json;

use super::*;

fn notice(kind: Option<EventKind>, properties: serde_json::Value) -> Notice {
    Notice {
        directory: String::from("/ws"),
        kind,
        payload: json!({ "properties": properties }),
        frame: None,
    }
}

#[test]
fn trigger_results_are_read_as_passed_or_failed() {
    let ran = Some(EventKind::HarnessTriggerRan);
    assert_eq!(
        check_result(&notice(
            ran,
            json!({ "sessionId": "sn_1", "action": "run_script", "outcome": "passed" })
        )),
        Some((String::from("sn_1"), true))
    );
    assert_eq!(
        check_result(&notice(
            ran,
            json!({ "sessionId": "sn_1", "action": "run_script", "outcome": "failed", "exitCode": 1 })
        )),
        Some((String::from("sn_1"), false))
    );

    assert_eq!(
        check_result(&notice(
            Some(EventKind::TurnFinished),
            json!({ "sessionId": "sn_1" })
        )),
        None
    );
    assert_eq!(check_result(&notice(ran, json!({}))), None);
}

#[test]
fn the_counts_remember_the_last_result() {
    let mut counts = CheckCounts::default();
    counts.record(false);
    counts.record(true);
    assert_eq!(
        counts,
        CheckCounts {
            passed: 1,
            failed: 1,
            last_failed: false
        }
    );
}

#[test]
fn only_a_check_script_that_ran_counts_as_a_check() {
    let ran = Some(EventKind::HarnessTriggerRan);
    for properties in [
        json!({ "sessionId": "sn_1", "action": "delegate_check", "outcome": "delegated" }),
        json!({ "sessionId": "sn_1", "action": "remind", "outcome": "reminded" }),
        json!({ "sessionId": "sn_1", "action": "run_script", "outcome": "digest_mismatch" }),
        json!({ "sessionId": "sn_1", "action": "run_script", "outcome": "rejected" }),
        json!({ "sessionId": "sn_1", "action": "run_script", "outcome": "limit" }),
        json!({ "sessionId": "sn_1", "outcome": "passed" }),
    ] {
        assert_eq!(
            check_result(&notice(ran, properties.clone())),
            None,
            "{properties}"
        );
    }
}
