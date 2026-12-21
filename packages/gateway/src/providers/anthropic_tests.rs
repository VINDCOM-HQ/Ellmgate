use super::*;

use crate::providers::{
    ChatMessage, ChatRequest, MessageRole, ToolCall, ToolCallFunction, ToolDefinition, ToolFunction,
};

#[test]
fn parses_text_delta() {
    let raw =
        r#"{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hel"}}"#;
    let mut state = StreamState::default();
    match state.handle("content_block_delta", raw).unwrap().unwrap() {
        ChatEvent::Delta(s) => assert_eq!(s, "Hel"),
        other => panic!("wrong variant: {other:?}"),
    }
}

#[test]
fn thinking_delta_emits_reasoning() {
    let raw = r#"{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"Let me think"}}"#;
    let mut state = StreamState::default();
    match state.handle("content_block_delta", raw).unwrap().unwrap() {
        ChatEvent::Reasoning { thinking } => assert_eq!(thinking, "Let me think"),
        other => panic!("wrong variant: {other:?}"),
    }
}

#[test]
fn streamed_tool_use_emits_single_tool_call() {
    let mut state = StreamState::default();

    let start = r#"{"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_abc","name":"get_weather","input":{}}}"#;
    assert!(state.handle("content_block_start", start).is_none());

    let d1 = r#"{"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\"city\":"}}"#;
    let d2 = r#"{"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"\"Perth\"}"}}"#;
    assert!(state.handle("content_block_delta", d1).is_none());
    assert!(state.handle("content_block_delta", d2).is_none());

    let stop = r#"{"type":"content_block_stop","index":1}"#;
    match state.handle("content_block_stop", stop).unwrap().unwrap() {
        ChatEvent::ToolCall {
            id,
            name,
            arguments,
        } => {
            assert_eq!(id, "toolu_abc");
            assert_eq!(name, "get_weather");
            assert_eq!(arguments, r#"{"city":"Perth"}"#);
        }
        other => panic!("wrong variant: {other:?}"),
    }

    assert!(state.handle("content_block_stop", stop).is_none());
}

#[test]
fn no_arg_tool_use_emits_empty_object_args() {
    let mut state = StreamState::default();
    let start = r#"{"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_x","name":"ping","input":{}}}"#;
    state.handle("content_block_start", start);
    let stop = r#"{"type":"content_block_stop","index":0}"#;
    match state.handle("content_block_stop", stop).unwrap().unwrap() {
        ChatEvent::ToolCall { arguments, .. } => assert_eq!(arguments, "{}"),
        other => panic!("wrong variant: {other:?}"),
    }
}

#[test]
fn text_block_stop_emits_nothing() {
    let mut state = StreamState::default();
    let start =
        r#"{"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}"#;
    state.handle("content_block_start", start);
    let stop = r#"{"type":"content_block_stop","index":0}"#;
    assert!(state.handle("content_block_stop", stop).is_none());
}

#[test]
fn message_delta_captures_stop_reason_and_emits_usage() {
    let mut state = StreamState::default();
    let raw = r#"{"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":12}}"#;
    match state.handle("message_delta", raw).unwrap().unwrap() {
        ChatEvent::Usage {
            completion_tokens, ..
        } => assert_eq!(completion_tokens, 12),
        other => panic!("wrong variant: {other:?}"),
    }
    match state.handle("message_stop", "{}").unwrap().unwrap() {
        ChatEvent::Done { finish_reason } => assert_eq!(finish_reason, "tool_calls"),
        other => panic!("wrong variant: {other:?}"),
    }
}

#[test]
fn message_stop_defaults_to_stop_without_reason() {
    let mut state = StreamState::default();
    match state.handle("message_stop", "{}").unwrap().unwrap() {
        ChatEvent::Done { finish_reason } => assert_eq!(finish_reason, "stop"),
        other => panic!("wrong variant: {other:?}"),
    }
}

#[test]
fn maps_stop_reasons() {
    assert_eq!(map_stop_reason(Some("end_turn")), "stop");
    assert_eq!(map_stop_reason(Some("refusal")), "content_filter");
    assert_eq!(map_stop_reason(Some("stop_sequence")), "stop");
    assert_eq!(map_stop_reason(Some("tool_use")), "tool_calls");
    assert_eq!(map_stop_reason(Some("max_tokens")), "length");
    assert_eq!(map_stop_reason(None), "stop");
    assert_eq!(map_stop_reason(Some("something_new")), "stop");
}

#[test]
fn parses_message_start_input_tokens() {
    let raw = r#"{"message":{"usage":{"input_tokens":42}}}"#;
    let v: MessageStart = serde_json::from_str(raw).unwrap();
    assert_eq!(v.message.usage.input_tokens, 42);
}

#[test]
fn parses_message_delta_output_tokens() {
    let raw = r#"{"usage":{"output_tokens":99}}"#;
    let v: MessageDelta = serde_json::from_str(raw).unwrap();
    assert_eq!(v.usage.output_tokens, 99);
}

#[test]
fn usage_folds_cache_read_into_prompt_tokens() {
    let mut state = StreamState::default();
    let start = r#"{"message":{"usage":{"input_tokens":100,"cache_read_input_tokens":900,"cache_creation_input_tokens":50}}}"#;
    assert!(state.handle("message_start", start).is_none());
    let delta = r#"{"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":12}}"#;
    match state.handle("message_delta", delta).unwrap().unwrap() {
        ChatEvent::Usage {
            prompt_tokens,
            completion_tokens,
            reasoning_tokens,
            cache_read_tokens,
            cache_write_tokens,
        } => {
            assert_eq!(prompt_tokens, 1000);
            assert_eq!(completion_tokens, 12);
            assert_eq!(reasoning_tokens, None);
            assert_eq!(cache_read_tokens, Some(900));
            assert_eq!(cache_write_tokens, Some(50));
        }
        other => panic!("wrong variant: {other:?}"),
    }
}

#[test]
fn usage_omits_cache_fields_when_absent() {
    let mut state = StreamState::default();
    let start = r#"{"message":{"usage":{"input_tokens":42}}}"#;
    assert!(state.handle("message_start", start).is_none());
    let delta = r#"{"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":7}}"#;
    match state.handle("message_delta", delta).unwrap().unwrap() {
        ChatEvent::Usage {
            prompt_tokens,
            cache_read_tokens,
            cache_write_tokens,
            ..
        } => {
            assert_eq!(prompt_tokens, 42);
            assert_eq!(cache_read_tokens, None);
            assert_eq!(cache_write_tokens, None);
        }
        other => panic!("wrong variant: {other:?}"),
    }
}

#[test]
fn parses_message_start_cache_token_fields() {
    let raw = r#"{"message":{"usage":{"input_tokens":42,"cache_read_input_tokens":900,"cache_creation_input_tokens":50}}}"#;
    let v: MessageStart = serde_json::from_str(raw).unwrap();
    assert_eq!(v.message.usage.input_tokens, 42);
    assert_eq!(v.message.usage.cache_read_input_tokens, Some(900));
    assert_eq!(v.message.usage.cache_creation_input_tokens, Some(50));
}

fn req_with(messages: Vec<ChatMessage>, tools: Option<Vec<ToolDefinition>>) -> ChatRequest {
    ChatRequest {
        model: "claude-opus-4-8".into(),
        messages,
        temperature: None,
        max_tokens: None,
        tools,
        ..Default::default()
    }
}

fn req_model(model: &str, temperature: Option<f32>, max_tokens: Option<u32>) -> ChatRequest {
    ChatRequest {
        model: model.into(),
        messages: vec![ChatMessage::text(MessageRole::User, "Hi".into())],
        temperature,
        max_tokens,
        tools: None,
        ..Default::default()
    }
}

#[test]
fn build_body_translates_tools_to_input_schema() {
    let tools = vec![ToolDefinition {
        r#type: "function".into(),
        function: ToolFunction {
            name: "get_weather".into(),
            description: Some("Get the weather".into()),
            parameters: serde_json::json!({"type":"object","properties":{}}),
        },
    }];
    let req = req_with(
        vec![ChatMessage::text(MessageRole::User, "Hi".into())],
        Some(tools),
    );
    let body = build_body(&req).expect("body");
    let t = &body["tools"][0];
    assert_eq!(t["name"], "get_weather");
    assert_eq!(t["description"], "Get the weather");
    assert_eq!(t["input_schema"]["type"], "object");
    assert!(body.get("tool_choice").is_none());
}

#[test]
fn build_body_translates_assistant_tool_calls() {
    let assistant = ChatMessage {
        reasoning: None,
        role: MessageRole::Assistant,
        content: String::new(),
        tool_calls: Some(vec![ToolCall {
            id: "toolu_1".into(),
            r#type: "function".into(),
            function: ToolCallFunction {
                name: "get_weather".into(),
                arguments: r#"{"city":"Perth"}"#.into(),
            },
        }]),
        tool_call_id: None,
        attachments: Vec::new(),
    };
    let req = req_with(
        vec![
            ChatMessage::text(MessageRole::User, "weather?".into()),
            assistant,
        ],
        None,
    );
    let body = build_body(&req).expect("body");
    let msg = &body["messages"][1];
    assert_eq!(msg["role"], "assistant");
    assert_eq!(msg["content"].as_array().unwrap().len(), 1);
    let block = &msg["content"][0];
    assert_eq!(block["type"], "tool_use");
    assert_eq!(block["id"], "toolu_1");
    assert_eq!(block["name"], "get_weather");
    assert_eq!(block["input"]["city"], "Perth");
}

#[test]
fn build_body_translates_tool_result_to_user_block() {
    let tool_result = ChatMessage {
        reasoning: None,
        role: MessageRole::Tool,
        content: "18C and sunny".into(),
        tool_calls: None,
        tool_call_id: Some("toolu_1".into()),
        attachments: Vec::new(),
    };
    let req = req_with(vec![tool_result], None);
    let body = build_body(&req).expect("body");
    let msg = &body["messages"][0];
    assert_eq!(msg["role"], "user");
    let block = &msg["content"][0];
    assert_eq!(block["type"], "tool_result");
    assert_eq!(block["tool_use_id"], "toolu_1");
    assert_eq!(block["content"], "18C and sunny");
}

#[test]
fn build_body_assistant_tool_call_with_text_keeps_text_block() {
    let assistant = ChatMessage {
        reasoning: None,
        role: MessageRole::Assistant,
        content: "Let me check.".into(),
        tool_calls: Some(vec![ToolCall {
            id: "toolu_2".into(),
            r#type: "function".into(),
            function: ToolCallFunction {
                name: "search".into(),
                arguments: "{}".into(),
            },
        }]),
        tool_call_id: None,
        attachments: Vec::new(),
    };
    let req = req_with(vec![assistant], None);
    let body = build_body(&req).expect("body");
    let content = body["messages"][0]["content"].as_array().unwrap();
    assert_eq!(content.len(), 2);
    assert_eq!(content[0]["type"], "text");
    assert_eq!(content[0]["text"], "Let me check.");
    assert_eq!(content[1]["type"], "tool_use");
}

#[test]
fn build_body_enables_adaptive_thinking_with_summarized_display() {
    let req = req_with(
        vec![ChatMessage::text(MessageRole::User, "Hi".into())],
        None,
    );
    let body = build_body(&req).expect("body");
    assert_eq!(body["thinking"]["type"], "adaptive");
    assert_eq!(body["thinking"]["display"], "summarized");
}

#[test]
fn thinking_mode_classifies_families() {
    for m in [
        "claude-opus-4-6",
        "claude-opus-4-7",
        "claude-opus-4-8",
        "claude-sonnet-4-6",
        "claude-opus-4-8-20260101",
    ] {
        assert_eq!(thinking_mode(m), ThinkingMode::Adaptive, "{m}");
    }
    for m in [
        "claude-sonnet-4-5-20250929",
        "claude-opus-4-5",
        "claude-opus-4-1",
        "claude-opus-4-0",
        "claude-sonnet-4-0",
        "claude-opus-4-20250514",
        "claude-sonnet-4-20250514",
        "claude-haiku-4-5",
        "claude-haiku-4-5-20251001",
    ] {
        assert_eq!(thinking_mode(m), ThinkingMode::Enabled, "{m}");
    }
    for m in [
        "claude-3-5-haiku-20241022",
        "claude-haiku-4-6",
        "some-unknown-model",
    ] {
        assert_eq!(thinking_mode(m), ThinkingMode::Off, "{m}");
    }
}

#[test]
fn enabled_budget_is_valid_for_default_and_small_max_tokens() {
    let b = enabled_budget_tokens(DEFAULT_MAX_TOKENS, None).unwrap();
    assert!((1024..DEFAULT_MAX_TOKENS).contains(&b), "budget={b}");
    let b = enabled_budget_tokens(64_000, None).unwrap();
    assert!((1024..=16_000).contains(&b) && b < 64_000, "budget={b}");
    assert_eq!(enabled_budget_tokens(1024, None), None);
    assert_eq!(enabled_budget_tokens(500, None), None);
    assert_eq!(enabled_budget_tokens(1025, None), Some(1024));
}

#[test]
fn enabled_budget_honours_client_request_clamped() {
    assert_eq!(enabled_budget_tokens(64_000, Some(8_000)), Some(8_000));
    assert_eq!(enabled_budget_tokens(64_000, Some(10)), Some(1024));
    assert_eq!(enabled_budget_tokens(4_096, Some(99_999)), Some(4_095));
    assert_eq!(enabled_budget_tokens(64_000, Some(20_000)), Some(20_000));
    assert_eq!(enabled_budget_tokens(1024, Some(4_000)), None);
}

#[test]
fn build_body_seeded_sonnet_4_5_uses_enabled_thinking_not_adaptive() {
    let req = req_model("claude-sonnet-4-5-20250929", None, None);
    let body = build_body(&req).expect("body");
    assert_eq!(body["thinking"]["type"], "enabled");
    let budget = body["thinking"]["budget_tokens"].as_u64().unwrap();
    let max = body["max_tokens"].as_u64().unwrap();
    assert!(budget >= 1024, "budget {budget} below Anthropic minimum");
    assert!(
        budget < max,
        "budget_tokens {budget} must be < max_tokens {max} or Anthropic 400s"
    );
    assert_ne!(body["thinking"]["type"], "adaptive");
}

#[test]
fn build_body_haiku_4_5_uses_enabled_thinking() {
    let req = req_model("claude-haiku-4-5-20251001", None, None);
    let body = build_body(&req).expect("body");
    assert_eq!(body["thinking"]["type"], "enabled");
    let budget = body["thinking"]["budget_tokens"].as_u64().unwrap();
    let max = body["max_tokens"].as_u64().unwrap();
    assert!(budget >= 1024, "budget {budget} below Anthropic minimum");
    assert!(
        budget < max,
        "budget_tokens {budget} must be < max_tokens {max} or Anthropic 400s"
    );
    assert_ne!(body["thinking"]["type"], "adaptive");
}

#[test]
fn build_body_opus_4_7_keeps_adaptive_and_omits_temperature() {
    let req = req_model("claude-opus-4-7", Some(0.7), None);
    let body = build_body(&req).expect("body");
    assert_eq!(body["thinking"]["type"], "adaptive");
    assert_eq!(body["thinking"]["display"], "summarized");
    assert!(
        body.get("temperature").is_none(),
        "Opus 4.7 400s on temperature — it must be stripped"
    );
}

#[test]
fn build_body_opus_4_8_omits_temperature_under_thinking() {
    let req = req_model("claude-opus-4-8", Some(0.3), None);
    let body = build_body(&req).expect("body");
    assert_eq!(body["thinking"]["type"], "adaptive");
    assert!(body.get("temperature").is_none());
}

#[test]
fn build_body_enabled_thinking_strips_temperature() {
    let req = req_model("claude-sonnet-4-5-20250929", Some(0.5), None);
    let body = build_body(&req).expect("body");
    assert_eq!(body["thinking"]["type"], "enabled");
    assert!(body.get("temperature").is_none());
}

#[test]
fn build_body_non_thinking_model_keeps_temperature() {
    let req = req_model("claude-3-5-haiku-20241022", Some(0.9), None);
    let body = build_body(&req).expect("body");
    assert!(body.get("thinking").is_none());
    let temp = body["temperature"].as_f64().expect("temperature present");
    assert!((temp - 0.9).abs() < 1e-6, "temperature={temp}");
}

#[test]
fn build_body_enabled_thinking_omitted_when_max_tokens_too_small() {
    let req = req_model("claude-sonnet-4-5-20250929", None, Some(512));
    let body = build_body(&req).expect("body");
    assert!(body.get("thinking").is_none());
}

#[test]
fn build_body_adaptive_model_keeps_thinking_when_no_temperature() {
    let req = req_model("claude-opus-4-6", None, None);
    let body = build_body(&req).expect("body");
    assert_eq!(body["thinking"]["type"], "adaptive");
    assert!(body.get("temperature").is_none());
}

fn req_budget(model: &str, max_tokens: Option<u32>, thinking_budget: Option<u32>) -> ChatRequest {
    ChatRequest {
        model: model.into(),
        messages: vec![ChatMessage::text(MessageRole::User, "Hi".into())],
        max_tokens,
        thinking_budget,
        ..Default::default()
    }
}

#[test]
fn build_body_enabled_honours_client_thinking_budget() {
    let req = req_budget("claude-sonnet-4-5-20250929", Some(64_000), Some(9_000));
    let body = build_body(&req).expect("body");
    assert_eq!(body["thinking"]["type"], "enabled");
    assert_eq!(body["thinking"]["budget_tokens"], 9_000);
}

#[test]
fn build_body_adaptive_model_ignores_thinking_budget() {
    let req = req_budget("claude-opus-4-8", Some(64_000), Some(9_000));
    let body = build_body(&req).expect("body");
    assert_eq!(body["thinking"]["type"], "adaptive");
    assert!(
        body["thinking"].get("budget_tokens").is_none(),
        "adaptive thinking must not carry budget_tokens"
    );
}

#[test]
fn build_body_non_thinking_model_ignores_thinking_budget() {
    let req = req_budget("claude-3-5-haiku-20241022", Some(64_000), Some(9_000));
    let body = build_body(&req).expect("body");
    assert!(body.get("thinking").is_none());
}

#[test]
fn build_body_omits_tools_when_absent() {
    let req = req_with(
        vec![ChatMessage::text(MessageRole::User, "Hi".into())],
        None,
    );
    let body = build_body(&req).expect("body");
    assert!(body.get("tools").is_none());
    let block = &body["messages"][0]["content"][0];
    assert_eq!(block["type"], "text");
    assert_eq!(block["text"], "Hi");
    assert_eq!(block["cache_control"]["type"], "ephemeral");
}

#[test]
fn build_body_marks_system_with_cache_control() {
    let req = req_with(
        vec![
            ChatMessage::text(MessageRole::System, "You are helpful.".into()),
            ChatMessage::text(MessageRole::User, "Hi".into()),
        ],
        None,
    );
    let body = build_body(&req).expect("body");
    let system = &body["system"];
    assert!(system.is_array(), "system must be a content-block array");
    assert_eq!(system[0]["type"], "text");
    assert_eq!(system[0]["text"], "You are helpful.");
    assert_eq!(system[0]["cache_control"]["type"], "ephemeral");
}

#[test]
fn build_body_marks_last_two_messages_with_cache_control() {
    let req = req_with(
        vec![
            ChatMessage::text(MessageRole::User, "first".into()),
            ChatMessage::text(MessageRole::Assistant, "reply".into()),
            ChatMessage::text(MessageRole::User, "second".into()),
        ],
        None,
    );
    let body = build_body(&req).expect("body");
    let msgs = body["messages"].as_array().unwrap();
    assert_eq!(msgs.len(), 3);
    assert_eq!(msgs[0]["content"], "first");
    for idx in [1usize, 2] {
        let last_block = msgs[idx]["content"]
            .as_array()
            .and_then(|b| b.last())
            .expect("block array");
        assert_eq!(
            last_block["cache_control"]["type"], "ephemeral",
            "message {idx} must carry a cache breakpoint"
        );
    }
}

#[test]
fn build_body_stays_within_four_cache_breakpoints() {
    let mut msgs = vec![ChatMessage::text(MessageRole::System, "sys".into())];
    for i in 0..6 {
        let role = if i % 2 == 0 {
            MessageRole::User
        } else {
            MessageRole::Assistant
        };
        msgs.push(ChatMessage::text(role, format!("turn {i}")));
    }
    let body = build_body(&req_with(msgs, None)).expect("body");

    let mut breakpoints = 0;
    if let Some(sys) = body["system"].as_array() {
        breakpoints += sys
            .iter()
            .filter(|b| b.get("cache_control").is_some())
            .count();
    }
    for m in body["messages"].as_array().unwrap() {
        if let Some(blocks) = m["content"].as_array() {
            breakpoints += blocks
                .iter()
                .filter(|b| b.get("cache_control").is_some())
                .count();
        }
    }
    assert!(
        breakpoints <= 4,
        "expected <=4 cache breakpoints, got {breakpoints}"
    );
    assert_eq!(breakpoints, 3);
}

#[test]
fn build_body_marks_cache_control_on_existing_block_array() {
    let tool_result = ChatMessage {
        reasoning: None,
        role: MessageRole::Tool,
        content: "result text".into(),
        tool_calls: None,
        tool_call_id: Some("toolu_1".into()),
        attachments: Vec::new(),
    };
    let req = req_with(
        vec![
            ChatMessage::text(MessageRole::User, "do it".into()),
            tool_result,
        ],
        None,
    );
    let body = build_body(&req).expect("body");
    let blocks = body["messages"][1]["content"].as_array().unwrap();
    assert_eq!(blocks.len(), 1);
    assert_eq!(blocks[0]["type"], "tool_result");
    assert_eq!(blocks[0]["cache_control"]["type"], "ephemeral");
}

#[test]
fn shared_api_keys_are_sent_as_x_api_key() {
    let creds = Credential::new(secrecy::SecretString::from(String::from("sk-ant-test")));
    assert_eq!(auth_header(&creds), ("x-api-key", "sk-ant-test"));
}

#[test]
fn build_body_refuses_tool_call_arguments_that_are_not_an_object() {
    let assistant = ChatMessage {
        reasoning: None,
        role: MessageRole::Assistant,
        content: String::new(),
        tool_calls: Some(vec![ToolCall {
            id: "toolu_1".into(),
            r#type: "function".into(),
            function: ToolCallFunction {
                name: "get_weather".into(),
                arguments: "not json".into(),
            },
        }]),
        tool_call_id: None,
        attachments: Vec::new(),
    };
    let req = req_with(
        vec![
            ChatMessage::text(MessageRole::User, "weather?".into()),
            assistant,
        ],
        None,
    );
    assert!(matches!(
        build_body(&req),
        Err(crate::providers::ProviderError::BadRequest(message))
            if message == crate::providers::TOOL_CALL_ARGUMENTS_INVALID
    ));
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
        model: "claude-sonnet-4-5".into(),
        messages: carried_conversation(),
        ..Default::default()
    };
    let body = build_body(&request).expect("body");
    assert_each_image_follows_its_own_question(&body);
}

#[test]
fn unfinished_or_conflicting_tool_blocks_cannot_finish_successfully() {
    let mut state = StreamState::default();
    let start =
        r#"{"index":0,"content_block":{"type":"tool_use","id":"call","name":"read","input":{}}}"#;
    assert!(state.handle("content_block_start", start).is_none());
    assert!(matches!(
        state.handle("content_block_start", start),
        Some(Err(_))
    ));
    assert!(matches!(state.handle("message_stop", "{}"), Some(Err(_))));
}
