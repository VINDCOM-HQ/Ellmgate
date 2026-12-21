use ellmgate_engine_api::approval::{ApprovalRequest, QuestionPrompt};

use super::labels::RequestOrigin;

fn approval(extra: serde_json::Value) -> ApprovalRequest {
    let mut value = serde_json::json!({
        "id": "ap_1",
        "sessionId": "child",
        "permission": "bash",
        "patterns": ["npm run lint"],
        "metadata": { "mcp": false, "severity": "normal", "sessionApproval": false },
        "alwaysPatterns": [],
        "allowForSession": false
    });
    if let (Some(base), Some(more)) = (value.as_object_mut(), extra.as_object()) {
        base.extend(more.clone());
    }
    serde_json::from_value(value).expect("approval")
}

#[test]
fn a_check_script_label_names_the_script_and_when_it_ran() {
    let request = approval(serde_json::json!({
        "harnessCheck": { "script": "lint", "event": "before_finish" }
    }));
    assert_eq!(
        RequestOrigin::of_approval(&request).labels(),
        vec![String::from("Harness check `lint` before finishing")]
    );
}

#[test]
fn a_reviewer_label_replaces_the_plain_sub_agent_label() {
    let request = approval(serde_json::json!({
        "agent": "code-review",
        "rootSessionId": "root",
        "harnessCheckSubAgent": { "persona": "code-review", "event": "file_changed" }
    }));
    assert_eq!(
        RequestOrigin::of_approval(&request).labels(),
        vec![String::from(
            "Sub-agent `code-review` started by a harness check after a file changed"
        )]
    );
}

#[test]
fn an_improvement_attempt_is_numbered_and_keeps_its_sub_agent_label() {
    let prompt: QuestionPrompt = serde_json::from_value(serde_json::json!({
        "id": "q1",
        "sessionId": "child",
        "agent": "build",
        "probe": { "loopId": "lp_1", "index": 2 },
        "items": []
    }))
    .expect("prompt");
    assert_eq!(
        RequestOrigin::of_question(&prompt).labels(),
        vec![
            String::from("Improvement attempt 2"),
            String::from("Asked by the build sub-agent")
        ]
    );
}

#[test]
fn hostile_names_are_stripped_of_control_text_and_backticks() {
    let request = approval(serde_json::json!({
        "harnessCheck": { "script": "li\u{1b}[31mnt`; rm", "event": "check_failed" }
    }));
    let labels = RequestOrigin::of_approval(&request).labels();
    assert_eq!(
        labels,
        vec![String::from(
            "Harness check `lint'; rm` after a check failed"
        )]
    );
    assert!(!labels[0].contains('\u{1b}'));
}

#[test]
fn a_plain_request_has_no_labels() {
    assert!(
        RequestOrigin::of_approval(&approval(serde_json::json!({})))
            .labels()
            .is_empty()
    );
}

#[test]
fn the_base_attempt_is_named_as_the_unchanged_first_run_not_as_attempt_zero() {
    let prompt: QuestionPrompt = serde_json::from_value(serde_json::json!({
        "id": "q1",
        "sessionId": "child",
        "probe": { "loopId": "lp_1", "index": 0 },
        "items": []
    }))
    .expect("prompt");
    assert_eq!(
        RequestOrigin::of_question(&prompt).labels(),
        vec![String::from("Improvement base attempt")]
    );
}

#[test]
fn the_card_and_the_label_share_one_attempt_name() {
    assert_eq!(super::labels::attempt_name(0), "base attempt");
    assert_eq!(super::labels::attempt_name(1), "attempt 1");
    assert_eq!(super::labels::attempt_name(3), "attempt 3");
}
