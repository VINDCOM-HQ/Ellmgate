use super::*;
use axum::http::StatusCode;

const AGENTIC: &str = include_str!("agentic.rs");

async fn frames(mut rx: mpsc::Receiver<std::result::Result<Event, Infallible>>) -> Vec<String> {
    let mut out = Vec::new();
    while let Ok(Some(Ok(event))) =
        tokio::time::timeout(std::time::Duration::from_millis(50), rx.recv()).await
    {
        out.push(format!("{event:?}"));
    }
    out
}

#[tokio::test]
async fn house_tool_events_reach_native_clients_only() {
    for (mode, expected) in [
        (WireMode::Native, 1),
        (WireMode::OpenAi, 0),
        (WireMode::Responses, 0),
    ] {
        let (tx, rx) = mpsc::channel(8);
        let sink = ToolEventSink::for_wire(Some(&tx), mode);
        assert!(sink.streaming, "{mode:?}");
        sink.emit(TurnEvent::ToolStart(ToolStarted {
            id: String::from("call_1"),
            tool_name: String::from("x"),
        }))
        .await;
        sink.emit(TurnEvent::SubagentStart(SubagentStarted {
            id: String::from("call_1"),
            subagent_type: String::from("general"),
            description: String::from("d"),
            prompt: String::from("p"),
        }))
        .await;
        drop(tx);
        let seen = frames(rx).await;
        assert_eq!(seen.len(), expected * 2, "{mode:?}: {seen:?}");
    }
}

#[test]
fn a_buffered_call_is_not_streaming() {
    let sink = ToolEventSink::for_wire(None, WireMode::Native);
    assert!(!sink.streaming);
    assert!(sink.native.is_none());
}

#[test]
fn every_agentic_house_event_goes_through_the_wire_gated_sink() {
    let calls = AGENTIC.matches("emit_native_sse(").count();
    let gated = AGENTIC.matches("if let Some(tx) = self.native").count()
        + AGENTIC
            .matches("if let Some(tx) = native_for_deltas.as_ref()")
            .count();
    let tail_start = AGENTIC
        .find("pub(super) async fn finish_agentic_sse(")
        .expect("finish present");
    let tail = &AGENTIC[tail_start..];
    let native_tail = tail.matches("emit_native_sse(").count();
    assert_eq!(calls, gated + native_tail);
    assert!(!AGENTIC[..tail_start].contains("sse_tx: Option<&mpsc::Sender"));
}

#[tokio::test]
async fn an_openai_provider_failure_is_an_unnamed_spec_error_frame() {
    let (tx, rx) = mpsc::channel(8);
    emit_provider_failure(
        Some(&tx),
        WireMode::OpenAi,
        None,
        &ProviderError::RateLimited(None),
    )
    .await;
    drop(tx);
    let seen = frames(rx).await;
    assert_eq!(seen.len(), 1);
    assert!(!seen[0].contains("event:"), "{}", seen[0]);
    assert!(seen[0].contains("rate_limit_error"), "{}", seen[0]);
    assert!(seen[0].contains("rate_limit_exceeded"), "{}", seen[0]);
}

#[tokio::test]
async fn a_native_provider_failure_keeps_the_named_error_event() {
    let (tx, rx) = mpsc::channel(8);
    emit_provider_failure(Some(&tx), WireMode::Native, None, &ProviderError::Timeout).await;
    drop(tx);
    let seen = frames(rx).await;
    assert_eq!(seen.len(), 1);
    assert!(seen[0].contains("event: turn.failed"), "{}", seen[0]);
    assert!(seen[0].contains(crate::error::PROVIDER_TIMEOUT_CODE));
}

fn errored_with(error: ProviderError) -> BufferedChatOutcome {
    BufferedChatOutcome {
        assistant_message_id: None,
        reasoning: None,
        text: String::new(),
        tool_calls: Vec::new(),
        prompt_tokens: 0,
        completion_tokens: 0,
        cached_tokens: 0,
        reasoning_tokens: 0,
        outcome: AuditOutcome::Error,
        errored: true,
        error_detail: Some(error.to_string()),
        provider_error: Some(Arc::new(error)),
        context_overflow: false,
        wire_model: "openai/gpt-4o".into(),
        finish_reason: "stop".into(),
        text_already_streamed: false,
        refusal_class: None,
        policy_hold: None,
    }
}

#[test]
fn a_buffered_provider_failure_keeps_its_status() {
    for (error, status) in [
        (
            ProviderError::BadRequest("bad".into()),
            StatusCode::BAD_REQUEST,
        ),
        (
            ProviderError::RateLimited(None),
            StatusCode::TOO_MANY_REQUESTS,
        ),
        (ProviderError::Unavailable, StatusCode::BAD_GATEWAY),
        (ProviderError::Unauthorized, StatusCode::BAD_GATEWAY),
        (ProviderError::Timeout, StatusCode::GATEWAY_TIMEOUT),
    ] {
        let label = error.to_string();
        let mapped = buffered_failure(&errored_with(error));
        assert_eq!(mapped.status(), status, "{label}");
    }
}

#[test]
fn a_buffered_provider_rate_limit_carries_retry_after() {
    let outcome = errored_with(ProviderError::RateLimited(Some(
        std::time::Duration::from_secs(7),
    )));
    let response = buffered_failure(&outcome)
        .into_response_for(gateway_core::error_family::ErrorFamily::OpenAi);
    assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(
        response
            .headers()
            .get(axum::http::header::RETRY_AFTER)
            .and_then(|value| value.to_str().ok()),
        Some("7")
    );
}

#[test]
fn a_buffered_failure_without_a_provider_error_is_internal() {
    let mut outcome = errored_with(ProviderError::Timeout);
    outcome.provider_error = None;
    assert_eq!(
        buffered_failure(&outcome).status(),
        StatusCode::INTERNAL_SERVER_ERROR
    );
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + applied migrations"]
async fn assistant_message_id_is_the_committed_direct_or_agentic_sibling()
-> std::result::Result<(), Box<dyn std::error::Error>> {
    use crate::routes::chat::streaming::usage_idempotency_stream_tests::harness;
    use crate::scripted_provider::{ScriptedProvider, done, usage};

    let provider = ScriptedProvider::with_scripts(
        (0..6)
            .map(|index| {
                let mut events = Vec::new();
                if index != 4 {
                    events.push(Ok(ChatEvent::Delta(format!("Synthetic reply {index}"))));
                }
                events.push(usage(7, 2));
                if index != 5 {
                    events.push(done(if index == 3 { "content_filter" } else { "stop" }));
                }
                events
            })
            .collect(),
    );
    let mut params = harness(
        vec![("openai", Arc::new(provider))],
        Arc::new(crate::advisor::NoOpAdvisor),
        false,
        WireMode::Native,
    )
    .params;
    params.db = Db::connect(&std::env::var("GATEWAY_TEST_DATABASE_URL")?, 4).await?;
    ensure_session_provisioned(&params.db, &params.kek, &params.authed, params.session_id).await?;
    let parent = persist_message(
        &params.db,
        &params.authed,
        &params.kek,
        NewMessage {
            session_id: params.session_id,
            role: MessageRole::User,
            content: "Synthetic request",
            model: &params.selected,
            parent_id: None,
            tokens_prompt: 0,
            tokens_completion: 0,
            turn_parameters: None,
        },
    )
    .await?;
    params.user_message_id = Some(parent);
    let mut stored = std::collections::HashSet::new();
    for index in 0..6 {
        let agentic = index == 1;
        params.request_id = Uuid::now_v7();
        params.caller.include_assistant_message_id = index != 2;
        let (tx, mut rx) = mpsc::channel(64);
        let outcome = start_step_stream(params.clone(), Some(tx.clone()), !agentic).await?;
        assert!(!outcome.errored);
        if agentic {
            finish_agentic_sse(&tx, &params, &outcome, WireMode::Native, false).await;
        }
        drop(tx);
        let mut terminal = Vec::new();
        while let Some(Ok(event)) = rx.recv().await {
            if let Event::House { name, data } = event
                && name == "turn.finished"
            {
                terminal.push(serde_json::from_str::<serde_json::Value>(&data)?);
            }
        }
        assert_eq!(terminal.len(), 1);
        assert_eq!(
            terminal[0]["finishReason"],
            if index == 3 { "content_filter" } else { "stop" }
        );
        if index < 4 {
            let id = outcome
                .assistant_message_id
                .ok_or("missing persisted reply")?;
            assert!(stored.insert(id));
            let messages = crate::routes::session_messages::load_session_messages(
                &params.db,
                &params.kek,
                params.authed.tenant(),
                params.authed.user(),
                params.session_id,
            )
            .await?;
            let row = messages
                .iter()
                .find(|message| message.id == id)
                .ok_or("missing reloaded reply")?;
            assert_eq!(row.parent_id, Some(parent));
            assert_eq!(row.content, format!("Synthetic reply {index}"));
            if index < 2 {
                assert_eq!(terminal[0]["assistantMessageId"], id.to_string());
            }
        } else {
            assert!(outcome.assistant_message_id.is_none());
        }
        if index >= 2 {
            assert!(terminal[0].get("assistantMessageId").is_none());
        }
    }
    Ok(())
}
