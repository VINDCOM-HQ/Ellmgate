use serde_json::{Value, json};

use super::resources::{approval, question};

fn asked(extra: Value) -> Value {
    let mut base = json!({
        "id": "qn_1",
        "sessionId": "sn_child",
        "questions": [{ "question": "Which folder?", "header": "Folder", "options": [] }],
    });
    if let (Value::Object(map), Value::Object(more)) = (&mut base, extra) {
        map.extend(more);
    }
    base
}

fn approval_info(extra: Value) -> Value {
    let mut base = json!({
        "id": "ap_1",
        "sessionId": "sn_child",
        "permission": "bash",
        "patterns": ["git log"],
        "metadata": { "mcp": false, "severity": "normal", "sessionApproval": false },
        "always": [],
        "allowForSession": false,
    });
    if let (Value::Object(map), Value::Object(more)) = (&mut base, extra) {
        map.extend(more);
    }
    base
}

#[test]
fn a_sub_agent_question_carries_its_root_session_and_agent() {
    let prompt = question(&asked(
        json!({ "rootSessionId": "sn_root", "agent": "explore" }),
    ));
    assert_eq!(prompt.session_id, "sn_child");
    assert_eq!(prompt.root_session_id.as_deref(), Some("sn_root"));
    assert_eq!(prompt.agent.as_deref(), Some("explore"));
}

#[test]
fn a_question_from_the_open_session_has_no_sub_agent_labels() {
    let prompt = question(&asked(json!({})));
    assert_eq!(prompt.root_session_id, None);
    assert_eq!(prompt.agent, None);
    let wire = serde_json::to_value(&prompt).expect("the prompt serialises");
    assert!(wire.get("rootSessionId").is_none());
    assert!(wire.get("agent").is_none());
}

#[test]
fn a_sub_agent_approval_carries_its_root_session_and_agent() {
    let request = approval(&approval_info(
        json!({ "rootSessionId": "sn_root", "agent": "explore" }),
    ));
    assert_eq!(request.session_id, "sn_child");
    assert_eq!(request.root_session_id.as_deref(), Some("sn_root"));
    assert_eq!(request.agent.as_deref(), Some("explore"));
}

#[test]
fn an_approval_from_the_open_session_has_no_sub_agent_labels() {
    let request = approval(&approval_info(json!({})));
    assert_eq!(request.root_session_id, None);
    assert_eq!(request.agent, None);
    let wire = serde_json::to_value(&request).expect("the approval serialises");
    assert!(wire.get("rootSessionId").is_none());
    assert!(wire.get("agent").is_none());
}

#[test]
fn empty_or_non_text_labels_are_left_out() {
    let blank = question(&asked(json!({ "rootSessionId": "", "agent": 7 })));
    assert_eq!(blank.root_session_id, None);
    assert_eq!(blank.agent, None);
    let blank = approval(&approval_info(
        json!({ "rootSessionId": null, "agent": "" }),
    ));
    assert_eq!(blank.root_session_id, None);
    assert_eq!(blank.agent, None);
}

#[test]
fn a_check_script_approval_carries_the_check_label() {
    let request = approval(&approval_info(json!({
        "harnessCheck": crate::harness_triggers::label::text("run-tests", "before_finish"),
        "harnessCheckSource": { "kind": "script", "name": "run-tests", "event": "before_finish" },
        "harnessScript": "build@3:run-tests:abc",
    })));
    let check = request.harness_check.clone().expect("the check label");
    assert_eq!(check.script, "run-tests");
    assert_eq!(request.harness_check_sub_agent, None);
    let wire = serde_json::to_value(&request).expect("the approval serialises");
    assert_eq!(
        wire["harnessCheck"],
        json!({ "script": "run-tests", "event": "before_finish" })
    );
    assert!(wire.get("harnessScript").is_none());
}

#[test]
fn a_reviewer_approval_inside_a_probe_carries_every_label() {
    let request = approval(&approval_info(json!({
        "rootSessionId": "sn_root",
        "agent": "code-review",
        "probe": { "loopId": "lp_1", "index": 2 },
        "harnessCheck": crate::harness_triggers::label::delegated_text("code-review", "file_changed"),
        "harnessCheckSource": { "kind": "subAgent", "name": "code-review", "event": "file_changed" },
    })));
    assert_eq!(request.probe.map(|probe| probe.index), Some(2));
    let reviewer = request.harness_check_sub_agent.expect("the reviewer label");
    assert_eq!(reviewer.persona, "code-review");
    assert_eq!(request.harness_check, None);
}

#[test]
fn a_question_carries_the_probe_and_reviewer_labels() {
    let prompt = question(&asked(json!({
        "rootSessionId": "sn_root",
        "agent": "code-review",
        "probe": { "loopId": "lp_1", "index": 0 },
        "harnessCheck": crate::harness_triggers::label::delegated_text("code-review", "before_finish"),
        "harnessCheckSource": { "kind": "subAgent", "name": "code-review", "event": "before_finish" },
    })));
    let probe = prompt.probe.expect("the probe label");
    assert_eq!((probe.loop_id.as_str(), probe.index), ("lp_1", 0));
    assert_eq!(
        prompt.harness_check_sub_agent.map(|label| label.persona),
        Some(String::from("code-review"))
    );
    let plain = question(&asked(json!({})));
    let wire = serde_json::to_value(&plain).expect("the prompt serialises");
    for key in ["probe", "harnessCheck", "harnessCheckSubAgent"] {
        assert!(wire.get(key).is_none(), "{key}");
    }
}
