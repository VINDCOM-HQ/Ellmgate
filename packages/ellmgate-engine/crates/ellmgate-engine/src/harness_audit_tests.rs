use serde_json::json;

use super::*;

#[test]
fn the_nine_actions_take_event_ids_2008_to_2016_in_order() {
    let ids: Vec<u64> = ACTIONS.into_iter().map(HarnessAction::event_id).collect();
    assert_eq!(ids, (2008..=2016).collect::<Vec<u64>>());
    for action in ACTIONS {
        assert_eq!(HarnessAction::from_name(action.name()), Some(action));
    }
    assert_eq!(HarnessAction::from_name("allowed"), None);
}

#[test]
fn only_the_enterprise_actions_need_full_detail() {
    let full: Vec<&str> = ACTIONS
        .into_iter()
        .filter(|action| action.needs_full_detail())
        .map(HarnessAction::name)
        .collect();
    assert_eq!(
        full,
        vec![
            "trigger_fired",
            "loop_candidate",
            "lesson_stored",
            "lesson_retired"
        ]
    );
}

#[test]
fn the_payload_carries_a_bounded_subject_and_a_reason_code_only() {
    let long = format!("check\n{}", "x".repeat(400));
    let payload = payload(
        "ses_1",
        HarnessAction::TriggerRefused,
        &long,
        "Digest mismatch: /etc/passwd",
        None,
        None,
    );
    let subject = payload["subject"].as_str().unwrap_or_default();
    assert_eq!(subject.chars().count(), 128);
    assert!(!subject.contains('\n'));
    assert_eq!(payload["outcome"], json!("other"));
    assert!(payload.get("index").is_none());
    assert!(payload.get("costUsd").is_none());
    let coded = super::payload(
        "ses_1",
        HarnessAction::TriggerRefused,
        "check",
        "digest_mismatch",
        Some(3),
        None,
    );
    assert_eq!(coded["outcome"], json!("digest_mismatch"));
    assert_eq!(coded["index"], json!(3));
    assert_eq!(coded["action"], json!("trigger_refused"));
}

#[test]
fn a_candidate_payload_can_carry_its_cost_and_tokens() {
    let usage = CandidateUsage {
        cost_usd: 0.0125,
        tokens: 900,
    };
    let payload = payload(
        "ses_1",
        HarnessAction::LoopCandidate,
        "build",
        "finished",
        Some(1),
        Some(usage),
    );
    assert_eq!(payload["costUsd"], json!(0.0125));
    assert_eq!(payload["tokens"], json!(900));
}

#[tokio::test]
async fn publish_puts_an_internal_harness_audit_event_on_the_bus() {
    let mut events = crate::event_hub::subscribe();
    publish(
        "/harness-audit-publish",
        "ses_publish",
        HarnessAction::LessonRefused,
        "build",
        "credential",
        None,
    );
    let notice = std::iter::from_fn(|| events.try_recv().ok())
        .find(|notice| notice.directory == "/harness-audit-publish")
        .unwrap_or_else(|| panic!("the audit feed sees the event"));
    assert_eq!(notice.kind, Some(EventKind::HarnessAudit));
    assert!(notice.frame.is_none());
    assert_eq!(
        notice.payload["properties"]["action"],
        json!("lesson_refused")
    );
    assert_eq!(notice.payload["properties"]["outcome"], json!("credential"));
}
