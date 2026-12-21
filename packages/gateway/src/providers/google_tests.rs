use super::*;
use crate::providers::{
    ChatMessage, ChatRequest, MessageRole, ToolCall, ToolCallFunction, ToolDefinition, ToolFunction,
};
use serde_json::json;

fn parse(raw: &str) -> GeminiChunk {
    serde_json::from_str(raw).unwrap()
}

#[test]
fn parses_delta_and_usage() {
    let raw = r#"{"candidates":[{"content":{"parts":[{"text":"Hi"}]}}],"usageMetadata":{"promptTokenCount":5,"candidatesTokenCount":1}}"#;
    let mut state = StreamState::default();
    let events = state.collect(parse(raw));
    assert_eq!(events.len(), 1);
    match &events[0] {
        Ok(ChatEvent::Delta(s)) => assert_eq!(s, "Hi"),
        other => panic!("unexpected: {other:?}"),
    }
    assert_eq!(state.last_prompt, 5);
    assert_eq!(state.last_completion, 1);
    assert!(!state.done_emitted);
}

#[test]
fn emits_usage_and_done_on_finish() {
    let raw = r#"{"candidates":[{"content":{"parts":[]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":7,"candidatesTokenCount":12}}"#;
    let mut state = StreamState::default();
    let events = state.collect(parse(raw));
    assert_eq!(events.len(), 2);
    assert!(state.done_emitted);
    match &events[0] {
        Ok(ChatEvent::Usage {
            prompt_tokens,
            completion_tokens,
            ..
        }) => {
            assert_eq!(*prompt_tokens, 7);
            assert_eq!(*completion_tokens, 12);
        }
        other => panic!("unexpected: {other:?}"),
    }
    match &events[1] {
        Ok(ChatEvent::Done { finish_reason }) => assert_eq!(finish_reason, "stop"),
        other => panic!("unexpected: {other:?}"),
    }
}

#[test]
fn thinking_tokens_count_as_output_and_reasoning_and_cached_tokens_as_cache_read() {
    let raw = r#"{"candidates":[{"content":{"parts":[]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":1000,"candidatesTokenCount":40,"thoughtsTokenCount":160,"cachedContentTokenCount":600,"toolUsePromptTokenCount":25}}"#;
    let mut state = StreamState::default();
    let events = state.collect(parse(raw));
    match &events[0] {
        Ok(ChatEvent::Usage {
            prompt_tokens,
            completion_tokens,
            reasoning_tokens,
            cache_read_tokens,
            cache_write_tokens,
        }) => {
            assert_eq!(*prompt_tokens, 1025);
            assert_eq!(*completion_tokens, 200);
            assert_eq!(*reasoning_tokens, Some(160));
            assert_eq!(*cache_read_tokens, Some(600));
            assert!(*cache_read_tokens <= Some(*prompt_tokens));
            assert_eq!(*cache_write_tokens, None);
        }
        other => panic!("unexpected: {other:?}"),
    }
}

#[test]
fn usage_metadata_from_an_earlier_chunk_carries_to_the_finish_chunk() {
    let mut state = StreamState::default();
    state.collect(parse(
        r#"{"candidates":[{"content":{"parts":[{"text":"a"}]}}],"usageMetadata":{"promptTokenCount":10,"thoughtsTokenCount":5,"cachedContentTokenCount":4}}"#,
    ));
    let events = state.collect(parse(
        r#"{"candidates":[{"content":{"parts":[]},"finishReason":"STOP"}],"usageMetadata":{"candidatesTokenCount":3}}"#,
    ));
    match &events[0] {
        Ok(ChatEvent::Usage {
            prompt_tokens,
            completion_tokens,
            reasoning_tokens,
            cache_read_tokens,
            ..
        }) => {
            assert_eq!(*prompt_tokens, 10);
            assert_eq!(*completion_tokens, 8);
            assert_eq!(*reasoning_tokens, Some(5));
            assert_eq!(*cache_read_tokens, Some(4));
        }
        other => panic!("unexpected: {other:?}"),
    }
}

#[test]
fn a_model_without_thinking_or_cache_keeps_the_optional_fields_absent() {
    let raw = r#"{"candidates":[{"content":{"parts":[]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":7,"candidatesTokenCount":12}}"#;
    let mut state = StreamState::default();
    match &state.collect(parse(raw))[0] {
        Ok(ChatEvent::Usage {
            reasoning_tokens,
            cache_read_tokens,
            ..
        }) => {
            assert_eq!(*reasoning_tokens, None);
            assert_eq!(*cache_read_tokens, None);
        }
        other => panic!("unexpected: {other:?}"),
    }
}

#[test]
fn function_call_emits_tool_call_with_json_string_args() {
    let raw = r#"{"candidates":[{"content":{"parts":[{"functionCall":{"name":"get_weather","args":{"city":"Perth"}}}]}}]}"#;
    let mut state = StreamState::default();
    let events = state.collect(parse(raw));
    assert_eq!(events.len(), 1);
    match &events[0] {
        Ok(ChatEvent::ToolCall {
            id,
            name,
            arguments,
        }) => {
            assert!(
                id.strip_prefix("call_")
                    .is_some_and(|raw| uuid::Uuid::parse_str(raw).is_ok())
            );
            assert_eq!(name, "get_weather");
            assert_eq!(arguments, r#"{"city":"Perth"}"#);
        }
        other => panic!("unexpected: {other:?}"),
    }
    assert!(state.saw_tool_call);
}

#[test]
fn function_call_uses_provided_id() {
    let raw = r#"{"candidates":[{"content":{"parts":[{"functionCall":{"id":"fc_abc","name":"ping","args":{}}}]}}]}"#;
    let mut state = StreamState::default();
    let events = state.collect(parse(raw));
    match &events[0] {
        Ok(ChatEvent::ToolCall { id, arguments, .. }) => {
            assert_eq!(id, "fc_abc");
            assert_eq!(arguments, "{}");
        }
        other => panic!("unexpected: {other:?}"),
    }
}

#[test]
fn function_call_with_stop_finishes_as_tool_calls() {
    let raw = r#"{"candidates":[{"content":{"parts":[{"functionCall":{"name":"f","args":{"a":1}}}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":3,"candidatesTokenCount":4}}"#;
    let mut state = StreamState::default();
    let events = state.collect(parse(raw));
    assert_eq!(events.len(), 3);
    assert!(matches!(events[0], Ok(ChatEvent::ToolCall { .. })));
    assert!(matches!(events[1], Ok(ChatEvent::Usage { .. })));
    match &events[2] {
        Ok(ChatEvent::Done { finish_reason }) => assert_eq!(finish_reason, "tool_calls"),
        other => panic!("unexpected: {other:?}"),
    }
}

#[test]
fn tool_call_carries_over_to_later_finish_chunk() {
    let mut state = StreamState::default();
    let call =
        r#"{"candidates":[{"content":{"parts":[{"functionCall":{"name":"f","args":{}}}]}}]}"#;
    state.collect(parse(call));
    let finish = r#"{"candidates":[{"content":{"parts":[]},"finishReason":"STOP"}]}"#;
    let events = state.collect(parse(finish));
    match events.last().unwrap() {
        Ok(ChatEvent::Done { finish_reason }) => assert_eq!(finish_reason, "tool_calls"),
        other => panic!("unexpected: {other:?}"),
    }
}

#[test]
fn thought_part_emits_reasoning() {
    let raw = r#"{"candidates":[{"content":{"parts":[{"text":"Let me think","thought":true}]}}]}"#;
    let mut state = StreamState::default();
    let events = state.collect(parse(raw));
    assert_eq!(events.len(), 1);
    match &events[0] {
        Ok(ChatEvent::Reasoning { thinking }) => assert_eq!(thinking, "Let me think"),
        other => panic!("unexpected: {other:?}"),
    }
}

#[test]
fn maps_finish_reasons() {
    assert_eq!(map_finish_reason("STOP"), "stop");
    assert_eq!(map_finish_reason("MAX_TOKENS"), "length");
    for reason in [
        "SAFETY",
        "RECITATION",
        "LANGUAGE",
        "ESCALATION",
        "PUP_LIMITED_DISABLED",
        "BLOCKLIST",
        "PROHIBITED_CONTENT",
        "SPII",
        "IMAGE_SAFETY",
        "IMAGE_RECITATION",
        "IMAGE_PROHIBITED_CONTENT",
    ] {
        assert_eq!(map_finish_reason(reason), "content_filter");
    }
    assert_eq!(map_finish_reason("SOMETHING_NEW"), "stop");
}

#[test]
fn done_emitted_only_once() {
    let mut state = StreamState::default();
    let raw = r#"{"candidates":[{"content":{"parts":[]},"finishReason":"STOP"}]}"#;
    let first = state.collect(parse(raw));
    assert_eq!(first.len(), 2);
    let second = state.collect(parse(raw));
    assert!(second.is_empty());
}

fn req_with(messages: Vec<ChatMessage>, tools: Option<Vec<ToolDefinition>>) -> ChatRequest {
    req_with_model("gemini-2.5-pro", messages, tools)
}

fn req_with_model(
    model: &str,
    messages: Vec<ChatMessage>,
    tools: Option<Vec<ToolDefinition>>,
) -> ChatRequest {
    ChatRequest {
        model: model.into(),
        messages,
        temperature: None,
        max_tokens: None,
        tools,
        ..Default::default()
    }
}

#[test]
fn build_body_translates_tools_to_function_declarations() {
    let tools = vec![ToolDefinition {
        r#type: "function".into(),
        function: ToolFunction {
            name: "get_weather".into(),
            description: Some("Get the weather".into()),
            parameters: json!({"type":"object","properties":{}}),
        },
    }];
    let req = req_with(
        vec![ChatMessage::text(MessageRole::User, "Hi".into())],
        Some(tools),
    );
    let body = build_body(&req).expect("body");
    let decl = &body["tools"][0]["functionDeclarations"][0];
    assert_eq!(decl["name"], "get_weather");
    assert_eq!(decl["description"], "Get the weather");
    assert_eq!(decl["parameters"]["type"], "object");
    assert!(body.get("tool_choice").is_none());
}

#[test]
fn build_body_omits_tools_when_absent() {
    let req = req_with(
        vec![ChatMessage::text(MessageRole::User, "Hi".into())],
        None,
    );
    let body = build_body(&req).expect("body");
    assert!(body.get("tools").is_none());
    assert_eq!(body["contents"][0]["parts"][0]["text"], "Hi");
    assert_eq!(body["contents"][0]["role"], "user");
}

#[test]
fn build_body_translates_assistant_tool_calls() {
    let assistant = ChatMessage {
        reasoning: None,
        role: MessageRole::Assistant,
        content: String::new(),
        tool_calls: Some(vec![ToolCall {
            id: "call_1".into(),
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
    let msg = &body["contents"][1];
    assert_eq!(msg["role"], "model");
    let parts = msg["parts"].as_array().unwrap();
    assert_eq!(parts.len(), 1);
    let fc = &parts[0]["functionCall"];
    assert_eq!(fc["name"], "get_weather");
    assert_eq!(fc["id"], "call_1");
    assert_eq!(fc["args"]["city"], "Perth");
}

#[test]
fn build_body_translates_tool_result_to_function_response() {
    let assistant = ChatMessage {
        reasoning: None,
        role: MessageRole::Assistant,
        content: String::new(),
        tool_calls: Some(vec![ToolCall {
            id: "call_1".into(),
            r#type: "function".into(),
            function: ToolCallFunction {
                name: "get_weather".into(),
                arguments: "{}".into(),
            },
        }]),
        tool_call_id: None,
        attachments: Vec::new(),
    };
    let tool_result = ChatMessage {
        reasoning: None,
        role: MessageRole::Tool,
        content: "18C and sunny".into(),
        tool_calls: None,
        tool_call_id: Some("call_1".into()),
        attachments: Vec::new(),
    };
    let req = req_with(vec![assistant, tool_result], None);
    let body = build_body(&req).expect("body");
    let msg = &body["contents"][1];
    assert_eq!(msg["role"], "user");
    let fr = &msg["parts"][0]["functionResponse"];
    assert_eq!(fr["name"], "get_weather");
    assert_eq!(fr["id"], "call_1");
    assert_eq!(fr["response"]["result"], "18C and sunny");
}

#[test]
fn build_body_tool_result_json_content_passthrough() {
    let assistant = ChatMessage {
        reasoning: None,
        role: MessageRole::Assistant,
        content: String::new(),
        tool_calls: Some(vec![ToolCall {
            id: "call_9".into(),
            r#type: "function".into(),
            function: ToolCallFunction {
                name: "lookup".into(),
                arguments: "{}".into(),
            },
        }]),
        tool_call_id: None,
        attachments: Vec::new(),
    };
    let tool_result = ChatMessage {
        reasoning: None,
        role: MessageRole::Tool,
        content: r#"{"temp":18,"sky":"clear"}"#.into(),
        tool_calls: None,
        tool_call_id: Some("call_9".into()),
        attachments: Vec::new(),
    };
    let req = req_with(vec![assistant, tool_result], None);
    let body = build_body(&req).expect("body");
    let fr = &body["contents"][1]["parts"][0]["functionResponse"];
    assert_eq!(fr["response"]["temp"], 18);
    assert_eq!(fr["response"]["sky"], "clear");
}

#[test]
fn build_body_enables_include_thoughts() {
    let req = req_with(
        vec![ChatMessage::text(MessageRole::User, "Hi".into())],
        None,
    );
    let body = build_body(&req).expect("body");
    assert_eq!(
        body["generationConfig"]["thinkingConfig"]["includeThoughts"],
        true
    );
}

#[test]
fn is_thinking_model_allowlist() {
    for id in [
        "gemini-2.5-pro",
        "gemini-2.5-flash",
        "gemini-2.5-flash-lite",
        "gemini-3-flash",
        "gemini-3.1-pro",
        "gemini-3.5-flash",
    ] {
        assert!(is_thinking_model(id), "{id} should be thinking-capable");
    }
    for id in [
        "gemini-2.0-flash",
        "gemini-2.0-flash-001",
        "gemini-1.5-pro",
        "gemini-1.5-flash",
        "gemini-1.5-pro-003",
        "gemini-pro",
    ] {
        assert!(!is_thinking_model(id), "{id} must NOT be thinking-capable");
    }
}

#[test]
fn build_body_keeps_thinking_config_for_gemini_2_5_flash() {
    let req = req_with_model(
        "gemini-2.5-flash",
        vec![ChatMessage::text(MessageRole::User, "Hi".into())],
        None,
    );
    let body = build_body(&req).expect("body");
    assert_eq!(
        body["generationConfig"]["thinkingConfig"]["includeThoughts"],
        true
    );
}

#[test]
fn build_body_keeps_thinking_config_for_gemini_3() {
    let req = req_with_model(
        "gemini-3-flash",
        vec![ChatMessage::text(MessageRole::User, "Hi".into())],
        None,
    );
    let body = build_body(&req).expect("body");
    assert_eq!(
        body["generationConfig"]["thinkingConfig"]["includeThoughts"],
        true
    );
}

#[test]
fn build_body_omits_thinking_config_for_gemini_2_0_flash() {
    let req = req_with_model(
        "gemini-2.0-flash",
        vec![ChatMessage::text(MessageRole::User, "Hi".into())],
        None,
    );
    let body = build_body(&req).expect("body");
    assert!(
        body["generationConfig"].get("thinkingConfig").is_none(),
        "gemini-2.0-flash must not carry thinkingConfig"
    );
}

#[test]
fn build_body_omits_thinking_config_for_gemini_1_5_pro() {
    let req = req_with_model(
        "gemini-1.5-pro",
        vec![ChatMessage::text(MessageRole::User, "Hi".into())],
        None,
    );
    let body = build_body(&req).expect("body");
    assert!(
        body["generationConfig"].get("thinkingConfig").is_none(),
        "gemini-1.5-pro must not carry thinkingConfig"
    );
}

fn req_thinking_budget(model: &str, thinking_budget: Option<u32>) -> ChatRequest {
    ChatRequest {
        model: model.into(),
        messages: vec![ChatMessage::text(MessageRole::User, "Hi".into())],
        thinking_budget,
        ..Default::default()
    }
}

#[test]
fn build_body_forwards_thinking_budget_for_gemini_2_5() {
    let req = req_thinking_budget("gemini-2.5-flash", Some(8_000));
    let body = build_body(&req).expect("body");
    assert_eq!(
        body["generationConfig"]["thinkingConfig"]["thinkingBudget"],
        8_000
    );
    assert_eq!(
        body["generationConfig"]["thinkingConfig"]["includeThoughts"],
        true
    );
}

#[test]
fn build_body_omits_thinking_budget_for_gemini_3() {
    let req = req_thinking_budget("gemini-3-flash", Some(8_000));
    let body = build_body(&req).expect("body");
    assert_eq!(
        body["generationConfig"]["thinkingConfig"]["includeThoughts"],
        true
    );
    assert!(
        body["generationConfig"]["thinkingConfig"]
            .get("thinkingBudget")
            .is_none(),
        "gemini-3 must not carry a numeric thinkingBudget"
    );
}

#[test]
fn build_body_omits_thinking_config_for_non_thinking_model_with_budget() {
    let req = req_thinking_budget("gemini-2.0-flash", Some(8_000));
    let body = build_body(&req).expect("body");
    assert!(
        body["generationConfig"].get("thinkingConfig").is_none(),
        "gemini-2.0-flash must not carry thinkingConfig even with a budget"
    );
}

#[test]
fn build_body_gemini_2_5_without_budget_has_no_thinking_budget() {
    let req = req_thinking_budget("gemini-2.5-pro", None);
    let body = build_body(&req).expect("body");
    assert_eq!(
        body["generationConfig"]["thinkingConfig"]["includeThoughts"],
        true
    );
    assert!(
        body["generationConfig"]["thinkingConfig"]
            .get("thinkingBudget")
            .is_none()
    );
}

#[test]
fn is_budget_thinking_model_only_matches_gemini_2_5() {
    assert!(is_budget_thinking_model("gemini-2.5-pro"));
    assert!(is_budget_thinking_model("gemini-2.5-flash"));
    assert!(!is_budget_thinking_model("gemini-3-flash"));
    assert!(!is_budget_thinking_model("gemini-2.0-flash"));
    assert!(!is_budget_thinking_model("gemini-1.5-pro"));
}

#[test]
fn build_body_system_goes_to_system_instruction() {
    let req = req_with(
        vec![
            ChatMessage::text(MessageRole::System, "Be terse".into()),
            ChatMessage::text(MessageRole::User, "Hi".into()),
        ],
        None,
    );
    let body = build_body(&req).expect("body");
    assert_eq!(body["systemInstruction"]["parts"][0]["text"], "Be terse");
    assert_eq!(body["contents"].as_array().unwrap().len(), 1);
}

fn embed_req(input: Vec<&str>, dimensions: Option<u32>) -> EmbeddingsRequest {
    EmbeddingsRequest {
        model: "text-embedding-004".into(),
        input: input.into_iter().map(|s| s.to_string()).collect(),
        dimensions,
    }
}

#[test]
fn build_embeddings_body_qualifies_model_per_request() {
    let req = embed_req(vec!["a", "b"], None);
    let body = build_embeddings_body(&req);
    let reqs = body["requests"].as_array().unwrap();
    assert_eq!(reqs.len(), 2);
    assert_eq!(reqs[0]["model"], "models/text-embedding-004");
    assert_eq!(reqs[0]["content"]["parts"][0]["text"], "a");
    assert_eq!(reqs[1]["content"]["parts"][0]["text"], "b");
    assert!(reqs[0].get("outputDimensionality").is_none());
}

#[test]
fn build_embeddings_body_passes_output_dimensionality() {
    let req = embed_req(vec!["x"], Some(256));
    let body = build_embeddings_body(&req);
    assert_eq!(body["requests"][0]["outputDimensionality"], 256);
}

#[test]
fn parse_embeddings_response_maps_values_in_order() {
    let json = serde_json::json!({
        "embeddings": [ { "values": [0.1, 0.2] }, { "values": [0.3, 0.4] } ]
    });
    let resp = parse_embeddings_response(serde_json::from_value(json).unwrap());
    assert_eq!(resp.embeddings.len(), 2);
    assert_eq!(resp.embeddings[0].index, 0);
    assert_eq!(resp.embeddings[0].vector, vec![0.1f32, 0.2]);
    assert_eq!(resp.embeddings[1].index, 1);
    assert_eq!(resp.prompt_tokens, 0);
}

#[test]
fn parse_embeddings_response_rejects_missing_embeddings() {
    let json = serde_json::json!({ "foo": 1 });
    assert!(serde_json::from_value::<GeminiEmbeddingsReply>(json).is_err());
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
        model: "gemini-2.5-flash".into(),
        messages: carried_conversation(),
        ..Default::default()
    };
    let body = build_body(&request).expect("body");
    assert_each_image_follows_its_own_question(&body);
}

#[test]
fn a_truncated_candidate_cannot_promote_a_call_to_success() {
    let raw = r#"{"candidates":[{"content":{"parts":[{"functionCall":{"name":"read","args":{}}}]},"finishReason":"MAX_TOKENS"}]}"#;
    assert!(matches!(
        StreamState::default().collect(parse(raw)).as_slice(),
        [Err(_)]
    ));
}
