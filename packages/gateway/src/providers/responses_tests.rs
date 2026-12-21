use super::*;
use crate::providers::{
    ChatMessage, MessageRole, ReasoningEffort, ToolCall, ToolCallFunction, ToolDefinition,
    ToolFunction, UpstreamFault,
};
use serde_json::json;

fn one_failure(data: &str) -> ProviderError {
    let mut state = ResponsesStreamState::default();
    let mut events = state.handle(data, "test");
    assert!(state.terminated, "{data}");
    assert_eq!(events.len(), 1, "{data}");
    match events.remove(0) {
        Err(error) => error,
        Ok(event) => panic!("expected a failure, got {event:?}"),
    }
}

#[test]
fn rate_limit_exceeded_is_classified_as_rate_limited_not_generic_upstream() {
    assert!(matches!(
        one_failure(r#"{"type":"error","code":"rate_limit_exceeded","message":"","param":null}"#),
        ProviderError::RateLimited(None)
    ));
}

#[test]
fn other_codes_fall_back_to_the_fixed_reported_failure() {
    for code in ["invalid_request_error", "server_error", "unknown"] {
        let data = format!(r#"{{"type":"error","error":{{"code":"{code}","message":""}}}}"#);
        assert!(
            matches!(
                one_failure(&data),
                ProviderError::Upstream(UpstreamFault::ReportedFailure)
            ),
            "{code} should not be silently retried"
        );
    }
}

#[test]
fn the_providers_message_never_becomes_the_failure_text() {
    let message = "You have no credits remaining. Add credits to continue using the API at https://platform.openai.com/settings/organization/billing/.";
    let data = json!({
        "type": "response.failed",
        "response": { "error": { "code": "credit_balance_exhausted", "message": message } }
    })
    .to_string();
    let failure = one_failure(&data);
    assert!(matches!(
        failure,
        ProviderError::Upstream(UpstreamFault::ReportedFailure)
    ));
    assert!(!failure.to_string().contains("credits"));
}

#[test]
fn error_event_with_message_and_param_still_classifies_and_terminates() {
    assert!(matches!(
        one_failure(
            r#"{"type":"error","error":{"code":"rate_limit_exceeded","message":"Request too large for gpt-5.6-luna in organization org_abc on tokens per min (TPM): Limit 200000, Requested 87342.","param":null}}"#
        ),
        ProviderError::RateLimited(None)
    ));
}

#[test]
fn the_rate_limit_wait_is_read_from_the_fractional_seconds_form() {
    let data = json!({
        "type": "error",
        "error": {
            "code": "rate_limit_exceeded",
            "message": "Rate limit reached for gpt-5.6-luna in organization org-EXAMPLE000000000000000000 on tokens per min (TPM): Limit 100000, Used 60000, Requested 50000. Please try again in 37.987s. Visit https://platform.openai.com/account/rate-limits to learn more."
        }
    })
    .to_string();
    assert!(matches!(
        one_failure(&data),
        ProviderError::RateLimited(Some(wait)) if wait == std::time::Duration::from_secs_f64(37.987)
    ));
}

#[test]
fn the_rate_limit_wait_is_read_from_the_milliseconds_form() {
    let data = json!({
        "type": "error",
        "code": "rate_limit_exceeded",
        "message": "Please try again in 508ms. Visit https://platform.openai.com/account/rate-limits to learn more."
    })
    .to_string();
    assert!(matches!(
        one_failure(&data),
        ProviderError::RateLimited(Some(wait)) if wait == std::time::Duration::from_millis(508)
    ));
}

#[test]
fn a_mid_stream_context_overflow_is_classified_as_overflow() {
    let data = json!({
        "type": "response.failed",
        "response": {
            "error": {
                "code": "context_length_exceeded",
                "message": "Your input exceeds the context window of this model."
            }
        }
    })
    .to_string();
    assert!(matches!(
        one_failure(&data),
        ProviderError::ContextWindowExceeded
    ));
}

#[test]
fn response_failed_event_without_message_or_param_does_not_panic() {
    assert!(matches!(
        one_failure(r#"{"type":"response.failed","response":{"error":{"code":"server_error"}}}"#),
        ProviderError::Upstream(UpstreamFault::ReportedFailure)
    ));
    assert!(matches!(
        one_failure(r#"{"type":"response.failed"}"#),
        ProviderError::Upstream(UpstreamFault::ReportedFailure)
    ));
}

fn user_msg(text: &str) -> ChatMessage {
    ChatMessage {
        reasoning: None,
        role: MessageRole::User,
        content: text.into(),
        tool_calls: None,
        tool_call_id: None,
        attachments: Vec::new(),
    }
}

fn req_for(model: &str) -> ChatRequest {
    ChatRequest {
        model: model.into(),
        messages: vec![user_msg("hi")],
        ..Default::default()
    }
}

fn a_tool() -> ToolDefinition {
    ToolDefinition {
        r#type: "function".into(),
        function: ToolFunction {
            name: "run".into(),
            description: Some("run it".into()),
            parameters: json!({ "type": "object" }),
        },
    }
}

fn req_with_tools(model: &str) -> ChatRequest {
    ChatRequest {
        tools: Some(vec![a_tool()]),
        ..req_for(model)
    }
}

#[test]
fn requires_responses_api_matches_codex_and_computer_use() {
    for id in [
        "gpt-5.3-codex",
        "gpt-5-codex",
        "gpt-5.1-codex-mini",
        "computer-use-preview",
    ] {
        assert!(
            requires_responses_api(&req_for(id)),
            "{id} should require responses"
        );
    }
    for id in ["gpt-5", "gpt-5-mini", "gpt-4o", "o3", "gemma4:31b"] {
        assert!(
            !requires_responses_api(&req_for(id)),
            "{id} should NOT require responses"
        );
    }
}

#[test]
fn requires_responses_api_matches_pro_and_deep_research_variants() {
    for id in [
        "o1-pro",
        "o3-pro",
        "gpt-5-pro",
        "o3-deep-research",
        "o4-mini-deep-research",
    ] {
        assert!(
            requires_responses_api(&req_for(id)),
            "{id} should require responses"
        );
    }
}

#[test]
fn requires_responses_api_does_not_match_dual_support_siblings_without_tools() {
    for id in [
        "o3",
        "o3-mini",
        "o4-mini",
        "gpt-5.6-luna",
        "gpt-5.6-sol",
        "gpt-5.6-terra",
    ] {
        assert!(
            !requires_responses_api(&req_for(id)),
            "{id} should NOT require responses"
        );
    }
}

#[test]
fn requires_responses_api_does_not_misfire_on_third_party_pro_or_deep_research_names() {
    for id in [
        "sonar-pro",
        "sonar-reasoning-pro",
        "sonar-deep-research",
        "some-vendor-model-pro",
    ] {
        assert!(
            !requires_responses_api(&req_for(id)),
            "{id} is a third-party model id and must not be routed to /v1/responses"
        );
        assert!(
            !requires_responses_api(&req_with_tools(id)),
            "{id} with tools is still a third-party model and must not be routed to /v1/responses"
        );
    }
}

#[test]
fn requires_responses_api_routes_gpt5_4_plus_with_tools_regardless_of_reasoning_effort() {
    for id in [
        "gpt-5.4",
        "gpt-5.5",
        "gpt-5.6-sol",
        "gpt-5.6-terra",
        "gpt-5.6-luna",
        "gpt-5.6",
    ] {
        assert!(
            requires_responses_api(&req_with_tools(id)),
            "{id} with tools must route to responses even with reasoning_effort unset"
        );
        assert!(
            !requires_responses_api(&req_for(id)),
            "{id} WITHOUT tools has no reason to leave chat completions"
        );
    }
}

#[test]
fn requires_responses_api_does_not_route_pre_5_4_or_non_gpt5_models_just_for_tools() {
    for id in [
        "gpt-5",
        "gpt-5.1",
        "gpt-5.2",
        "gpt-5.3",
        "gpt-4o",
        "gpt-4.1",
        "gemma4:31b",
    ] {
        assert!(
            !requires_responses_api(&req_with_tools(id)),
            "{id} with tools should NOT require responses"
        );
    }
}

#[test]
fn build_body_maps_messages_reasoning_and_tools() {
    let req = ChatRequest {
        model: "gpt-5.3-codex".into(),
        messages: vec![user_msg("write a test")],
        max_tokens: Some(512),
        temperature: Some(0.7),
        reasoning_effort: Some(ReasoningEffort::High),
        tools: Some(vec![ToolDefinition {
            r#type: "function".into(),
            function: ToolFunction {
                name: "run".into(),
                description: Some("run it".into()),
                parameters: json!({ "type": "object" }),
            },
        }]),
        ..Default::default()
    };
    let body = build_responses_body(&req, &req.model);

    assert_eq!(body["model"], "gpt-5.3-codex");
    assert_eq!(body["stream"], true);
    assert_eq!(body["max_output_tokens"], 512);
    assert!(body.get("temperature").is_none());
    assert!(body.get("max_tokens").is_none());
    assert_eq!(body["reasoning"]["effort"], "high");
    assert_eq!(body["reasoning"]["summary"], "auto");
    assert_eq!(body["input"][0]["type"], "message");
    assert_eq!(body["input"][0]["role"], "user");
    assert_eq!(body["input"][0]["content"][0]["type"], "input_text");
    assert_eq!(body["input"][0]["content"][0]["text"], "write a test");
    assert_eq!(body["tools"][0]["type"], "function");
    assert_eq!(body["tools"][0]["name"], "run");
}

#[test]
fn build_body_carries_every_reasoning_effort_unchanged() {
    for (effort, wire) in [
        (ReasoningEffort::None, "none"),
        (ReasoningEffort::Minimal, "minimal"),
        (ReasoningEffort::Low, "low"),
        (ReasoningEffort::Medium, "medium"),
        (ReasoningEffort::High, "high"),
        (ReasoningEffort::XHigh, "xhigh"),
    ] {
        let req = ChatRequest {
            model: "gpt-5.3-codex".into(),
            messages: vec![user_msg("hi")],
            reasoning_effort: Some(effort),
            ..Default::default()
        };
        let body = build_responses_body(&req, &req.model);
        assert_eq!(body["reasoning"]["effort"], wire, "{wire}");
        assert_eq!(body["reasoning"]["summary"], "auto", "{wire}");
    }
}

#[test]
fn build_body_requests_summary_for_codex_default_reasoning() {
    let req = ChatRequest {
        model: "gpt-5.3-codex".into(),
        messages: vec![user_msg("hi")],
        ..Default::default()
    };
    let body = build_responses_body(&req, &req.model);
    assert_eq!(body["reasoning"]["effort"], "medium");
    assert_eq!(body["reasoning"]["summary"], "auto");
}

#[test]
fn build_body_maps_tool_call_and_result_turns() {
    let req = ChatRequest {
        model: "gpt-5-codex".into(),
        messages: vec![
            ChatMessage {
                reasoning: None,
                role: MessageRole::Assistant,
                content: String::new(),
                tool_calls: Some(vec![ToolCall {
                    id: "call_1".into(),
                    r#type: "function".into(),
                    function: ToolCallFunction {
                        name: "run".into(),
                        arguments: "{}".into(),
                    },
                }]),
                tool_call_id: None,
                attachments: Vec::new(),
            },
            ChatMessage {
                reasoning: None,
                role: MessageRole::Tool,
                content: "done".into(),
                tool_calls: None,
                tool_call_id: Some("call_1".into()),
                attachments: Vec::new(),
            },
        ],
        ..Default::default()
    };
    let body = build_responses_body(&req, &req.model);
    assert_eq!(body["input"][0]["type"], "function_call");
    assert_eq!(body["input"][0]["call_id"], "call_1");
    assert_eq!(body["input"][0]["name"], "run");
    assert_eq!(body["input"][1]["type"], "function_call_output");
    assert_eq!(body["input"][1]["call_id"], "call_1");
    assert_eq!(body["input"][1]["output"], "done");
}

#[test]
fn stream_parses_text_reasoning_and_usage() {
    let mut state = ResponsesStreamState::default();
    let mut events: Vec<ChatEvent> = Vec::new();
    for line in [
        r#"{"type":"response.reasoning_summary_text.delta","delta":"thinking"}"#,
        r#"{"type":"response.output_text.delta","delta":"Hello"}"#,
        r#"{"type":"response.output_text.delta","delta":" world"}"#,
        r#"{"type":"response.completed","response":{"usage":{"input_tokens":10,"output_tokens":5,"output_tokens_details":{"reasoning_tokens":3},"input_tokens_details":{"cached_tokens":2}}}}"#,
    ] {
        for evt in state.handle(line, "test") {
            events.push(evt.unwrap());
        }
    }
    for evt in state.finalize() {
        events.push(evt.unwrap());
    }

    assert!(matches!(&events[0], ChatEvent::Reasoning { thinking } if thinking == "thinking"));
    assert!(matches!(&events[1], ChatEvent::Delta(d) if d == "Hello"));
    assert!(matches!(&events[2], ChatEvent::Delta(d) if d == " world"));
    let usage = events
        .iter()
        .find(|e| matches!(e, ChatEvent::Usage { .. }))
        .unwrap();
    assert!(matches!(
        usage,
        ChatEvent::Usage {
            prompt_tokens: 10,
            completion_tokens: 5,
            reasoning_tokens: Some(3),
            cache_read_tokens: Some(2),
            ..
        }
    ));
    assert!(
        matches!(events.last().unwrap(), ChatEvent::Done { finish_reason } if finish_reason == "stop")
    );
    assert!(state.terminated);
}

#[test]
fn empty_output_notice_explains_length_truncation() {
    let n = empty_output_notice(Some("length"));
    assert!(n.contains("max output tokens"));
    assert!(n.to_lowercase().contains("reasoning"));
    assert!(!empty_output_notice(Some("content_filter")).is_empty());
    assert!(!empty_output_notice(None).is_empty());
}

#[test]
fn output_text_done_delivers_text_when_no_deltas_streamed() {
    let mut state = ResponsesStreamState::default();
    let mut events: Vec<ChatEvent> = Vec::new();
    for line in [
        r#"{"type":"response.created","response":{}}"#,
        r#"{"type":"response.in_progress","response":{}}"#,
        r#"{"type":"response.content_part.added","part":{"type":"output_text","text":""}}"#,
        r#"{"type":"response.output_text.done","text":"Hello world"}"#,
        r#"{"type":"response.content_part.done","part":{"type":"output_text","text":"Hello world"}}"#,
        r#"{"type":"response.completed","response":{"usage":{"input_tokens":4,"output_tokens":2}}}"#,
    ] {
        for evt in state.handle(line, "test") {
            events.push(evt.unwrap());
        }
    }
    let text: String = events
        .iter()
        .filter_map(|e| match e {
            ChatEvent::Delta(d) => Some(d.clone()),
            _ => None,
        })
        .collect();
    assert_eq!(text, "Hello world");
}

#[test]
fn output_text_done_does_not_duplicate_streamed_deltas() {
    let mut state = ResponsesStreamState::default();
    let mut events: Vec<ChatEvent> = Vec::new();
    for line in [
        r#"{"type":"response.output_text.delta","delta":"Hello"}"#,
        r#"{"type":"response.output_text.delta","delta":" world"}"#,
        r#"{"type":"response.output_text.done","text":"Hello world"}"#,
        r#"{"type":"response.completed","response":{"usage":{"input_tokens":4,"output_tokens":2}}}"#,
    ] {
        for evt in state.handle(line, "test") {
            events.push(evt.unwrap());
        }
    }
    let text: String = events
        .iter()
        .filter_map(|e| match e {
            ChatEvent::Delta(d) => Some(d.clone()),
            _ => None,
        })
        .collect();
    assert_eq!(text, "Hello world");
}

#[test]
fn lifecycle_events_produce_no_output_and_no_unknowns() {
    let mut state = ResponsesStreamState::default();
    let mut events: Vec<ChatEvent> = Vec::new();
    for line in [
        r#"{"type":"response.created","response":{}}"#,
        r#"{"type":"response.in_progress","response":{}}"#,
        r#"{"type":"response.content_part.added","part":{"type":"output_text","text":""}}"#,
        r#"{"type":"response.content_part.done","part":{"type":"output_text","text":"x"}}"#,
        r#"{"type":"response.reasoning_summary_part.added"}"#,
        r#"{"type":"response.reasoning_summary_part.done"}"#,
        r#"{"type":"response.reasoning_summary_text.done","text":"t"}"#,
    ] {
        for evt in state.handle(line, "test") {
            events.push(evt.unwrap());
        }
    }
    assert!(events.is_empty());
    assert!(state.unknown_events.is_empty());
}

#[test]
fn stream_accumulates_function_call_into_tool_call() {
    let mut state = ResponsesStreamState::default();
    let mut events: Vec<ChatEvent> = Vec::new();
    for line in [
        r#"{"type":"response.output_item.added","output_index":0,"item":{"type":"function_call","call_id":"call_9","name":"run","arguments":""}}"#,
        r#"{"type":"response.function_call_arguments.delta","output_index":0,"delta":"{\"x\":"}"#,
        r#"{"type":"response.function_call_arguments.delta","output_index":0,"delta":"1}"}"#,
        r#"{"type":"response.function_call_arguments.done","output_index":0,"arguments":"{\"x\":1}"}"#,
        r#"{"type":"response.completed","response":{"usage":{"input_tokens":4,"output_tokens":2}}}"#,
    ] {
        for evt in state.handle(line, "test") {
            events.push(evt.unwrap());
        }
    }
    for evt in state.finalize() {
        events.push(evt.unwrap());
    }

    let tool = events
        .iter()
        .find_map(|e| match e {
            ChatEvent::ToolCall {
                id,
                name,
                arguments,
            } => Some((id.clone(), name.clone(), arguments.clone())),
            _ => None,
        })
        .unwrap();
    assert_eq!(tool, ("call_9".into(), "run".into(), "{\"x\":1}".into()));
    assert!(
        matches!(events.last().unwrap(), ChatEvent::Done { finish_reason } if finish_reason == "tool_calls")
    );
}

#[test]
fn stream_finalizes_function_call_from_output_item_done() {
    let mut state = ResponsesStreamState::default();
    let mut events: Vec<ChatEvent> = Vec::new();
    for line in [
        r#"{"type":"response.output_item.added","output_index":1,"item":{"type":"function_call"}}"#,
        r#"{"type":"response.function_call_arguments.delta","output_index":1,"delta":"{\"q\":\"jira\"}"}"#,
        r#"{"type":"response.output_item.done","output_index":1,"item":{"type":"function_call","call_id":"call_ws","name":"websearch","arguments":"{\"q\":\"jira\"}"}}"#,
        r#"{"type":"response.completed","response":{"usage":{"input_tokens":4,"output_tokens":2}}}"#,
    ] {
        for evt in state.handle(line, "test") {
            events.push(evt.unwrap());
        }
    }
    for evt in state.finalize() {
        events.push(evt.unwrap());
    }

    let tool = events
        .iter()
        .find_map(|e| match e {
            ChatEvent::ToolCall {
                id,
                name,
                arguments,
            } => Some((id.clone(), name.clone(), arguments.clone())),
            _ => None,
        })
        .unwrap();
    assert_eq!(
        tool,
        (
            "call_ws".into(),
            "websearch".into(),
            "{\"q\":\"jira\"}".into()
        )
    );
    assert!(
        matches!(events.last().unwrap(), ChatEvent::Done { finish_reason } if finish_reason == "tool_calls")
    );
}

#[test]
fn stream_emits_message_text_from_output_item_done_when_no_deltas() {
    let mut state = ResponsesStreamState::default();
    let mut events: Vec<ChatEvent> = Vec::new();
    for line in [
        r#"{"type":"response.output_item.done","output_index":1,"item":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"Hello world"}]}}"#,
        r#"{"type":"response.completed","response":{"usage":{"input_tokens":4,"output_tokens":2}}}"#,
    ] {
        for evt in state.handle(line, "test") {
            events.push(evt.unwrap());
        }
    }
    for evt in state.finalize() {
        events.push(evt.unwrap());
    }

    let texts: Vec<String> = events
        .iter()
        .filter_map(|e| match e {
            ChatEvent::Delta(d) => Some(d.clone()),
            _ => None,
        })
        .collect();
    assert_eq!(texts, vec!["Hello world".to_string()]);
}

#[test]
fn stream_does_not_double_emit_text_when_deltas_precede_done() {
    let mut state = ResponsesStreamState::default();
    let mut events: Vec<ChatEvent> = Vec::new();
    for line in [
        r#"{"type":"response.output_text.delta","delta":"Hello"}"#,
        r#"{"type":"response.output_text.delta","delta":" world"}"#,
        r#"{"type":"response.output_item.done","output_index":1,"item":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"Hello world"}]}}"#,
        r#"{"type":"response.completed","response":{"usage":{"input_tokens":4,"output_tokens":2}}}"#,
    ] {
        for evt in state.handle(line, "test") {
            events.push(evt.unwrap());
        }
    }
    for evt in state.finalize() {
        events.push(evt.unwrap());
    }

    let texts: Vec<String> = events
        .iter()
        .filter_map(|e| match e {
            ChatEvent::Delta(d) => Some(d.clone()),
            _ => None,
        })
        .collect();
    assert_eq!(texts, vec!["Hello".to_string(), " world".to_string()]);
}

fn carried_image(name: &str) -> crate::providers::Attachment {
    crate::providers::Attachment {
        filename: name.to_string(),
        mime_type: "image/png".to_string(),
        data: name.as_bytes().to_vec(),
        kind: crate::providers::AttachmentKind::Image,
    }
}

fn carried_conversation() -> Vec<ChatMessage> {
    vec![
        ChatMessage {
            reasoning: None,
            attachments: vec![carried_image("earlier-image")],
            ..ChatMessage::text(MessageRole::User, "first question".into())
        },
        ChatMessage::text(MessageRole::Assistant, "first answer".into()),
        ChatMessage {
            reasoning: None,
            attachments: vec![carried_image("latest-image")],
            ..ChatMessage::text(MessageRole::User, "second question".into())
        },
    ]
}

fn encoded(name: &str) -> String {
    use base64::Engine as _;
    base64::engine::general_purpose::STANDARD.encode(name.as_bytes())
}

fn position_of(body: &serde_json::Value, needle: &str) -> Option<usize> {
    body.to_string().find(needle)
}

fn assert_each_image_follows_its_own_question(body: &serde_json::Value) {
    let first = position_of(body, "first question").expect("first question");
    let earlier = position_of(body, &encoded("earlier-image")).expect("earlier image sent");
    let answer = position_of(body, "first answer").expect("answer");
    let second = position_of(body, "second question").expect("second question");
    let latest = position_of(body, &encoded("latest-image")).expect("latest image sent");
    assert!(first < earlier && earlier < answer, "{body}");
    assert!(answer < second && second < latest, "{body}");
}

#[test]
fn every_user_message_carries_its_own_attachments() {
    let request = ChatRequest {
        model: "gpt-5".into(),
        messages: carried_conversation(),
        ..Default::default()
    };
    let body = build_responses_body(&request, "gpt-5");
    assert_each_image_follows_its_own_question(&body);
}

#[test]
fn incomplete_or_conflicting_response_never_finalizes_a_call() {
    for frame in [
        r#"{"type":"response.incomplete","response":{"status":"incomplete"}}"#,
        r#"{"type":"response.completed","response":{"status":"completed"}}"#,
        r#"{"type":"response.function_call_arguments.done","output_index":0,"arguments":"{\"n\":1}"}"#,
        r#"{"type":"response.output_item.done","output_index":0,"item":{"type":"function_call","call_id":"other","name":"read","arguments":"{}"}}"#,
    ] {
        let mut state = ResponsesStreamState::default();
        state.handle(r#"{"type":"response.output_item.added","output_index":0,"item":{"type":"function_call","call_id":"first","name":"read"}}"#,"fixture");
        state.handle(
            r#"{"type":"response.function_call_arguments.delta","output_index":0,"delta":"{}"}"#,
            "fixture",
        );
        assert!(matches!(
            state.handle(frame, "fixture").as_slice(),
            [Err(_)]
        ));
        assert!(matches!(state.finalize().as_slice(), [Err(_)]));
    }
}
