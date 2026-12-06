use super::*;

const STREAMING: &str = super::STREAMING_SOURCE;
const CHAT_MOD: &str = include_str!("mod.rs");
const PREPARE: &str = include_str!("prepare.rs");
const RESPONSES: &str = include_str!("../responses.rs");

fn wire(event: &Event) -> String {
    format!("{event:?}")
}

async fn drain(mut rx: mpsc::Receiver<std::result::Result<Event, Infallible>>) -> Vec<String> {
    let mut out = Vec::new();
    while let Ok(Some(Ok(event))) =
        tokio::time::timeout(std::time::Duration::from_millis(50), rx.recv()).await
    {
        out.push(wire(&event));
    }
    out
}

fn test_meta() -> compat::ResponsesSseMeta {
    compat::ResponsesSseMeta::new(
        Uuid::now_v7(),
        Uuid::now_v7(),
        "gpt-5".into(),
        std::sync::Arc::default(),
    )
}

fn function_body(source: &str, signature: &str) -> String {
    let source = source.replace("\r\n", "\n");
    let start = source.find(signature).expect("function present");
    let rest = &source[start..];
    let end = rest.find("\n}\n").map_or(rest.len(), |index| index + 2);
    rest[..end].to_string()
}

#[tokio::test]
async fn a_native_stream_gets_a_named_compaction_event() {
    let (tx, rx) = mpsc::channel(8);
    emit_compaction_notice(&tx, WireMode::Native, true).await;
    drop(tx);
    let events = drain(rx).await;
    assert_eq!(events.len(), 1);
    assert!(
        events[0].contains("event: session.context.compacted"),
        "{}",
        events[0]
    );
    assert!(
        events[0].contains(crate::session_compaction::COMPACTED_NOTICE),
        "{}",
        events[0]
    );
}

#[tokio::test]
async fn openai_compatible_and_responses_streams_never_get_a_foreign_event() {
    for mode in [WireMode::OpenAi, WireMode::Responses] {
        let (tx, rx) = mpsc::channel(8);
        emit_compaction_notice(&tx, mode, true).await;
        drop(tx);
        assert!(drain(rx).await.is_empty());
    }
    let (tx, rx) = mpsc::channel(8);
    emit_compaction_notice(&tx, WireMode::Native, false).await;
    drop(tx);
    assert!(drain(rx).await.is_empty());
}

#[test]
fn every_wire_format_carries_the_compaction_header_only_when_compacted() {
    let compacted = with_compaction_notice(
        axum::response::Response::new(axum::body::Body::empty()),
        true,
    );
    assert_eq!(
        compacted
            .headers()
            .get(COMPACTION_HEADER)
            .and_then(|value| value.to_str().ok()),
        Some("true")
    );
    let untouched = with_compaction_notice(
        axum::response::Response::new(axum::body::Body::empty()),
        false,
    );
    assert!(untouched.headers().get(COMPACTION_HEADER).is_none());
}

#[test]
fn the_compaction_event_is_sent_before_the_upstream_is_streamed() {
    let start = function_body(STREAMING, "pub(crate) async fn start_stream(");
    let notice = start
        .find("emit_compaction_notice(&sse_tx, params.wire_mode, compacted)")
        .expect("start_stream emits the notice");
    let spawn = start
        .find("lifecycle.spawn(stream_and_persist(")
        .expect("start_stream spawns the stream");
    assert!(notice < spawn);
    assert!(start.contains("with_compaction_notice("));

    let agentic = function_body(STREAMING, "pub(crate) async fn run_agentic_response(");
    let notice = agentic
        .find("emit_compaction_notice(&sse_tx, wire_mode_task, params_for_task.compacted)")
        .expect("agentic stream emits the notice");
    let loop_start = agentic
        .find("let agent_loop = run_agentic_loop(params_for_task.clone()")
        .expect("agentic loop");
    assert!(notice < loop_start);
    assert_eq!(agentic.matches("with_compaction_notice(").count(), 2);

    assert!(CHAT_MOD.contains("with_compaction_notice(Json(json).into_response(), ns_compacted)"));
    assert!(RESPONSES.contains("crate::routes::chat::with_compaction_notice("));
}

#[test]
fn prepare_splices_the_trigger_turn_unless_the_client_compacts_itself() {
    let prepare = function_body(PREPARE, "pub(crate) async fn prepare_start_stream_params(");
    let persist_user = prepare
        .find("persist_message(")
        .expect("user message persisted");
    let sweep = prepare
        .find("crate::session_retention::spawn_sweep(")
        .expect("retention sweep");
    let compaction = prepare
        .find("crate::session_compaction::compact_for_turn(")
        .expect("compaction for the turn");
    let wiki = prepare
        .find("wiki.fetch_context(crate::wiki_seam::WikiContextQuery {")
        .expect("wiki fetch");
    assert!(
        persist_user < sweep,
        "the sweep starts only once the user message is stored"
    );
    assert!(
        prepare.contains(
            "        Some(body.session_id),\n    );\n\n    let (user_messages, compacted)"
        )
    );
    assert!(
        compaction < wiki,
        "the splice keeps the wiki block added afterwards"
    );
    assert!(prepare.contains("let client_owns_compaction = body.client_compaction;"));
    assert!(prepare.contains("        client_owns_compaction,\n        user_messages,"));
    assert!(prepare.contains("content_scanner: content_scanner.as_deref(),"));
    assert!(prepare.contains("        compacted,\n    })"));
}

#[test]
fn only_a_turn_body_that_names_client_compaction_leaves_compaction_to_the_client() {
    use ellmgate_gateway_api::turn::{TurnCompaction, TurnRequest};
    let session = uuid::Uuid::now_v7();
    let engine = TurnRequest {
        compaction: TurnCompaction::Client,
        ..TurnRequest::new("m", Vec::new())
    };
    assert!(crate::routes::chat::turn_request::turn_body(session, engine).client_compaction);
    let webui = TurnRequest::new("m", Vec::new());
    assert!(!crate::routes::chat::turn_request::turn_body(session, webui).client_compaction);
    let parsed: TurnRequest =
        serde_json::from_str(r#"{"model":"m","messages":[],"compaction":"client"}"#)
            .expect("parsed");
    assert_eq!(parsed.compaction, TurnCompaction::Client);
    assert!(
        serde_json::from_str::<TurnRequest>(r#"{"model":"m","messages":[],"compaction":"self"}"#)
            .is_err()
    );
}

#[tokio::test]
async fn a_native_mid_stream_overflow_reads_as_the_shared_message_and_code() {
    for mode in [WireMode::Native, WireMode::OpenAi] {
        let (tx, rx) = mpsc::channel(8);
        emit_context_overflow_error(Some(&tx), mode, None).await;
        drop(tx);
        let events = drain(rx).await;
        assert_eq!(events.len(), 1);
        assert_eq!(
            events[0].contains("event: turn.failed"),
            mode == WireMode::Native,
            "{}",
            events[0]
        );
        assert!(events[0].contains(crate::error::CONTEXT_OVERFLOW_MESSAGE));
        assert!(events[0].contains("context_length_exceeded"));
        assert!(!events[0].contains("provider error"));
    }
}

#[tokio::test]
async fn an_agentic_stream_overflow_reaches_native_and_openai_clients_with_the_code() {
    for mode in [WireMode::Native, WireMode::OpenAi] {
        let (tx, rx) = mpsc::channel(8);
        emit_agentic_failure(
            &tx,
            &test_meta(),
            mode,
            &GatewayError::ContextWindowExceeded,
        )
        .await;
        drop(tx);
        let events = drain(rx).await;
        assert_eq!(events.len(), 1, "{mode:?}");
        assert_eq!(
            events[0].contains("event: turn.failed"),
            mode == WireMode::Native,
            "{}",
            events[0]
        );
        assert!(events[0].contains(crate::error::CONTEXT_OVERFLOW_MESSAGE));
        assert!(events[0].contains("context_length_exceeded"));
    }
}

#[tokio::test]
async fn an_agentic_openai_stream_failure_is_never_an_empty_stream() {
    let (tx, rx) = mpsc::channel(8);
    emit_agentic_failure(
        &tx,
        &test_meta(),
        WireMode::OpenAi,
        &GatewayError::ServiceUnavailable,
    )
    .await;
    drop(tx);
    let events = drain(rx).await;
    assert_eq!(events.len(), 1);
    assert!(!events[0].contains("event:"), "{}", events[0]);
    assert!(events[0].contains("api_error"), "{}", events[0]);
    assert!(events[0].contains("service_unavailable"), "{}", events[0]);
    assert!(!events[0].contains("context_length_exceeded"));
}

#[test]
fn the_agentic_task_reports_every_failure_through_the_shared_helper() {
    let agentic = function_body(STREAMING, "pub(crate) async fn run_agentic_response(");
    assert!(agentic.contains("emit_agentic_failure(\n                    &sse_tx,\n                    &agentic_responses_meta(&params_for_task),\n                    wire_mode_task,\n                    &error,"));
    assert!(!agentic.contains("if wire_mode_task == WireMode::Native"));
    assert!(
        agentic_failure_payload(WireMode::Responses, &GatewayError::ContextWindowExceeded)
            .is_none()
    );
}

#[tokio::test]
async fn a_responses_mid_stream_overflow_uses_the_openai_error_code() {
    let state = ResponsesStreamState::new(test_meta());
    let (tx, rx) = mpsc::channel(8);
    emit_context_overflow_error(Some(&tx), WireMode::Responses, Some(&state)).await;
    drop(tx);
    let events = drain(rx).await.join("\n");
    let error = events.find("event: error").expect("error event");
    let failed = events.find("event: response.failed").expect("failed event");
    assert!(error < failed);
    assert_eq!(events.matches("context_length_exceeded").count(), 2);
    assert!(events.contains(crate::error::CONTEXT_OVERFLOW_MESSAGE));
    assert!(!events.contains("server_error"));
}

#[test]
fn the_mid_stream_branch_flags_the_overflow_for_buffered_callers() {
    let persist = function_body(STREAMING, "async fn stream_and_persist(");
    let flag = persist
        .find("if matches!(e, ProviderError::ContextWindowExceeded) {\n                    context_overflow = true;")
        .expect("overflow branch");
    let generic = persist[flag..]
        .find("emit_provider_failure(")
        .expect("generic error after overflow branch");
    assert!(generic > 0);
    assert!(
        persist.contains("            context_overflow,\n            wire_model: ctx.wire_model,")
    );
    for source in [CHAT_MOD, RESPONSES, STREAMING] {
        assert!(
            source.contains("if outcome.context_overflow {")
                && source.contains("return Err(GatewayError::ContextWindowExceeded);"),
            "every buffered caller maps the flag to the overflow error"
        );
    }
}

#[tokio::test]
async fn an_overflow_at_stream_open_maps_to_the_400_in_both_openai_formats_and_native() {
    let error = map_provider_err(&ProviderError::ContextWindowExceeded);
    assert!(matches!(error, GatewayError::ContextWindowExceeded));
    let openai = map_provider_err(&ProviderError::ContextWindowExceeded)
        .into_response_for(gateway_core::error_family::ErrorFamily::OpenAi);
    assert_eq!(openai.status(), axum::http::StatusCode::BAD_REQUEST);
    let bytes = axum::body::to_bytes(openai.into_body(), usize::MAX)
        .await
        .expect("body");
    let body: serde_json::Value = serde_json::from_slice(&bytes).expect("json");
    assert_eq!(body["error"]["code"], "context_length_exceeded");
    assert_eq!(body["error"]["type"], "invalid_request_error");
    assert_eq!(
        body["error"]["message"],
        crate::error::CONTEXT_OVERFLOW_MESSAGE
    );

    let native = map_provider_err(&ProviderError::ContextWindowExceeded)
        .into_response_for(gateway_core::error_family::ErrorFamily::House);
    assert_eq!(native.status(), axum::http::StatusCode::BAD_REQUEST);
    assert_eq!(
        native
            .headers()
            .get("x-ellmgate-error-code")
            .and_then(|value| value.to_str().ok()),
        Some("context_length_exceeded")
    );
}
