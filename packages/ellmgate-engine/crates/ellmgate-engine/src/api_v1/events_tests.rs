use std::collections::BTreeSet;

use ellmgate_engine_api::EngineEvent;
use serde_json::json;

use super::*;
use crate::event_kind::Visibility;

fn sample(kind: EventKind) -> Value {
    let session = json!({
        "id": "sn_01jcz8k3m5n6p7q8r9s0t00001",
        "projectId": "abc",
        "directory": "/work",
        "slug": "brave-otter",
        "title": "t",
        "version": "0.1.0",
        "time": { "created": 1, "updated": 2 },
    });
    match kind {
        EventKind::SessionOpened | EventKind::SessionChanged | EventKind::SessionRemoved => {
            json!({ "info": session })
        }
        EventKind::MessageChanged => json!({ "info": {
            "id": "mg_01jcz8k3m5n6p7q8r9s0t00001", "sessionId": "sn_1", "role": "user",
            "time": { "created": 1 }, "agent": "build", "model": { "providerId": "a", "modelId": "b" }
        } }),
        EventKind::MessageBlockChanged => json!({
            "part": { "id": "bk_1", "sessionId": "sn_1", "messageId": "mg_1", "type": "text", "text": "hi", "order": 3 },
            "delta": "hi"
        }),
        EventKind::ClientCommandRequested => json!({
            "target": "terminal_client",
            "command": { "kind": "append_prompt", "text": "x" }
        }),
        EventKind::ImprovementProgress => json!({
            "sessionId": "sn_01jcz8k3m5n6p7q8r9s0t00001",
            "loopId": "lp_1",
            "phase": "probing",
            "probes": [{ "index": 0, "sessionId": "sn_01jcz8k3m5n6p7q8r9s0t00002", "status": "running", "costUsd": 0.1 }],
            "costUsd": 0.1,
            "ceilingUsd": 2.0
        }),
        EventKind::SessionActivityChanged => {
            json!({ "sessionId": "sn_1", "status": { "type": "busy" } })
        }
        EventKind::HarnessTriggerRan => trigger_ran_properties(),
        EventKind::McpAuthorizationRequired => json!({
            "sessionId": "sn_1",
            "toolName": "jira__search",
            "serverName": "jira",
            "credentialMode": "per_user_oauth",
            "reason": "user_authorization_required"
        }),
        EventKind::WorktreeCreationFailed => json!({ "reason": "populate_failed" }),
        EventKind::SessionBudgetWarned => budget_properties(),
        EventKind::PolicyBlocked => policy_blocked_properties(),
        EventKind::TurnFailed => json!({
            "sessionId": "sn_1",
            "error": { "name": "TurnFailed", "data": { "message": "boom" } }
        }),
        _ => json!({}),
    }
}

fn policy_blocked_properties() -> Value {
    json!({
        "sessionId": "sn_1",
        "messageId": "mg_1",
        "hold": {
            "class": "file_delete",
            "at": 1_700_000_000_000u64,
            "reason": "policy_blocked",
            "acknowledgementRequired": false,
        },
    })
}

#[test]
fn a_policy_block_frames_with_its_hold_and_no_rule() {
    let framed = frame(
        EventKind::PolicyBlocked,
        Some(String::from("/work")),
        &policy_blocked_properties(),
    )
    .expect("the policy block frames");
    assert_eq!(framed.event, "session.policy_blocked");
    let Ok(Some(EngineEvent::SessionPolicyBlocked(event))) = framed.decode() else {
        panic!("the frame decodes as a policy block");
    };
    assert_eq!(event.session_id, "sn_1");
    assert_eq!(event.message_id.as_deref(), Some("mg_1"));
    assert_eq!(
        event.hold.class,
        ellmgate_engine_api::block::RefusalClass::FileDelete
    );
    assert!(!event.hold.acknowledgement_required);
    assert!(
        frame(
            EventKind::PolicyBlocked,
            None,
            &json!({ "sessionId": "sn_1" })
        )
        .is_none()
    );
}

fn budget_properties() -> Value {
    json!({
        "sessionId": "sn_1",
        "scope": "department",
        "period": "monthly",
        "limit": "cost",
        "periodStart": 1_793_491_200_000_u64,
    })
}

#[test]
fn a_budget_warning_frames_its_closed_fields_and_the_period_start() {
    let frame = frame(
        EventKind::SessionBudgetWarned,
        Some(String::from("/work")),
        &budget_properties(),
    )
    .expect("the budget warning frames");
    assert_eq!(frame.event, "session.budget.warned");
    let Ok(Some(EngineEvent::SessionBudgetWarned(event))) = frame.decode() else {
        panic!("the frame decodes as a budget warning");
    };
    assert_eq!(event.session_id, "sn_1");
    assert_eq!(
        event.scope,
        ellmgate_engine_api::event_data::BudgetWarningScope::Department
    );
    assert_eq!(
        event.period,
        ellmgate_engine_api::event_data::BudgetWarningPeriod::Monthly
    );
    assert_eq!(
        event.limit,
        ellmgate_engine_api::event_data::BudgetWarningLimit::Cost
    );
    assert_eq!(event.period_start.as_millis(), 1_793_491_200_000);
}

#[test]
fn a_budget_warning_without_its_fields_is_not_framed() {
    for missing in ["sessionId", "scope", "period", "limit", "periodStart"] {
        let mut properties = budget_properties();
        if let Some(map) = properties.as_object_mut() {
            map.remove(missing);
        }
        assert!(
            frame(EventKind::SessionBudgetWarned, None, &properties).is_none(),
            "{missing}"
        );
    }
    let mut unknown = budget_properties();
    unknown["scope"] = json!("project");
    assert!(frame(EventKind::SessionBudgetWarned, None, &unknown).is_none());
}

#[test]
fn every_public_kind_frames_as_its_engine_event_and_decodes() {
    for kind in EventKind::ALL
        .iter()
        .copied()
        .filter(|kind| kind.visibility() == Visibility::Public)
    {
        let frame = frame(kind, Some(String::from("/work")), &sample(kind))
            .unwrap_or_else(|| panic!("{} has a frame", kind.name()));
        assert_eq!(frame.event, kind.name());
        let decoded = frame.decode().expect("the frame decodes");
        assert_eq!(decoded.map(|event| event.name()), Some(kind.name()));
    }
}

#[test]
fn internal_audit_kinds_never_frame() {
    for kind in EventKind::ALL
        .iter()
        .copied()
        .filter(|kind| kind.visibility() == Visibility::Internal)
    {
        assert!(
            frame(kind, None, &json!({ "sessionId": "sn_1" })).is_none(),
            "{}",
            kind.name()
        );
    }
}

#[test]
fn the_public_kinds_are_exactly_the_engine_events() {
    let public: BTreeSet<&str> = EventKind::public_names().into_iter().collect();
    let declared: BTreeSet<&str> = EngineEvent::NAMES.iter().copied().collect();
    assert_eq!(public, declared);
}

#[test]
fn a_block_frame_carries_the_block_order_and_text_delta() {
    let built = frame(
        EventKind::MessageBlockChanged,
        Some(String::from("/work")),
        &sample(EventKind::MessageBlockChanged),
    )
    .expect("frame");
    assert_eq!(built.data["block"]["type"], "text");
    assert_eq!(built.data["block"]["order"], 3);
    assert_eq!(built.data["textDelta"], "hi");
    let data = serde_json::to_string(&built).expect("json");
    let sse = ellmgate_sse::encode_event(&built.event, "1", &data).expect("sse");
    assert!(sse.starts_with("id: 1\nevent: message.block.changed\ndata: {"));
}

#[test]
fn a_turn_failure_carries_a_turn_error_code_not_a_name() {
    let built = frame(EventKind::TurnFailed, None, &sample(EventKind::TurnFailed)).expect("frame");
    assert_eq!(built.data["error"]["code"], "turn_failed");
    assert!(built.data["error"].get("name").is_none());
    assert_eq!(built.workspace, None);
}

#[test]
fn attachments_left_out_of_a_request_frame_as_a_session_notice() {
    let frame = frame(
        EventKind::SessionAttachmentsOmitted,
        Some("/work".into()),
        &json!({ "sessionId": "sn_1", "omitted": 2 }),
    )
    .expect("the notice frames");
    assert_eq!(frame.event, "session.attachments.omitted");
    let Ok(Some(EngineEvent::SessionAttachmentsOmitted(event))) = frame.decode() else {
        panic!("the frame decodes as the attachments notice");
    };
    assert_eq!(event.session_id, "sn_1");
    assert_eq!(event.omitted_count, 2);
}

#[test]
fn a_sub_agent_question_frames_with_its_root_session_and_agent() {
    let framed = frame(
        EventKind::QuestionRequested,
        Some(String::from("/work")),
        &json!({
            "id": "qn_1",
            "sessionId": "sn_child",
            "rootSessionId": "sn_root",
            "agent": "explore",
            "questions": [{ "question": "Which folder?", "header": "Folder", "options": [] }],
        }),
    )
    .expect("the question frames");
    let Ok(Some(EngineEvent::QuestionRequested(event))) = framed.decode() else {
        panic!("the frame decodes as a question");
    };
    assert_eq!(event.question.session_id, "sn_child");
    assert_eq!(event.question.root_session_id.as_deref(), Some("sn_root"));
    assert_eq!(event.question.agent.as_deref(), Some("explore"));
}

#[test]
fn a_sub_agent_approval_frames_with_its_root_session_and_agent() {
    let framed = frame(
        EventKind::ApprovalRequested,
        Some(String::from("/work")),
        &json!({
            "id": "ap_1",
            "sessionId": "sn_child",
            "rootSessionId": "sn_root",
            "agent": "explore",
            "permission": "bash",
            "patterns": ["git log"],
            "metadata": { "mcp": false, "severity": "normal", "sessionApproval": false },
            "always": [],
        }),
    )
    .expect("the approval frames");
    assert_eq!(framed.data["approval"]["rootSessionId"], "sn_root");
    assert_eq!(framed.data["approval"]["agent"], "explore");
    let Ok(Some(EngineEvent::ApprovalRequested(event))) = framed.decode() else {
        panic!("the frame decodes as an approval");
    };
    assert_eq!(event.approval.root_session_id.as_deref(), Some("sn_root"));
    assert_eq!(event.approval.agent.as_deref(), Some("explore"));
}

fn trigger_ran_properties() -> Value {
    json!({
        "resultId": "tr_01ka2czh01001g000000000000",
        "sessionId": "sn_01jcz8k3m5n6p7q8r9s0t00001",
        "event": "before_finish",
        "action": "run_script",
        "name": "run-tests",
        "outcome": "passed",
        "depth": 0,
    })
}

#[test]
fn a_trigger_result_frames_without_script_content_or_depth() {
    let framed = frame(
        EventKind::HarnessTriggerRan,
        Some(String::from("/work")),
        &trigger_ran_properties(),
    )
    .expect("the trigger result frames");
    assert_eq!(framed.event, "harness.trigger.ran");
    assert_eq!(
        framed.data,
        json!({
            "resultId": "tr_01ka2czh01001g000000000000",
            "sessionId": "sn_01jcz8k3m5n6p7q8r9s0t00001",
            "event": "before_finish",
            "action": "run_script",
            "name": "run-tests",
            "outcome": "passed",
        })
    );
    let Ok(Some(EngineEvent::HarnessTriggerRan(_))) = framed.decode() else {
        panic!("the frame decodes as a trigger result");
    };
}
