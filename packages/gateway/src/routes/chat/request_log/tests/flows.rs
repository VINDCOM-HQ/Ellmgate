use super::*;

async fn captured_stream_outcome_surface(wire_mode: WireMode) -> Option<String> {
    let (capture, calls, last_surface, _) = CaptureAdmin::new(CaptureMode::Ok);
    let admin: Arc<dyn AdminClient> = Arc::new(capture);
    let surface = RequestLogSurface::for_wire(wire_mode, true);
    enqueue_openai_stream_outcome_request_log(
        admin,
        RequestLogScope {
            authed: &sample_authed(),
            selected: &sample_model(),
            request_id: Uuid::from_u128(71),
            surface,
        },
        AuditOutcome::Success,
        10,
        (Some(4), Some(6)),
    );
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    last_surface.lock().expect("lock").clone()
}

#[tokio::test]
async fn stream_outcome_for_openai_chat_is_logged_as_chat_stream() {
    assert_eq!(
        captured_stream_outcome_surface(WireMode::OpenAi)
            .await
            .as_deref(),
        Some("gateway_chat_stream")
    );
}

#[tokio::test]
async fn stream_outcome_for_responses_is_logged_as_responses_stream() {
    assert_eq!(
        captured_stream_outcome_surface(WireMode::Responses)
            .await
            .as_deref(),
        Some("gateway_responses_stream")
    );
}

#[tokio::test]
async fn stream_outcome_for_native_wire_is_logged_as_native_chat() {
    assert_eq!(
        captured_stream_outcome_surface(WireMode::Native)
            .await
            .as_deref(),
        Some("gateway_native_chat")
    );
}

#[tokio::test]
async fn stream_open_failure_uses_the_responses_stream_surface_for_responses() {
    let (capture, calls, last_surface, last_payload) = CaptureAdmin::new(CaptureMode::Ok);
    let admin: Arc<dyn AdminClient> = Arc::new(capture);
    enqueue_openai_stream_open_failure_request_log(
        admin,
        &sample_authed(),
        &sample_model(),
        Uuid::from_u128(72),
        RequestLogSurface::ResponsesStream,
        7,
    );
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert_eq!(
        last_surface.lock().expect("lock").as_deref(),
        Some("gateway_responses_stream")
    );
    let payload = last_payload.lock().expect("lock").clone().expect("payload");
    assert_eq!(
        payload.get("errorCode").and_then(Value::as_str),
        Some("stream_open_failed")
    );
    assert_eq!(
        payload.get("outcome").and_then(Value::as_str),
        Some("provider_error")
    );
}

#[tokio::test]
async fn stream_open_failure_uses_the_chat_stream_surface_for_chat() {
    let (capture, calls, last_surface, _) = CaptureAdmin::new(CaptureMode::Ok);
    let admin: Arc<dyn AdminClient> = Arc::new(capture);
    enqueue_openai_stream_open_failure_request_log(
        admin,
        &sample_authed(),
        &sample_model(),
        Uuid::from_u128(73),
        RequestLogSurface::ChatStream,
        7,
    );
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert_eq!(
        last_surface.lock().expect("lock").as_deref(),
        Some("gateway_chat_stream")
    );
}

#[tokio::test]
async fn buffered_outcome_for_chat_nonstream_is_logged_as_gateway_chat() {
    let (capture, calls, last_surface, _) = CaptureAdmin::new(CaptureMode::Ok);
    let admin: Arc<dyn AdminClient> = Arc::new(capture);
    enqueue_buffered_outcome_request_log(
        admin,
        RequestLogScope {
            authed: &sample_authed(),
            selected: &sample_model(),
            request_id: Uuid::from_u128(74),
            surface: RequestLogSurface::ChatNonstream,
        },
        &Ok(sample_buffered_ok()),
        5,
    );
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert_eq!(
        last_surface.lock().expect("lock").as_deref(),
        Some("gateway_chat")
    );
}

#[test]
fn compaction_request_log_is_recorded_on_the_surface_that_ran_it() {
    let failed = build_compaction_request_log(
        RequestLogScope {
            authed: &sample_authed(),
            selected: &sample_model(),
            request_id: Uuid::from_u128(75),
            surface: RequestLogSurface::SessionSummarize,
        },
        AuditOutcome::Error,
        9,
        11,
        7,
    );
    assert_eq!(failed.source_surface, "gateway_session_summarize");
    assert_eq!(failed.error_code.as_deref(), Some(COMPACTION_ERROR_CODE));
    assert!(failed.input_tokens.is_none());
    assert!(failed.output_tokens.is_none());

    for surface in [
        RequestLogSurface::SessionSummarize,
        RequestLogSurface::NativeChat,
        RequestLogSurface::ChatStream,
    ] {
        let ok = build_compaction_request_log(
            RequestLogScope {
                authed: &sample_authed(),
                selected: &sample_model(),
                request_id: Uuid::from_u128(76),
                surface,
            },
            AuditOutcome::Success,
            9,
            11,
            7,
        );
        assert_eq!(ok.source_surface, surface.as_str());
        assert_eq!(ok.outcome, "ok");
        assert_eq!(ok.error_code, None);
        assert_eq!((ok.input_tokens, ok.output_tokens), (Some(11), Some(7)));
    }
}

#[test]
fn responses_stream_token_fields_follow_the_responses_stream_capability() {
    assert_eq!(
        crate::routes::chat::usage_cost_policy::token_fields_for_safe_request_log(
            "openai",
            RequestLogSurface::ResponsesStream,
            11,
            7,
        ),
        (Some(11), Some(7))
    );
    assert_eq!(
        crate::routes::chat::usage_cost_policy::token_fields_for_safe_request_log(
            "custom_http",
            RequestLogSurface::ResponsesStream,
            11,
            7,
        ),
        (None, None)
    );
}

#[test]
fn safe_provider_helper_builds_allowlisted_success_without_raw_fields() {
    let record = build_safe_provider_request_log(
        RequestLogScope {
            authed: &sample_authed(),
            selected: &sample_model(),
            request_id: Uuid::from_u128(51),
            surface: RequestLogSurface::Embeddings,
        },
        RequestLogResult {
            outcome: "ok",
            error_class: "none",
            error_code: None,
            latency_ms: Some(11),
            input_tokens: Some(5),
            output_tokens: Some(0),
        },
        None,
    );
    assert_eq!(record.source_surface, "gateway_embeddings");
    assert_eq!(record.outcome, "ok");
    let object = serde_json::to_value(&record)
        .expect("json")
        .as_object()
        .expect("object")
        .clone();
    for forbidden in [
        "prompt",
        "completion",
        "messages",
        "body",
        "request_body",
        "response_body",
        "tool_args",
        "embedding",
        "embeddings",
        "vector",
        "raw_provider_error",
        "authorization",
        "cookie",
        "session_token",
        "full_integration_key",
        "metadata",
    ] {
        assert!(
            !object.contains_key(forbidden),
            "forbidden field present: {forbidden}"
        );
    }
    let serialized = serde_json::to_string(&record).expect("string");
    assert!(!serialized.contains("SECRET"));
    assert!(!serialized.contains("igk_"));
    assert!(!serialized.contains("sk-"));
}

#[test]
fn safe_provider_helper_builds_safe_provider_error_metadata() {
    let record = build_safe_provider_request_log(
        RequestLogScope {
            authed: &sample_authed(),
            selected: &sample_model(),
            request_id: Uuid::from_u128(52),
            surface: RequestLogSurface::ResponsesNonstream,
        },
        RequestLogResult {
            outcome: "provider_error",
            error_class: "provider",
            error_code: Some("buffered_outcome"),
            latency_ms: Some(9),
            input_tokens: None,
            output_tokens: None,
        },
        Some(true),
    );
    assert_eq!(record.outcome, "provider_error");
    assert_eq!(record.error_class, "provider");
    assert_eq!(record.error_code.as_deref(), Some("buffered_outcome"));
    assert_eq!(record.failover_used, Some(true));
    assert_eq!(record.source_surface, "gateway_responses");
}

#[tokio::test]
async fn enqueue_safe_provider_skips_non_allowlisted_without_admin_call() {
    let (capture, calls, _, _) = CaptureAdmin::new(CaptureMode::Ok);
    let admin: Arc<dyn AdminClient> = Arc::new(capture);
    let mut record = sample_record();
    record.source_surface = "not_allowlisted".into();
    enqueue_safe_provider_request_log(admin, record);
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(calls.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn enqueue_safe_provider_fail_soft_on_admin_error() {
    let (capture, calls, last_surface, _) = CaptureAdmin::new(CaptureMode::Err);
    let admin: Arc<dyn AdminClient> = Arc::new(capture);
    let record = build_safe_provider_request_log(
        RequestLogScope {
            authed: &sample_authed(),
            selected: &sample_model(),
            request_id: Uuid::from_u128(53),
            surface: RequestLogSurface::Embeddings,
        },
        RequestLogResult {
            outcome: "ok",
            error_class: "none",
            error_code: None,
            latency_ms: Some(3),
            input_tokens: Some(1),
            output_tokens: Some(0),
        },
        None,
    );
    enqueue_safe_provider_request_log(admin, record);
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert_eq!(
        last_surface.lock().expect("lock").as_deref(),
        Some("gateway_embeddings")
    );
}

#[tokio::test]
async fn embeddings_migrated_path_preserves_row_shape_single_enqueue() {
    let (capture, calls, last_surface, last_payload) = CaptureAdmin::new(CaptureMode::Ok);
    let admin: Arc<dyn AdminClient> = Arc::new(capture);
    enqueue_embeddings_outcome_request_log(
        admin,
        &sample_authed(),
        &sample_model(),
        Uuid::from_u128(54),
        AuditOutcome::Success,
        18,
        Some(33),
    );
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert_eq!(
        last_surface.lock().expect("lock").as_deref(),
        Some("gateway_embeddings")
    );
    let payload = last_payload.lock().expect("lock").clone().expect("payload");
    let object = payload.as_object().expect("object");
    assert_eq!(
        object.get("sourceSurface"),
        Some(&Value::String("gateway_embeddings".into()))
    );
    assert_eq!(object.get("outcome"), Some(&Value::String("ok".into())));
    assert_eq!(object.get("inputTokens"), Some(&Value::from(33)));
    assert_eq!(object.get("outputTokens"), Some(&Value::from(0)));
    assert!(!object.contains_key("embedding"));
    assert!(!object.contains_key("vector"));
    assert!(!object.contains_key("prompt"));
}

#[test]
fn safe_provider_helper_rejects_arbitrary_metadata_bag_shape() {
    let record = build_safe_provider_request_log(
        RequestLogScope {
            authed: &sample_authed(),
            selected: &sample_model(),
            request_id: Uuid::from_u128(60),
            surface: RequestLogSurface::ResponsesNonstream,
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
    let object = serde_json::to_value(&record)
        .expect("json")
        .as_object()
        .expect("object")
        .clone();
    for forbidden in [
        "metadata",
        "extra",
        "attrs",
        "attributes",
        "raw",
        "payload",
        "request",
        "response",
        "headers",
        "authorization",
    ] {
        assert!(
            !object.contains_key(forbidden),
            "forbidden field present: {forbidden}"
        );
    }
}

#[tokio::test]
async fn enqueue_buffered_uses_shared_safe_helper_path() {
    let (capture, calls, last_surface, last_payload) = CaptureAdmin::new(CaptureMode::Ok);
    let admin: Arc<dyn AdminClient> = Arc::new(capture);
    enqueue_buffered_outcome_request_log(
        admin,
        RequestLogScope {
            authed: &sample_authed(),
            selected: &sample_model(),
            request_id: Uuid::from_u128(61),
            surface: RequestLogSurface::ResponsesNonstream,
        },
        &Ok(sample_buffered_ok()),
        5,
    );
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert_eq!(
        last_surface.lock().expect("lock").as_deref(),
        Some("gateway_responses")
    );
    let payload = last_payload.lock().expect("lock").clone().expect("payload");
    let object = payload.as_object().expect("object");
    assert!(!object.contains_key("metadata"));
    assert!(!object.contains_key("prompt"));
    assert!(!object.contains_key("tool_args"));
}
