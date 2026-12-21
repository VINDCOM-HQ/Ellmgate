use super::*;

#[test]
fn builds_responses_surface_safe_metadata_only() {
    let record = build_openai_nonstream_request_log_for_surface(
        RequestLogScope {
            authed: &sample_authed(),
            selected: &sample_model(),
            request_id: Uuid::from_u128(9),
            surface: RequestLogSurface::ResponsesNonstream,
        },
        RequestLogResult {
            outcome: "ok",
            error_class: "none",
            error_code: None,
            latency_ms: Some(20),
            input_tokens: Some(11),
            output_tokens: Some(7),
        },
    );
    let json = serde_json::to_value(&record).expect("serialize");
    let object = json.as_object().expect("object");
    assert_eq!(
        object.get("sourceSurface"),
        Some(&Value::String("gateway_responses".into()))
    );
    assert_eq!(object.get("outcome"), Some(&Value::String("ok".into())));
    assert_eq!(
        object.get("provider"),
        Some(&Value::String("openai".into()))
    );
    assert_eq!(object.get("model"), Some(&Value::String("gpt-4o".into())));
    assert_eq!(object.get("inputTokens"), Some(&Value::from(11)));
    assert_eq!(object.get("outputTokens"), Some(&Value::from(7)));
    assert_eq!(object.get("totalTokens"), Some(&Value::from(18)));
    for forbidden in [
        "input",
        "instructions",
        "text",
        "messages",
        "prompt",
        "completion",
        "body",
        "request_body",
        "response_body",
        "provider_payload",
        "tool_calls",
        "tool_args",
        "toolArgs",
        "tool_call_arguments",
        "authorization",
        "cookie",
        "cookies",
        "session_token",
        "refresh_token",
        "full_integration_key",
        "igk_",
        "provider_secret",
        "provider_api_key",
        "raw_provider_error",
        "raw_provider_error_payload",
        "secrets",
        "cost",
        "estimated_cost",
        "cache",
        "failover",
        "metadata",
        "payload",
        "actor_email",
        "email",
        "unredacted_email",
    ] {
        assert!(
            !object.contains_key(forbidden),
            "forbidden field present: {forbidden}"
        );
    }
    let serialized = serde_json::to_string(&record).expect("string");
    assert!(!serialized.contains("igk_"));
    assert!(!serialized.contains("sk-"));
    assert!(!serialized.contains("@"));
    assert!(!serialized.contains("Authorization"));
    assert!(!serialized.contains("cookie"));
    assert!(!serialized.contains("instructions"));
    assert!(!serialized.contains("SECRET_INPUT"));
    assert!(!serialized.contains("cost"));
    assert!(!serialized.contains("cache"));
    assert!(!serialized.contains("failover"));
}

#[tokio::test]
async fn enqueue_buffered_success_uses_gateway_responses_surface() {
    let (capture, calls, last_surface, last_payload) = CaptureAdmin::new(CaptureMode::Ok);
    let admin: Arc<dyn AdminClient> = Arc::new(capture);
    let buffered: Result<crate::routes::chat::BufferedChatOutcome> = Ok(sample_buffered_ok());
    enqueue_buffered_outcome_request_log(
        admin,
        RequestLogScope {
            authed: &sample_authed(),
            selected: &sample_model(),
            request_id: Uuid::from_u128(3),
            surface: RequestLogSurface::ResponsesNonstream,
        },
        &buffered,
        33,
    );
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert_eq!(
        last_surface.lock().expect("lock").as_deref(),
        Some("gateway_responses")
    );
    let payload = last_payload.lock().expect("lock").clone().expect("payload");
    let object = payload.as_object().expect("object");
    assert_eq!(
        object.get("sourceSurface"),
        Some(&Value::String("gateway_responses".into()))
    );
    assert_eq!(object.get("outcome"), Some(&Value::String("ok".into())));
    assert_eq!(object.get("latencyMs"), Some(&Value::from(33)));
    assert_eq!(object.get("inputTokens"), Some(&Value::from(11)));
    assert_eq!(object.get("outputTokens"), Some(&Value::from(7)));
    for forbidden in [
        "input",
        "instructions",
        "text",
        "messages",
        "body",
        "tool_calls",
        "tool_args",
        "authorization",
        "cookie",
        "session_token",
        "full_integration_key",
        "raw_provider_error",
        "cost",
        "cache",
        "failover",
    ] {
        assert!(
            !object.contains_key(forbidden),
            "forbidden field present: {forbidden}"
        );
    }
}

#[tokio::test]
async fn enqueue_buffered_error_uses_gateway_responses_surface() {
    let (capture, calls, last_surface, last_payload) = CaptureAdmin::new(CaptureMode::Err);
    let admin: Arc<dyn AdminClient> = Arc::new(capture);
    let buffered: Result<crate::routes::chat::BufferedChatOutcome> = Err(GatewayError::Internal(
        anyhow::anyhow!("provider boom SECRET_RAW_PROVIDER_ERROR sk-leaked"),
    ));
    enqueue_buffered_outcome_request_log(
        admin,
        RequestLogScope {
            authed: &sample_authed(),
            selected: &sample_model(),
            request_id: Uuid::from_u128(4),
            surface: RequestLogSurface::ResponsesNonstream,
        },
        &buffered,
        12,
    );
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert_eq!(
        last_surface.lock().expect("lock").as_deref(),
        Some("gateway_responses")
    );
    let payload = last_payload.lock().expect("lock").clone().expect("payload");
    let serialized = payload.to_string();
    assert!(!serialized.contains("SECRET_RAW_PROVIDER_ERROR"));
    assert!(!serialized.contains("sk-leaked"));
    assert!(!serialized.contains("provider boom"));
    let object = payload.as_object().expect("object");
    assert_eq!(
        object.get("outcome"),
        Some(&Value::String("gateway_error".into()))
    );
    assert_eq!(
        object.get("errorClass"),
        Some(&Value::String("internal".into()))
    );
    assert!(object.get("inputTokens").is_none());
    assert!(object.get("outputTokens").is_none());
    assert!(object.get("totalTokens").is_none());
}

#[tokio::test]
async fn enqueue_buffered_returns_immediately_when_admin_hangs() {
    let (capture, calls, _, _) = CaptureAdmin::new(CaptureMode::Hang);
    let admin: Arc<dyn AdminClient> = Arc::new(capture);
    let buffered: Result<crate::routes::chat::BufferedChatOutcome> = Ok(sample_buffered_ok());
    let started = Instant::now();
    enqueue_buffered_outcome_request_log(
        admin,
        RequestLogScope {
            authed: &sample_authed(),
            selected: &sample_model(),
            request_id: Uuid::from_u128(6),
            surface: RequestLogSurface::ResponsesNonstream,
        },
        &buffered,
        9,
    );
    assert!(started.elapsed() < Duration::from_millis(200));
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(calls.load(Ordering::SeqCst) >= 1);
}

#[tokio::test]
async fn enqueue_buffered_disabled_skips_admin_for_responses_surface() {
    let (capture, calls, _, last_payload) = CaptureAdmin::new(CaptureMode::Ok);
    let admin: Arc<dyn AdminClient> = Arc::new(capture);
    let record = build_openai_nonstream_request_log_for_surface(
        RequestLogScope {
            authed: &sample_authed(),
            selected: &sample_model(),
            request_id: Uuid::from_u128(7),
            surface: RequestLogSurface::ResponsesNonstream,
        },
        RequestLogResult {
            outcome: "ok",
            error_class: "none",
            error_code: None,
            latency_ms: Some(5),
            input_tokens: Some(1),
            output_tokens: Some(1),
        },
    );
    enqueue_openai_nonstream_request_log_with(admin.clone(), record.clone(), false);
    for raw in ["false", "0", "off", "no", "FALSE", "Off", "NO"] {
        assert!(!request_log_enabled_from(Some(raw)));
    }
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(calls.load(Ordering::SeqCst), 0);
    assert!(last_payload.lock().expect("lock").is_none());
}

#[tokio::test]
async fn enqueue_buffered_responses_excludes_outcome_text_and_tool_args() {
    let (capture, calls, _, last_payload) = CaptureAdmin::new(CaptureMode::Ok);
    let admin: Arc<dyn AdminClient> = Arc::new(capture);
    let buffered: Result<crate::routes::chat::BufferedChatOutcome> =
        Ok(crate::routes::chat::BufferedChatOutcome {
            assistant_message_id: None,
            reasoning: None,
            text: "SECRET_RESPONSE_TEXT_DO_NOT_LOG".into(),
            tool_calls: vec![crate::providers::ToolCall {
                id: "call_secret".into(),
                r#type: "function".into(),
                function: crate::providers::ToolCallFunction {
                    name: "run".into(),
                    arguments: "{\"cmd\":\"SECRET_TOOL_ARGS\"}".into(),
                },
            }],
            prompt_tokens: 11,
            completion_tokens: 7,
            cached_tokens: 0,
            reasoning_tokens: 0,
            outcome: AuditOutcome::Success,
            errored: false,
            error_detail: None,
            provider_error: None,
            context_overflow: false,
            wire_model: "openai/gpt-4o".into(),
            finish_reason: "stop".into(),
            text_already_streamed: false,
            refusal_class: None,
            policy_hold: None,
        });
    enqueue_buffered_outcome_request_log(
        admin,
        RequestLogScope {
            authed: &sample_authed(),
            selected: &sample_model(),
            request_id: Uuid::from_u128(8),
            surface: RequestLogSurface::ResponsesNonstream,
        },
        &buffered,
        44,
    );
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    let payload = last_payload.lock().expect("lock").clone().expect("payload");
    let serialized = payload.to_string();
    assert!(!serialized.contains("SECRET_RESPONSE_TEXT_DO_NOT_LOG"));
    assert!(!serialized.contains("SECRET_TOOL_ARGS"));
    assert!(!serialized.contains("call_secret"));
    assert!(!serialized.contains("tool_calls"));
    assert!(!serialized.contains("instructions"));
    let object = payload.as_object().expect("object");
    assert!(!object.contains_key("input"));
    assert!(!object.contains_key("text"));
    assert!(!object.contains_key("messages"));
    assert!(!object.contains_key("tool_args"));
}

#[test]
fn builds_embeddings_surface_safe_metadata_only() {
    let record = build_openai_nonstream_request_log_for_surface(
        RequestLogScope {
            authed: &sample_authed(),
            selected: &sample_model(),
            request_id: Uuid::from_u128(21),
            surface: RequestLogSurface::Embeddings,
        },
        RequestLogResult {
            outcome: "ok",
            error_class: "none",
            error_code: None,
            latency_ms: Some(15),
            input_tokens: Some(42),
            output_tokens: Some(0),
        },
    );
    let json = serde_json::to_value(&record).expect("serialize");
    let object = json.as_object().expect("object");
    assert_eq!(
        object.get("sourceSurface"),
        Some(&Value::String("gateway_embeddings".into()))
    );
    assert_eq!(object.get("outcome"), Some(&Value::String("ok".into())));
    assert_eq!(
        object.get("provider"),
        Some(&Value::String("openai".into()))
    );
    assert_eq!(object.get("model"), Some(&Value::String("gpt-4o".into())));
    assert_eq!(object.get("inputTokens"), Some(&Value::from(42)));
    assert_eq!(object.get("outputTokens"), Some(&Value::from(0)));
    assert_eq!(object.get("totalTokens"), Some(&Value::from(42)));
    for forbidden in [
        "input",
        "inputs",
        "embedding",
        "embeddings",
        "vector",
        "vectors",
        "dimensions",
        "encoding_format",
        "messages",
        "prompt",
        "completion",
        "body",
        "request_body",
        "response_body",
        "provider_payload",
        "authorization",
        "cookie",
        "cookies",
        "session_token",
        "full_integration_key",
        "provider_secret",
        "raw_provider_error",
        "secrets",
        "cost",
        "estimated_cost",
        "cache",
        "failover",
        "metadata",
        "payload",
        "actor_email",
        "email",
    ] {
        assert!(
            !object.contains_key(forbidden),
            "forbidden field present: {forbidden}"
        );
    }
    let serialized = serde_json::to_string(&record).expect("string");
    assert!(!serialized.contains("SECRET_EMBED_INPUT"));
    assert!(!serialized.contains("[0.1,0.2]"));
    assert!(!serialized.contains("igk_"));
    assert!(!serialized.contains("sk-"));
    assert!(!serialized.contains("cost"));
    assert!(!serialized.contains("cache"));
    assert!(!serialized.contains("failover"));
    assert!(!serialized.contains("dimensions"));
}

#[tokio::test]
async fn enqueue_embeddings_success_uses_gateway_embeddings_surface() {
    let (capture, calls, last_surface, last_payload) = CaptureAdmin::new(CaptureMode::Ok);
    let admin: Arc<dyn AdminClient> = Arc::new(capture);
    enqueue_embeddings_outcome_request_log(
        admin,
        &sample_authed(),
        &sample_model(),
        Uuid::from_u128(22),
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
    let serialized = payload.to_string();
    assert!(!serialized.contains("SECRET_EMBED_INPUT"));
    assert!(!serialized.contains("\"embedding\""));
    assert!(!serialized.contains("vector"));
    assert!(!serialized.contains("dimensions"));
    assert!(!object.contains_key("embedding"));
    assert!(!object.contains_key("embeddings"));
    assert!(!object.contains_key("input"));
    assert!(!object.contains_key("vector"));
    assert!(!object.contains_key("dimensions"));
}

#[tokio::test]
async fn enqueue_embeddings_error_logs_safe_outcome_only() {
    let (capture, calls, last_surface, last_payload) = CaptureAdmin::new(CaptureMode::Ok);
    let admin: Arc<dyn AdminClient> = Arc::new(capture);
    enqueue_embeddings_outcome_request_log(
        admin,
        &sample_authed(),
        &sample_model(),
        Uuid::from_u128(23),
        AuditOutcome::Error,
        9,
        None,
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
        object.get("outcome"),
        Some(&Value::String("provider_error".into()))
    );
    assert_eq!(
        object.get("errorClass"),
        Some(&Value::String("provider".into()))
    );
    assert!(object.get("inputTokens").is_none() || object.get("inputTokens") == Some(&Value::Null));
    assert!(
        object.get("outputTokens").is_none() || object.get("outputTokens") == Some(&Value::Null)
    );
    assert!(!payload.to_string().contains("raw_provider_error"));
}

#[tokio::test]
async fn enqueue_embeddings_returns_immediately_when_admin_hangs() {
    let (capture, calls, _, _) = CaptureAdmin::new(CaptureMode::Hang);
    let admin: Arc<dyn AdminClient> = Arc::new(capture);
    let started = Instant::now();
    enqueue_embeddings_outcome_request_log(
        admin,
        &sample_authed(),
        &sample_model(),
        Uuid::from_u128(24),
        AuditOutcome::Success,
        12,
        Some(5),
    );
    assert!(started.elapsed() < Duration::from_millis(200));
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn enqueue_embeddings_admin_error_is_fail_soft() {
    let (capture, calls, _, _) = CaptureAdmin::new(CaptureMode::Err);
    let admin: Arc<dyn AdminClient> = Arc::new(capture);
    enqueue_embeddings_outcome_request_log(
        admin,
        &sample_authed(),
        &sample_model(),
        Uuid::from_u128(25),
        AuditOutcome::Success,
        12,
        Some(5),
    );
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn enqueue_embeddings_disabled_skips_admin_write() {
    let (capture, calls, _, last_payload) = CaptureAdmin::new(CaptureMode::Ok);
    let admin: Arc<dyn AdminClient> = Arc::new(capture);
    let record = build_openai_nonstream_request_log_for_surface(
        RequestLogScope {
            authed: &sample_authed(),
            selected: &sample_model(),
            request_id: Uuid::from_u128(26),
            surface: RequestLogSurface::Embeddings,
        },
        RequestLogResult {
            outcome: "ok",
            error_class: "none",
            error_code: None,
            latency_ms: Some(5),
            input_tokens: Some(1),
            output_tokens: Some(0),
        },
    );
    enqueue_openai_nonstream_request_log_with(admin.clone(), record.clone(), false);
    for raw in ["false", "0", "off", "no", "FALSE", "Off", "NO"] {
        assert!(!request_log_enabled_from(Some(raw)));
    }
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(calls.load(Ordering::SeqCst), 0);
    assert!(last_payload.lock().expect("lock").is_none());
}
