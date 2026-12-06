use super::*;

#[test]
fn builds_chat_stream_surface_safe_metadata_only() {
    let record = build_openai_nonstream_request_log_for_surface(
        RequestLogScope {
            authed: &sample_authed(),
            selected: &sample_model(),
            request_id: Uuid::from_u128(42),
            surface: RequestLogSurface::ChatStream,
        },
        RequestLogResult {
            outcome: "ok",
            error_class: "none",
            error_code: None,
            latency_ms: Some(33),
            input_tokens: Some(5),
            output_tokens: Some(9),
        },
    );
    let json = serde_json::to_value(&record).expect("serialize");
    let object = json.as_object().expect("object");
    assert_eq!(
        object.get("sourceSurface").and_then(|v| v.as_str()),
        Some(RequestLogSurface::ChatStream.as_str())
    );
    assert_eq!(object.get("outcome").and_then(|v| v.as_str()), Some("ok"));
    let serialized = serde_json::to_string(&record).expect("string");
    assert!(!serialized.contains("prompt"));
    assert!(!serialized.contains("completion"));
    assert!(!serialized.contains("chunk"));
    assert!(!serialized.contains("delta"));
    assert!(!serialized.contains("tool_args"));
    assert!(!serialized.contains("igk_"));
    assert!(!serialized.contains("sk-"));
    assert!(!serialized.contains("Bearer"));
    assert!(!serialized.contains("messages"));
    assert!(!serialized.contains("body"));
}

#[test]
fn builds_chat_stream_cancelled_and_open_failure_without_token_guesses() {
    let cancelled = build_openai_nonstream_request_log_for_surface(
        RequestLogScope {
            authed: &sample_authed(),
            selected: &sample_model(),
            request_id: Uuid::from_u128(43),
            surface: RequestLogSurface::ChatStream,
        },
        RequestLogResult {
            outcome: "cancelled",
            error_class: "cancelled",
            error_code: Some("stream_outcome"),
            latency_ms: Some(12),
            input_tokens: None,
            output_tokens: None,
        },
    );
    assert_eq!(cancelled.outcome, "cancelled");
    assert!(cancelled.input_tokens.is_none());
    assert!(cancelled.output_tokens.is_none());

    let open_fail = build_openai_nonstream_request_log_for_surface(
        RequestLogScope {
            authed: &sample_authed(),
            selected: &sample_model(),
            request_id: Uuid::from_u128(44),
            surface: RequestLogSurface::ChatStream,
        },
        RequestLogResult {
            outcome: "provider_error",
            error_class: "provider",
            error_code: Some("stream_open_failed"),
            latency_ms: Some(4),
            input_tokens: None,
            output_tokens: None,
        },
    );
    assert_eq!(open_fail.error_code.as_deref(), Some("stream_open_failed"));
    let serialized = serde_json::to_string(&open_fail).expect("string");
    assert!(!serialized.contains("stack"));
}

#[tokio::test]
async fn enqueue_stream_outcome_fail_soft_and_disabled() {
    let (capture, calls, _, _) = CaptureAdmin::new(CaptureMode::Hang);
    let admin: Arc<dyn AdminClient> = Arc::new(capture);
    let started = Instant::now();
    enqueue_openai_stream_outcome_request_log(
        admin,
        RequestLogScope {
            authed: &sample_authed(),
            selected: &sample_model(),
            request_id: Uuid::from_u128(50),
            surface: RequestLogSurface::ChatStream,
        },
        AuditOutcome::Success,
        15,
        (Some(2), Some(3)),
    );
    assert!(started.elapsed() < Duration::from_millis(200));
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(calls.load(Ordering::SeqCst) >= 1);

    let (capture_err, calls_err, _, _) = CaptureAdmin::new(CaptureMode::Err);
    let admin_err: Arc<dyn AdminClient> = Arc::new(capture_err);
    enqueue_openai_stream_outcome_request_log(
        admin_err,
        RequestLogScope {
            authed: &sample_authed(),
            selected: &sample_model(),
            request_id: Uuid::from_u128(51),
            surface: RequestLogSurface::ResponsesStream,
        },
        AuditOutcome::Cancelled,
        9,
        (None, None),
    );
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(calls_err.load(Ordering::SeqCst), 1);

    let (capture_off, calls_off, _, _) = CaptureAdmin::new(CaptureMode::Ok);
    let admin_off: Arc<dyn AdminClient> = Arc::new(capture_off);
    let record = build_openai_nonstream_request_log_for_surface(
        RequestLogScope {
            authed: &sample_authed(),
            selected: &sample_model(),
            request_id: Uuid::from_u128(52),
            surface: RequestLogSurface::ChatStream,
        },
        RequestLogResult {
            outcome: "ok",
            error_class: "none",
            error_code: None,
            latency_ms: Some(1),
            input_tokens: Some(1),
            output_tokens: Some(1),
        },
    );
    enqueue_openai_nonstream_request_log_with(admin_off, record, false);
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(calls_off.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn enqueue_responses_failover_used_true_is_safe_and_single_call() {
    let (capture, calls, last_surface, last_payload) = CaptureAdmin::new(CaptureMode::Ok);
    let admin: Arc<dyn AdminClient> = Arc::new(capture);
    let buffered: Result<crate::routes::chat::BufferedChatOutcome> = Ok(sample_buffered_ok());
    enqueue_buffered_outcome_request_log_with_failover(
        admin,
        RequestLogScope {
            authed: &sample_authed(),
            selected: &sample_model(),
            request_id: Uuid::from_u128(41),
            surface: RequestLogSurface::ResponsesNonstream,
        },
        &buffered,
        55,
        Some(true),
    );
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert_eq!(
        last_surface.lock().expect("lock").as_deref(),
        Some("gateway_responses")
    );
    let payload = last_payload.lock().expect("lock").clone().expect("payload");
    let object = payload.as_object().expect("object");
    assert_eq!(object.get("failoverUsed"), Some(&Value::Bool(true)));
    assert_eq!(
        object.get("sourceSurface"),
        Some(&Value::String("gateway_responses".into()))
    );
    for forbidden in [
        "attempt_count",
        "primary_provider",
        "final_provider",
        "failure_class",
        "route_policy_id",
        "metadata",
        "prompt",
        "completion",
        "raw_provider_error",
        "body",
        "messages",
        "tool_args",
        "vector",
        "authorization",
        "cookie",
        "session_token",
        "full_integration_key",
    ] {
        assert!(
            !object.contains_key(forbidden),
            "forbidden field present: {forbidden}"
        );
    }
    let serialized = payload.to_string();
    assert!(!serialized.contains("igk_"));
    assert!(!serialized.contains("sk-"));
    assert!(!serialized.contains("Authorization"));
}

#[tokio::test]
async fn enqueue_responses_failover_used_false_when_no_fallback() {
    let (capture, calls, _, last_payload) = CaptureAdmin::new(CaptureMode::Ok);
    let admin: Arc<dyn AdminClient> = Arc::new(capture);
    let buffered: Result<crate::routes::chat::BufferedChatOutcome> = Ok(sample_buffered_ok());
    enqueue_buffered_outcome_request_log_with_failover(
        admin,
        RequestLogScope {
            authed: &sample_authed(),
            selected: &sample_model(),
            request_id: Uuid::from_u128(42),
            surface: RequestLogSurface::ResponsesNonstream,
        },
        &buffered,
        12,
        Some(false),
    );
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    let payload = last_payload.lock().expect("lock").clone().expect("payload");
    assert_eq!(payload.get("failoverUsed"), Some(&Value::Bool(false)));
}

#[tokio::test]
async fn enqueue_responses_failover_admin_error_is_fail_soft() {
    let (capture, calls, _, _) = CaptureAdmin::new(CaptureMode::Err);
    let admin: Arc<dyn AdminClient> = Arc::new(capture);
    let buffered: Result<crate::routes::chat::BufferedChatOutcome> = Ok(sample_buffered_ok());
    enqueue_buffered_outcome_request_log_with_failover(
        admin,
        RequestLogScope {
            authed: &sample_authed(),
            selected: &sample_model(),
            request_id: Uuid::from_u128(43),
            surface: RequestLogSurface::ResponsesNonstream,
        },
        &buffered,
        9,
        Some(true),
    );
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn enqueue_chat_failover_path_unchanged_single_call() {
    let (capture, calls, last_surface, last_payload) = CaptureAdmin::new(CaptureMode::Ok);
    let admin: Arc<dyn AdminClient> = Arc::new(capture);
    let buffered: Result<crate::routes::chat::BufferedChatOutcome> = Ok(sample_buffered_ok());
    enqueue_buffered_outcome_request_log_with_failover(
        admin,
        RequestLogScope {
            authed: &sample_authed(),
            selected: &sample_model(),
            request_id: Uuid::from_u128(44),
            surface: RequestLogSurface::ChatNonstream,
        },
        &buffered,
        7,
        Some(true),
    );
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert_eq!(
        last_surface.lock().expect("lock").as_deref(),
        Some("gateway_chat")
    );
    let payload = last_payload.lock().expect("lock").clone().expect("payload");
    assert_eq!(payload.get("failoverUsed"), Some(&Value::Bool(true)));
}

#[test]
fn allowlist_rejects_unknown_source_surface_strings() {
    for unknown in [
        "gateway_unknown_surface",
        "",
        "GATEWAY_CHAT",
        "gateway_chat ",
        "gateway_proxy",
        "integration_key",
        "admin_console",
        "agent",
        "unknown",
    ] {
        assert!(
            !is_allowlisted_request_log_source_surface(unknown),
            "unexpectedly allowlisted: {unknown:?}"
        );
    }
}

#[test]
fn every_typed_surface_is_allowlisted_and_wire_values_are_unique() {
    let wire: Vec<&str> = RequestLogSurface::ALL
        .iter()
        .map(|surface| surface.as_str())
        .collect();
    assert_eq!(wire, REQUEST_LOG_ALLOWLISTED_SOURCE_SURFACES.to_vec());
    assert_eq!(
        wire,
        vec![
            "gateway_chat",
            "gateway_chat_stream",
            "gateway_responses",
            "gateway_responses_stream",
            "gateway_embeddings",
            "gateway_native_chat",
            "gateway_native_retry",
            "gateway_native_edit",
            "gateway_session_summarize",
        ]
    );
    let unique: std::collections::HashSet<&str> = wire.iter().copied().collect();
    assert_eq!(unique.len(), wire.len());
    for surface in RequestLogSurface::ALL {
        assert!(is_allowlisted_request_log_source_surface(surface.as_str()));
    }
}

#[test]
fn surface_is_derived_from_wire_mode_and_stream_flag() {
    assert_eq!(
        RequestLogSurface::for_wire(WireMode::OpenAi, false),
        RequestLogSurface::ChatNonstream
    );
    assert_eq!(
        RequestLogSurface::for_wire(WireMode::OpenAi, true),
        RequestLogSurface::ChatStream
    );
    assert_eq!(
        RequestLogSurface::for_wire(WireMode::Responses, false),
        RequestLogSurface::ResponsesNonstream
    );
    assert_eq!(
        RequestLogSurface::for_wire(WireMode::Responses, true),
        RequestLogSurface::ResponsesStream
    );
    assert_eq!(
        RequestLogSurface::for_wire(WireMode::Native, false),
        RequestLogSurface::NativeChat
    );
    assert_eq!(
        RequestLogSurface::for_wire(WireMode::Native, true),
        RequestLogSurface::NativeChat
    );
}

#[test]
fn streaming_responses_never_map_to_the_chat_stream_surface() {
    let surface = RequestLogSurface::for_wire(WireMode::Responses, true);
    assert_eq!(surface.as_str(), "gateway_responses_stream");
    assert_ne!(surface.as_str(), REQUEST_LOG_SOURCE_SURFACE_CHAT_STREAM);
    assert_ne!(surface.as_str(), REQUEST_LOG_SOURCE_SURFACE_RESPONSES);
}

#[test]
fn typed_surface_maps_to_matching_capability_surface() {
    assert_eq!(
        RequestLogSurface::ChatNonstream.capability_surface(),
        GatewayCapabilitySurface::ChatCompletionsNonstream
    );
    assert_eq!(
        RequestLogSurface::ChatStream.capability_surface(),
        GatewayCapabilitySurface::ChatCompletionsStream
    );
    assert_eq!(
        RequestLogSurface::ResponsesNonstream.capability_surface(),
        GatewayCapabilitySurface::ResponsesNonstream
    );
    assert_eq!(
        RequestLogSurface::ResponsesStream.capability_surface(),
        GatewayCapabilitySurface::ResponsesStream
    );
    assert_eq!(
        RequestLogSurface::Embeddings.capability_surface(),
        GatewayCapabilitySurface::Embeddings
    );
}

#[test]
fn built_record_carries_the_typed_surface_wire_value_for_every_surface() {
    for surface in RequestLogSurface::ALL {
        let record = build_safe_provider_request_log(
            RequestLogScope {
                authed: &sample_authed(),
                selected: &sample_model(),
                request_id: Uuid::from_u128(70),
                surface,
            },
            RequestLogResult {
                outcome: "ok",
                error_class: "none",
                error_code: None,
                latency_ms: Some(1),
                input_tokens: Some(2),
                output_tokens: Some(3),
            },
            None,
        );
        assert_eq!(record.source_surface, surface.as_str());
        let json = serde_json::to_value(&record).expect("json");
        assert_eq!(
            json.get("sourceSurface").and_then(Value::as_str),
            Some(surface.as_str())
        );
    }
}
