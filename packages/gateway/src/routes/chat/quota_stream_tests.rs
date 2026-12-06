use super::*;

fn meta() -> compat::ResponsesSseMeta {
    compat::ResponsesSseMeta::new(
        Uuid::now_v7(),
        Uuid::now_v7(),
        "gpt-5".into(),
        std::sync::Arc::default(),
    )
}

fn denial() -> crate::quota::QuotaDenial {
    crate::quota::QuotaDenial {
        name: Some("Engineering monthly".into()),
        kind: crate::quota::QuotaLimitKind::Tokens,
        blocked_until: Some("2026-11-01T00:00:00Z".into()),
    }
}

fn data_json(event: &Event) -> serde_json::Value {
    let wire = format!("{event:?}");
    let start = wire.find("data: ").expect("data line") + "data: ".len();
    let rest = &wire[start..];
    let end = rest.find("\\n").unwrap_or(rest.len());
    let raw = rest[..end].replace("\\\"", "\"").replace("\\\\", "\\");
    serde_json::from_str(&raw).unwrap_or_else(|error| panic!("{error}: {raw}"))
}

fn event_name(event: &Event) -> String {
    let wire = format!("{event:?}");
    let start = wire.find("event: ").expect("event line") + "event: ".len();
    let rest = &wire[start..];
    let end = rest.find("\\n").unwrap_or(rest.len());
    rest[..end].to_string()
}

fn assert_limit_named(limit: &serde_json::Value, reset_field: &str, other_field: &str) {
    assert_eq!(limit["name"], "Engineering monthly");
    assert_eq!(limit["kind"], "tokens");
    assert_eq!(limit[reset_field], "2026-11-01T00:00:00Z");
    assert!(limit.get(other_field).is_none());
}

fn assert_limit(limit: &serde_json::Value) {
    assert_limit_named(limit, "blockedUntil", "blocked_until");
}

#[test]
fn native_quota_frame_carries_code_and_limit() {
    let events = quota_exceeded_sse_events(WireMode::Native, &denial(), &meta());
    assert_eq!(events.len(), 1);
    assert_eq!(event_name(&events[0]), "turn.failed");
    let data = data_json(&events[0]);
    assert_eq!(data["code"], "quota_exceeded");
    assert_limit(&data["limit"]);
    assert_eq!(data["message"], crate::quota::QUOTA_EXCEEDED_MESSAGE);
    assert!(
        !data["message"]
            .as_str()
            .unwrap()
            .contains("Engineering monthly")
    );
}

#[test]
fn openai_chat_quota_frame_uses_the_nested_error_envelope() {
    let events = quota_exceeded_sse_events(WireMode::OpenAi, &denial(), &meta());
    assert_eq!(events.len(), 1);
    assert!(!format!("{:?}", events[0]).contains("event: "));
    let data = data_json(&events[0]);
    assert_eq!(
        data,
        serde_json::json!({ "error": {
            "message": "Usage limit reached",
            "type": "insufficient_quota",
            "param": null,
            "code": "quota_exceeded",
        } })
    );
}

#[test]
fn responses_quota_frames_are_error_then_failed_with_the_spec_fields() {
    let events = quota_exceeded_sse_events(WireMode::Responses, &denial(), &meta());
    assert_eq!(events.len(), 2);
    assert_eq!(event_name(&events[0]), "error");
    assert_eq!(event_name(&events[1]), "response.failed");
    let error = data_json(&events[0]);
    assert_eq!(error["code"], "quota_exceeded");
    assert!(error.get("limit").is_none());
    let failed = data_json(&events[1]);
    assert_eq!(failed["response"]["status"], "failed");
    assert_eq!(failed["response"]["error"]["code"], "quota_exceeded");
    assert!(failed["response"]["error"].get("limit").is_none());
}

#[test]
fn the_native_cost_limit_frame_keeps_fixed_text_and_types_the_kind() {
    let cost = crate::quota::QuotaDenial {
        kind: crate::quota::QuotaLimitKind::Cost,
        ..denial()
    };
    let events = quota_exceeded_sse_events(WireMode::Native, &cost, &meta());
    let wire = format!("{:?}", events[0]);
    assert!(!wire.contains("cost limit"), "{wire}");
    assert!(wire.contains("\\\"kind\\\":\\\"cost\\\""), "{wire}");
}

#[tokio::test]
async fn an_agentic_quota_failure_reaches_every_wire_and_only_native_carries_the_limit() {
    let error = GatewayError::Forbidden(ForbiddenReason::Quota(denial()));
    for (mode, expected, limited) in [
        (WireMode::Native, 1, true),
        (WireMode::OpenAi, 1, false),
        (WireMode::Responses, 2, false),
    ] {
        let (tx, mut rx) = mpsc::channel(8);
        emit_agentic_failure(&tx, &meta(), mode, &error).await;
        drop(tx);
        let mut frames = Vec::new();
        while let Some(Ok(event)) = rx.recv().await {
            frames.push(format!("{event:?}"));
        }
        assert_eq!(frames.len(), expected, "{mode:?}");
        assert!(frames.iter().all(|frame| frame.contains("quota_exceeded")));
        assert!(
            frames
                .iter()
                .all(|frame| frame.contains("blockedUntil") == limited),
            "{mode:?}"
        );
    }
}

#[test]
fn the_agentic_loop_re_checks_quota_before_every_follow_up_step() {
    let source = super::STREAMING_SOURCE;
    let start = source
        .find("async fn run_agentic_loop(")
        .expect("loop present");
    let body = &source[start..start + 1500];
    assert!(body.contains("if step_index > 0 {"));
    assert!(body.contains("quota_gate::enforce_quota_mid_turn("));
}

#[test]
fn the_stream_loop_uses_the_estimate_when_usage_is_missing() {
    let source = super::STREAMING_SOURCE;
    assert!(source.contains("usage_estimate::estimate_unreported_usage("));
}

#[tokio::test]
async fn an_agentic_account_suspension_reaches_every_wire_with_the_contract_code() {
    let error = GatewayError::Forbidden(ForbiddenReason::AccountSuspended);
    for (mode, expected) in [
        (WireMode::Native, 1),
        (WireMode::OpenAi, 1),
        (WireMode::Responses, 2),
    ] {
        let (tx, mut rx) = mpsc::channel(8);
        emit_agentic_failure(&tx, &meta(), mode, &error).await;
        drop(tx);
        let mut frames = Vec::new();
        while let Some(Ok(event)) = rx.recv().await {
            frames.push(format!("{event:?}"));
        }
        assert_eq!(frames.len(), expected, "{mode:?}");
        assert!(
            frames
                .iter()
                .all(|frame| frame.contains("account_suspended"))
        );
        assert!(frames.iter().all(|frame| !frame.contains("quota_exceeded")));
    }
}
