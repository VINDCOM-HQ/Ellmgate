use ellmgate_gateway_api::approvals::{
    ToolApprovalDecision, ToolApprovalDecisionKind, ToolApprovalOutcome, ToolApprovalRequested,
    ToolApprovalResolved,
};
use ellmgate_gateway_api::routes::{self, Method, Reply, Request};
use ellmgate_gateway_api::turn_events::TurnEvent;
use ellmgate_gateway_api::turn_failure::TurnFailureCode;

#[test]
fn a_decision_body_accepts_the_three_engine_decisions() {
    for (wire, kind) in [
        ("allow_once", ToolApprovalDecisionKind::AllowOnce),
        ("allow_always", ToolApprovalDecisionKind::AllowAlways),
        ("deny", ToolApprovalDecisionKind::Deny),
    ] {
        let body: ToolApprovalDecision =
            serde_json::from_value(serde_json::json!({ "decision": wire }))
                .unwrap_or_else(|error| panic!("{wire}: {error}"));
        assert_eq!(body.decision, kind);
    }
}

#[test]
fn a_decision_body_refuses_unknown_fields_and_values() {
    for forged in [
        serde_json::json!({ "decision": "allow" }),
        serde_json::json!({ "decision": "always" }),
        serde_json::json!({ "decision": "allow_once", "userId": "forged" }),
        serde_json::json!({ "decision": "allow_once", "sessionId": "forged" }),
        serde_json::json!({ "decision": "allow_once", "automated": true }),
        serde_json::json!({}),
    ] {
        assert!(
            serde_json::from_value::<ToolApprovalDecision>(forged.clone()).is_err(),
            "{forged}"
        );
    }
}

#[test]
fn the_approval_events_are_turn_events_and_never_notices_or_terminal() {
    for name in ["turn.approval.requested", "turn.approval.resolved"] {
        assert!(TurnEvent::is_known(name), "{name}");
        assert!(!TurnEvent::is_notice(name), "{name}");
        assert!(!TurnEvent::is_terminal(name), "{name}");
    }
}

#[test]
fn an_approval_request_round_trips_on_the_turn_stream() {
    let requested = TurnEvent::ApprovalRequested(ToolApprovalRequested {
        id: "0b0c7e5e-3f4a-4c4e-9d0e-7a1b2c3d4e5f".into(),
        tool_name: "lookup_find".into(),
        server_name: "lookup".into(),
        arguments_summary: "{\"q\":\"needle\"}".into(),
        session_approval: true,
        expires_at: chrono::DateTime::from_timestamp(1_790_000_000, 0)
            .unwrap_or_else(|| panic!("timestamp")),
    });
    let data = requested
        .data_json()
        .unwrap_or_else(|error| panic!("{error}"));
    let decoded =
        TurnEvent::decode(requested.name(), &data).unwrap_or_else(|error| panic!("{error}"));
    assert_eq!(decoded, requested);
    let value: serde_json::Value =
        serde_json::from_str(&data).unwrap_or_else(|error| panic!("{error}"));
    assert_eq!(value["toolName"], "lookup_find");
    assert_eq!(value["serverName"], "lookup");
    assert_eq!(value["argumentsSummary"], "{\"q\":\"needle\"}");
    assert_eq!(value["sessionApproval"], true);
}

#[test]
fn an_approval_resolution_names_a_closed_outcome() {
    for (outcome, wire) in [
        (ToolApprovalOutcome::AllowedOnce, "allowed_once"),
        (
            ToolApprovalOutcome::AllowedForSession,
            "allowed_for_session",
        ),
        (ToolApprovalOutcome::Denied, "denied"),
        (ToolApprovalOutcome::TimedOut, "timed_out"),
    ] {
        let event = TurnEvent::ApprovalResolved(ToolApprovalResolved {
            id: "0b0c7e5e-3f4a-4c4e-9d0e-7a1b2c3d4e5f".into(),
            outcome,
        });
        let data = event.data_json().unwrap_or_else(|error| panic!("{error}"));
        let value: serde_json::Value =
            serde_json::from_str(&data).unwrap_or_else(|error| panic!("{error}"));
        assert_eq!(value["outcome"], wire);
        assert_eq!(outcome.as_str(), wire);
    }
    assert!(
        TurnEvent::decode(
            "turn.approval.resolved",
            "{\"id\":\"x\",\"outcome\":\"approved\"}"
        )
        .is_err()
    );
}

#[test]
fn the_decision_route_is_catalogued_with_a_no_content_reply() {
    let route = routes::find(
        Method::Post,
        "/api/v1/sessions/{sessionId}/approvals/{approvalId}/decision",
    )
    .unwrap_or_else(|| panic!("the approval decision route is catalogued"));
    assert_eq!(route.operation_id, "sessions.approvals.decide");
    assert_eq!(route.request, Request::Json("ToolApprovalDecision"));
    assert_eq!(route.reply, Reply::NoContent);
    assert!(!route.requires_idempotency_key());
}

#[test]
fn a_turn_that_cannot_ask_fails_with_approval_required() {
    assert_eq!(
        TurnFailureCode::ApprovalRequired.as_str(),
        "approval_required"
    );
    assert!(TurnFailureCode::ALL.contains(&TurnFailureCode::ApprovalRequired));
    assert!(
        TurnFailureCode::ApprovalRequired
            .message()
            .contains("needs approval")
    );
}
