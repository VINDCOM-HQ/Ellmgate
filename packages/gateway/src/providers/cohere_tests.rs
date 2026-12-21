use super::*;
use crate::providers::{
    ChatMessage, ChatRequest, MessageRole, ToolCall, ToolCallFunction, ToolDefinition, ToolFunction,
};
use serde_json::json;

fn parse(raw: &str) -> CohereEvent {
    serde_json::from_str(raw).unwrap()
}

#[test]
fn parses_content_delta() {
    let raw = r#"{"type":"content-delta","delta":{"message":{"content":{"text":"hi"}}}}"#;
    let mut state = StreamState::default();
    let events = state.collect(parse(raw));
    assert_eq!(events.len(), 1);
    match &events[0] {
        Ok(ChatEvent::Delta(s)) => assert_eq!(s, "hi"),
        other => panic!("unexpected: {other:?}"),
    }
}

#[test]
fn tool_plan_delta_emits_reasoning() {
    let raw = r#"{"type":"tool-plan-delta","delta":{"message":{"tool_plan":"I will check the weather."}}}"#;
    let mut state = StreamState::default();
    let events = state.collect(parse(raw));
    assert_eq!(events.len(), 1);
    match &events[0] {
        Ok(ChatEvent::Reasoning { thinking }) => {
            assert_eq!(thinking, "I will check the weather.")
        }
        other => panic!("unexpected: {other:?}"),
    }
}

#[test]
fn message_end_emits_usage_then_done() {
    let raw = r#"{"type":"message-end","delta":{"finish_reason":"complete","usage":{"billed_units":{"input_tokens":5,"output_tokens":7}}}}"#;
    let mut state = StreamState::default();
    let events = state.collect(parse(raw));
    assert_eq!(events.len(), 2);
    match &events[0] {
        Ok(ChatEvent::Usage {
            prompt_tokens,
            completion_tokens,
            ..
        }) => {
            assert_eq!(*prompt_tokens, 5);
            assert_eq!(*completion_tokens, 7);
        }
        other => panic!("unexpected: {other:?}"),
    }
    match &events[1] {
        Ok(ChatEvent::Done { finish_reason }) => assert_eq!(finish_reason, "stop"),
        other => panic!("unexpected: {other:?}"),
    }
}

#[test]
fn message_end_without_usage_still_emits_done() {
    let raw = r#"{"type":"message-end","delta":{"finish_reason":"complete"}}"#;
    let mut state = StreamState::default();
    let events = state.collect(parse(raw));
    assert_eq!(events.len(), 1);
    match &events[0] {
        Ok(ChatEvent::Done { finish_reason }) => assert_eq!(finish_reason, "stop"),
        other => panic!("unexpected: {other:?}"),
    }
}

#[test]
fn duplicate_message_end_emits_done_only_once() {
    let raw = r#"{"type":"message-end","delta":{"finish_reason":"complete"}}"#;
    let mut state = StreamState::default();
    assert_eq!(state.collect(parse(raw)).len(), 1);
    assert!(state.collect(parse(raw)).is_empty());
}

#[test]
fn streamed_tool_call_emits_single_tool_call_at_end() {
    let mut state = StreamState::default();

    let start = r#"{"type":"tool-call-start","index":0,"delta":{"message":{"tool_calls":[{"id":"call_1","type":"function","function":{"name":"get_weather","arguments":""}}]}}}"#;
    assert!(state.collect(parse(start)).is_empty());

    let d1 = r#"{"type":"tool-call-delta","index":0,"delta":{"message":{"tool_calls":[{"function":{"arguments":"{\"city\":"}}]}}}"#;
    let d2 = r#"{"type":"tool-call-delta","index":0,"delta":{"message":{"tool_calls":[{"function":{"arguments":"\"Perth\"}"}}]}}}"#;
    assert!(state.collect(parse(d1)).is_empty());
    assert!(state.collect(parse(d2)).is_empty());

    let end = r#"{"type":"tool-call-end","index":0}"#;
    let events = state.collect(parse(end));
    assert_eq!(events.len(), 1);
    match &events[0] {
        Ok(ChatEvent::ToolCall {
            id,
            name,
            arguments,
        }) => {
            assert_eq!(id, "call_1");
            assert_eq!(name, "get_weather");
            assert_eq!(arguments, r#"{"city":"Perth"}"#);
        }
        other => panic!("unexpected: {other:?}"),
    }
    assert!(state.saw_tool_call);

    assert!(state.collect(parse(end)).is_empty());
}

#[test]
fn no_arg_tool_call_emits_empty_object_args() {
    let mut state = StreamState::default();
    let start = r#"{"type":"tool-call-start","index":0,"delta":{"message":{"tool_calls":[{"id":"call_x","type":"function","function":{"name":"ping","arguments":""}}]}}}"#;
    state.collect(parse(start));
    let end = r#"{"type":"tool-call-end","index":0}"#;
    let events = state.collect(parse(end));
    match &events[0] {
        Ok(ChatEvent::ToolCall { arguments, .. }) => assert_eq!(arguments, "{}"),
        other => panic!("unexpected: {other:?}"),
    }
}

#[test]
fn tool_call_finishes_as_tool_calls() {
    let mut state = StreamState::default();
    let start = r#"{"type":"tool-call-start","index":0,"delta":{"message":{"tool_calls":[{"id":"c","type":"function","function":{"name":"f","arguments":"{}"}}]}}}"#;
    state.collect(parse(start));
    let end = r#"{"type":"tool-call-end","index":0}"#;
    state.collect(parse(end));
    let me = r#"{"type":"message-end","delta":{"finish_reason":"tool_call"}}"#;
    let events = state.collect(parse(me));
    match events.last().unwrap() {
        Ok(ChatEvent::Done { finish_reason }) => assert_eq!(finish_reason, "tool_calls"),
        other => panic!("unexpected: {other:?}"),
    }
}

#[test]
fn saw_tool_call_overrides_complete_finish_reason() {
    let mut state = StreamState::default();
    let start = r#"{"type":"tool-call-start","index":0,"delta":{"message":{"tool_calls":[{"id":"c","type":"function","function":{"name":"f","arguments":"{}"}}]}}}"#;
    state.collect(parse(start));
    state.collect(parse(r#"{"type":"tool-call-end","index":0}"#));
    let me = r#"{"type":"message-end","delta":{"finish_reason":"complete"}}"#;
    let events = state.collect(parse(me));
    match events.last().unwrap() {
        Ok(ChatEvent::Done { finish_reason }) => assert_eq!(finish_reason, "tool_calls"),
        other => panic!("unexpected: {other:?}"),
    }
}

#[test]
fn maps_finish_reasons() {
    assert_eq!(map_finish_reason(Some("complete")), "stop");
    assert_eq!(map_finish_reason(Some("stop_sequence")), "stop");
    assert_eq!(map_finish_reason(Some("tool_call")), "tool_calls");
    assert_eq!(map_finish_reason(Some("max_tokens")), "length");
    assert_eq!(map_finish_reason(Some("error")), "stop");
    assert_eq!(map_finish_reason(None), "stop");
    assert_eq!(map_finish_reason(Some("something_new")), "stop");
}

fn req_with(messages: Vec<ChatMessage>, tools: Option<Vec<ToolDefinition>>) -> ChatRequest {
    ChatRequest {
        model: "command-r-plus".into(),
        messages,
        temperature: None,
        max_tokens: None,
        tools,
        ..Default::default()
    }
}

#[test]
fn build_body_passes_tools_through_in_function_shape() {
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
    let body = build_body(&req);
    let t = &body["tools"][0];
    assert_eq!(t["type"], "function");
    assert_eq!(t["function"]["name"], "get_weather");
    assert_eq!(t["function"]["description"], "Get the weather");
    assert_eq!(t["function"]["parameters"]["type"], "object");
    assert!(body.get("tool_choice").is_none());
}

#[test]
fn build_body_omits_tool_description_when_absent() {
    let tools = vec![ToolDefinition {
        r#type: "function".into(),
        function: ToolFunction {
            name: "ping".into(),
            description: None,
            parameters: json!({"type":"object"}),
        },
    }];
    let req = req_with(
        vec![ChatMessage::text(MessageRole::User, "Hi".into())],
        Some(tools),
    );
    let body = build_body(&req);
    let function = &body["tools"][0]["function"];
    assert_eq!(function["name"], "ping");
    assert!(function.get("description").is_none());
}

#[test]
fn build_body_omits_tools_when_absent() {
    let req = req_with(
        vec![ChatMessage::text(MessageRole::User, "Hi".into())],
        None,
    );
    let body = build_body(&req);
    assert!(body.get("tools").is_none());
    assert_eq!(body["messages"][0]["content"], "Hi");
}

#[test]
fn build_body_serializes_assistant_tool_calls() {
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
    let body = build_body(&req);
    let msg = &body["messages"][1];
    assert_eq!(msg["role"], "assistant");
    assert!(msg.get("content").is_none());
    let call = &msg["tool_calls"][0];
    assert_eq!(call["id"], "call_1");
    assert_eq!(call["type"], "function");
    assert_eq!(call["function"]["name"], "get_weather");
    assert_eq!(call["function"]["arguments"], r#"{"city":"Perth"}"#);
}

#[test]
fn build_body_keeps_assistant_text_alongside_tool_calls() {
    let assistant = ChatMessage {
        reasoning: None,
        role: MessageRole::Assistant,
        content: "Let me check.".into(),
        tool_calls: Some(vec![ToolCall {
            id: "call_2".into(),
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
    let body = build_body(&req);
    let msg = &body["messages"][0];
    assert_eq!(msg["content"], "Let me check.");
    assert_eq!(msg["tool_calls"][0]["id"], "call_2");
}

#[test]
fn build_body_translates_tool_result_turn() {
    let tool_result = ChatMessage {
        reasoning: None,
        role: MessageRole::Tool,
        content: "18C and sunny".into(),
        tool_calls: None,
        tool_call_id: Some("call_1".into()),
        attachments: Vec::new(),
    };
    let req = req_with(vec![tool_result], None);
    let body = build_body(&req);
    let msg = &body["messages"][0];
    assert_eq!(msg["role"], "tool");
    assert_eq!(msg["tool_call_id"], "call_1");
    assert_eq!(msg["content"], "18C and sunny");
    assert!(msg.get("tool_calls").is_none());
}

#[test]
fn build_body_plain_messages_stay_string_content() {
    let req = req_with(
        vec![
            ChatMessage::text(MessageRole::System, "Be brief".into()),
            ChatMessage::text(MessageRole::User, "Hi".into()),
        ],
        None,
    );
    let body = build_body(&req);
    assert_eq!(body["messages"][0]["role"], "system");
    assert_eq!(body["messages"][0]["content"], "Be brief");
    assert_eq!(body["messages"][1]["role"], "user");
    assert_eq!(body["messages"][1]["content"], "Hi");
}

fn embed_req(input: Vec<&str>) -> EmbeddingsRequest {
    EmbeddingsRequest {
        model: "embed-english-v3.0".into(),
        input: input.into_iter().map(|s| s.to_string()).collect(),
        dimensions: None,
    }
}

#[test]
fn build_embeddings_body_sets_required_cohere_fields() {
    let req = embed_req(vec!["a", "b"]);
    let body = build_embeddings_body(&req);
    assert_eq!(body["model"], "embed-english-v3.0");
    assert_eq!(body["texts"][0], "a");
    assert_eq!(body["texts"][1], "b");
    assert_eq!(body["input_type"], "search_document");
    assert_eq!(body["embedding_types"][0], "float");
}

#[test]
fn parse_embeddings_response_maps_float_rows_and_tokens() {
    let json = serde_json::json!({
        "id": "abc",
        "embeddings": { "float": [[0.1, 0.2], [0.3, 0.4]] },
        "meta": { "billed_units": { "input_tokens": 4 } }
    });
    let resp = parse_embeddings_response(serde_json::from_value(json).unwrap());
    assert_eq!(resp.embeddings.len(), 2);
    assert_eq!(resp.embeddings[0].index, 0);
    assert_eq!(resp.embeddings[0].vector, vec![0.1f32, 0.2]);
    assert_eq!(resp.embeddings[1].index, 1);
    assert_eq!(resp.embeddings[1].vector, vec![0.3f32, 0.4]);
    assert_eq!(resp.prompt_tokens, 4);
}

#[test]
fn parse_embeddings_response_defaults_tokens_when_absent() {
    let json = serde_json::json!({ "embeddings": { "float": [[1.0]] } });
    let resp = parse_embeddings_response(serde_json::from_value(json).unwrap());
    assert_eq!(resp.prompt_tokens, 0);
}

#[test]
fn parse_embeddings_response_rejects_missing_float() {
    let json = serde_json::json!({ "embeddings": { "int8": [[1]] } });
    assert!(serde_json::from_value::<CohereEmbeddingsReply>(json).is_err());
}

#[test]
fn a_missing_tool_end_refuses_even_a_complete_message() {
    let mut state = StreamState::default();
    state.collect(parse(r#"{"type":"tool-call-start","index":0,"delta":{"message":{"tool_calls":[{"id":"call","function":{"name":"read","arguments":"{}"}}]}}}"#));
    assert!(matches!(
        state
            .collect(parse(
                r#"{"type":"message-end","delta":{"finish_reason":"complete"}}"#
            ))
            .as_slice(),
        [Err(_)]
    ));
}
