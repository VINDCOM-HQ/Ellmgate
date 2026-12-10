use ellmgate_engine_api::approval::{ApprovalDecision, ApprovalDecisionKind};
use ellmgate_engine_api::block::MessageBlock;
use ellmgate_engine_api::enrollment::{
    EnrollmentCompletionRequest, EnrollmentStartRequest, SignInCredential, SignInEndReason,
    SignOutQuery,
};
use ellmgate_engine_api::errors::ErrorResponse;
use ellmgate_engine_api::event_data::{SessionRef, StreamOpenedEvent};
use ellmgate_engine_api::events::{EngineEvent, EventFrame};
use ellmgate_engine_api::message::{SendMessageRequest, SessionMessage};
use ellmgate_engine_api::session::AgentSession;
use ellmgate_engine_api::{Data, List, Page};
use serde_json::{Value, json};

fn header() -> Value {
    json!({"id": "bk_1", "sessionId": "sn_1", "messageId": "mg_1", "order": 9})
}

fn with(base: Value, extra: Value) -> Value {
    match (base, extra) {
        (Value::Object(left), Value::Object(right)) => {
            Value::Object(left.into_iter().chain(right).collect())
        }
        (left, _) => left,
    }
}

#[test]
fn unknown_block_type_decodes_as_unsupported() {
    let raw = with(header(), json!({"type": "hologram", "beam": 3}));
    let block: MessageBlock = serde_json::from_value(raw).unwrap();
    let MessageBlock::Unsupported(unsupported) = &block else {
        panic!("expected unsupported, got {block:?}");
    };
    assert_eq!(unsupported.source_type, "hologram");
    assert_eq!(unsupported.order, 9);
    assert_eq!(
        serde_json::to_value(&block).unwrap(),
        with(
            header(),
            json!({"type": "unsupported", "sourceType": "hologram"})
        )
    );
}

#[test]
fn block_without_type_or_header_is_rejected() {
    assert!(serde_json::from_value::<MessageBlock>(header()).is_err());
    assert!(serde_json::from_value::<MessageBlock>(json!({"type": "hologram"})).is_err());
    assert!(
        serde_json::from_value::<MessageBlock>(with(header(), json!({"type": "text"}))).is_err()
    );
}

#[test]
fn type_names_match_the_serialised_tag() {
    let raw = with(
        header(),
        json!({"type": "context_compaction", "automatic": false}),
    );
    let block: MessageBlock = serde_json::from_value(raw).unwrap();
    assert_eq!(block.type_name(), "context_compaction");
    assert_eq!(
        serde_json::to_value(&block).unwrap()["type"],
        "context_compaction"
    );
}

#[test]
fn message_list_unknown_block_does_not_fail_the_page() {
    let page = json!({
        "data": [{
            "role": "user", "id": "mg_1", "sessionId": "sn_1", "order": 1, "createdAt": "1970-01-01T00:00:00.001Z",
            "agent": "build", "model": {"providerId": "p", "modelId": "m"},
            "blocks": [with(header(), json!({"type": "future_block"}))]
        }],
        "nextCursor": null
    });
    let parsed: Page<SessionMessage> = serde_json::from_value(page).unwrap();
    assert_eq!(parsed.data[0].blocks().len(), 1);
    assert_eq!(parsed.data[0].order(), 1);
    assert!(parsed.data[0].without_blocks().blocks().is_empty());
}

#[test]
fn a_paged_list_always_sends_its_cursor() {
    let page: Page<AgentSession> = Page {
        data: Vec::new(),
        next_cursor: None,
    };
    assert_eq!(
        serde_json::to_value(page).unwrap(),
        json!({"data": [], "nextCursor": null})
    );
    assert!(
        serde_json::from_value::<Page<AgentSession>>(json!({"items": [], "nextCursor": null}))
            .is_err()
    );
}

#[test]
fn every_success_body_is_one_data_member() {
    let resource = Data::new(json!({"id": "sn_1"}));
    assert_eq!(
        serde_json::to_value(&resource).unwrap(),
        json!({"data": {"id": "sn_1"}})
    );
    let list: List<String> = Data::new(vec![String::from("a")]);
    assert_eq!(serde_json::to_value(&list).unwrap(), json!({"data": ["a"]}));
    assert!(serde_json::from_value::<List<String>>(json!({"items": ["a"]})).is_err());
    let parsed: Data<String> = serde_json::from_value(json!({"data": "x"})).unwrap();
    assert_eq!(parsed.into_inner(), "x");
}

#[test]
fn absent_optionals_are_omitted() {
    let error = ErrorResponse::new("not_found", "Session not found", 404);
    assert_eq!(
        serde_json::to_value(&error).unwrap(),
        json!({"error": {"code": "not_found", "message": "Session not found", "status": 404}})
    );
    let detailed = error
        .with_details(serde_json::Map::from_iter([(
            "resource".to_string(),
            json!("session"),
        )]))
        .with_retry_after(5);
    assert_eq!(detailed.error.retry_after_seconds, Some(5));
    assert_eq!(
        serde_json::to_value(&detailed).unwrap()["error"]["details"]["resource"],
        "session"
    );
}

#[test]
fn a_sign_in_credential_always_carries_a_bearer() {
    assert!(serde_json::from_value::<SignInCredential>(json!({"bearer": null})).is_err());
    assert!(serde_json::from_value::<SignInCredential>(json!({})).is_err());
    assert!(
        serde_json::from_value::<SignInCredential>(
            json!({"bearer": "a.b.c", "endReason": "signed_out"})
        )
        .is_err()
    );
    let credential: SignInCredential =
        serde_json::from_value(json!({"bearer": "a.b.c", "interactive": true})).unwrap();
    assert_eq!(credential.bearer, "a.b.c");
}

#[test]
fn a_sign_out_names_only_an_optional_end_reason() {
    let plain: SignOutQuery = serde_json::from_value(json!({})).unwrap();
    assert_eq!(plain.end_reason, None);
    assert_eq!(serde_json::to_value(&plain).unwrap(), json!({}));
    let refused: SignOutQuery =
        serde_json::from_value(json!({"endReason": "idp_refused"})).unwrap();
    assert_eq!(refused.end_reason, Some(SignInEndReason::IdpRefused));
    assert!(serde_json::from_value::<SignOutQuery>(json!({"bearer": null})).is_err());
    assert!(serde_json::from_value::<SignOutQuery>(json!({"endReason": "expired"})).is_err());
}

#[test]
fn request_bodies_reject_unknown_fields() {
    assert!(
        serde_json::from_value::<ApprovalDecision>(
            json!({"decision": "allow_once", "reply": "once"})
        )
        .is_err()
    );
    assert!(serde_json::from_value::<ApprovalDecision>(json!({"decision": "once"})).is_err());
    let decision: ApprovalDecision =
        serde_json::from_value(json!({"decision": "allow_always"})).unwrap();
    assert_eq!(decision.decision, ApprovalDecisionKind::AllowAlways);
    let send = json!({"blocks": [{"type": "text", "text": "hi", "time": {"start": 1}}]});
    assert!(serde_json::from_value::<SendMessageRequest>(send).is_err());
    let parts_body = json!({"parts": [{"type": "text", "text": "hi"}]});
    assert!(serde_json::from_value::<SendMessageRequest>(parts_body).is_err());
    let ok = json!({"agent": "build", "blocks": [{"type": "text", "text": "hi"}, {"type": "agent_mention", "agentName": "plan"}]});
    assert!(serde_json::from_value::<SendMessageRequest>(ok).is_ok());
}

#[test]
fn enrollment_start_variants_are_distinguished() {
    let link: EnrollmentStartRequest = serde_json::from_value(json!({"link": "x"})).unwrap();
    assert!(matches!(link, EnrollmentStartRequest::Link(_)));
    let token: EnrollmentStartRequest =
        serde_json::from_value(json!({"consoleUrl": "https://c", "token": "t"})).unwrap();
    assert!(matches!(token, EnrollmentStartRequest::Token(_)));
    assert!(
        serde_json::from_value::<EnrollmentStartRequest>(json!({"link": "x", "token": "t"}))
            .is_err()
    );
    assert!(
        serde_json::from_value::<EnrollmentStartRequest>(json!({"action": "prepare", "link": "x"}))
            .is_err()
    );
    assert!(
        serde_json::from_value::<EnrollmentCompletionRequest>(
            json!({"pendingId": "p1", "deploymentFingerprint": "00"})
        )
        .is_err()
    );
}

#[test]
fn event_frame_encodes_and_decodes() {
    let event = EngineEvent::SessionTurnFinished(SessionRef {
        session_id: "sn_1".to_string(),
    });
    let frame = EventFrame::new(Some("/abs/path".to_string()), &event).unwrap();
    assert_eq!(
        serde_json::to_value(&frame).unwrap(),
        json!({"event": "session.turn.finished", "workspace": "/abs/path", "data": {"sessionId": "sn_1"}})
    );
    assert_eq!(frame.decode().unwrap(), Some(event));
}

#[test]
fn engine_wide_frame_carries_null_workspace() {
    let event = EngineEvent::StreamOpened(StreamOpenedEvent { api_revision: 1 });
    let frame = EventFrame::new(None, &event).unwrap();
    assert_eq!(
        serde_json::to_value(&frame).unwrap()["workspace"],
        Value::Null
    );
}

#[test]
fn empty_data_events_send_an_object() {
    let event: EngineEvent =
        serde_json::from_value(json!({"event": "settings.changed", "data": {}})).unwrap();
    let frame = EventFrame::new(None, &event).unwrap();
    assert_eq!(frame.data, json!({}));
}

#[test]
fn unknown_events_are_skipped_not_failed() {
    let frame: EventFrame = serde_json::from_value(
        json!({"event": "future.thing", "workspace": null, "data": {"x": 1}}),
    )
    .unwrap();
    assert_eq!(frame.decode().unwrap(), None);
}

#[test]
fn internal_audit_names_are_not_public_events() {
    for name in [
        "enterprise.permission.denied",
        "enterprise.shell.executed",
        "enterprise.tool_call.executed",
        "agent.permission.denied",
    ] {
        assert!(!EngineEvent::is_known(name), "{name}");
    }
}

#[test]
fn malformed_known_event_is_an_error() {
    let frame: EventFrame = serde_json::from_value(
        json!({"event": "session.turn.finished", "workspace": null, "data": {}}),
    )
    .unwrap();
    assert!(frame.decode().is_err());
}

#[test]
fn event_names_follow_the_naming_rule() {
    let mut names = EngineEvent::NAMES.to_vec();
    for name in &names {
        let segments: Vec<&str> = name.split('.').collect();
        assert!(segments.len() >= 2, "{name}");
        assert!(
            segments.iter().all(|segment| !segment.is_empty()
                && segment
                    .bytes()
                    .all(|byte| byte.is_ascii_lowercase() || byte == b'_')),
            "{name}"
        );
    }
    names.sort_unstable();
    let count = names.len();
    names.dedup();
    assert_eq!(count, names.len());
}

fn listed_export() -> Value {
    let text = include_str!("fixtures/SessionExportList.mine.json");
    let list: Value = serde_json::from_str(text)
        .unwrap_or_else(|error| panic!("SessionExportList.mine.json: {error}"));
    list["data"][0].clone()
}

#[test]
fn a_session_export_summary_is_typed_end_to_end() {
    use ellmgate_engine_api::session_export::{
        ExportPurpose, SessionExportAccessVia, SessionExportStatus, SessionExportSummary,
    };
    let summary: SessionExportSummary = serde_json::from_value(listed_export()).unwrap();
    assert_eq!(summary.purpose, ExportPurpose::Colleague);
    assert_eq!(summary.status, SessionExportStatus::Live);
    assert_eq!(summary.permissions.via, Some(SessionExportAccessVia::Owner));
    assert_eq!(
        summary.owner.map(|owner| owner.display_name).as_deref(),
        Some("Alex Smith")
    );
    for status in ["purged", ""] {
        let raw = with(listed_export(), json!({"status": status}));
        assert!(
            serde_json::from_value::<SessionExportSummary>(raw).is_err(),
            "{status}"
        );
    }
    let mut missing = listed_export();
    if let Value::Object(map) = &mut missing {
        map.remove("permissions");
    }
    assert!(serde_json::from_value::<SessionExportSummary>(missing).is_err());
}

#[test]
fn a_session_export_list_always_sends_its_cursor() {
    use ellmgate_engine_api::session_export::SessionExportList;
    let list = SessionExportList {
        data: Vec::new(),
        next_cursor: None,
    };
    assert_eq!(
        serde_json::to_value(&list).unwrap(),
        json!({"data": [], "nextCursor": null})
    );
    assert!(serde_json::from_value::<SessionExportList>(json!({"exports": []})).is_err());
}
