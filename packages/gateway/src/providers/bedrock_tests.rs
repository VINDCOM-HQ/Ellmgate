use super::*;

use crate::providers::{
    ChatMessage, ChatRequest, MessageRole, ToolCall, ToolCallFunction, ToolDefinition, ToolFunction,
};
use aws_sdk_bedrockruntime::types::{
    ContentBlockDeltaEvent, ContentBlockStartEvent, ContentBlockStopEvent,
    ConverseStreamMetadataEvent, MessageStopEvent, TokenUsage, ToolUseBlockDelta,
    ToolUseBlockStart,
};

fn tool_use_start(index: i32, id: &str, name: &str) -> ConverseStreamOutput {
    ConverseStreamOutput::ContentBlockStart(
        ContentBlockStartEvent::builder()
            .content_block_index(index)
            .start(ContentBlockStart::ToolUse(
                ToolUseBlockStart::builder()
                    .tool_use_id(id)
                    .name(name)
                    .build()
                    .expect("tool use start"),
            ))
            .build()
            .expect("content block start"),
    )
}

fn tool_use_delta(index: i32, input: &str) -> ConverseStreamOutput {
    ConverseStreamOutput::ContentBlockDelta(
        ContentBlockDeltaEvent::builder()
            .content_block_index(index)
            .delta(ContentBlockDelta::ToolUse(
                ToolUseBlockDelta::builder()
                    .input(input)
                    .build()
                    .expect("tool use delta"),
            ))
            .build()
            .expect("content block delta"),
    )
}

fn block_stop(index: i32) -> ConverseStreamOutput {
    ConverseStreamOutput::ContentBlockStop(
        ContentBlockStopEvent::builder()
            .content_block_index(index)
            .build()
            .expect("content block stop"),
    )
}

fn text_delta(index: i32, text: &str) -> ConverseStreamOutput {
    ConverseStreamOutput::ContentBlockDelta(
        ContentBlockDeltaEvent::builder()
            .content_block_index(index)
            .delta(ContentBlockDelta::Text(text.into()))
            .build()
            .expect("content block delta"),
    )
}

fn reasoning_delta(index: i32, thinking: &str) -> ConverseStreamOutput {
    ConverseStreamOutput::ContentBlockDelta(
        ContentBlockDeltaEvent::builder()
            .content_block_index(index)
            .delta(ContentBlockDelta::ReasoningContent(
                ReasoningContentBlockDelta::Text(thinking.into()),
            ))
            .build()
            .expect("content block delta"),
    )
}

fn metadata_usage(input: i32, output: i32) -> ConverseStreamOutput {
    ConverseStreamOutput::Metadata(
        ConverseStreamMetadataEvent::builder()
            .usage(
                TokenUsage::builder()
                    .input_tokens(input)
                    .output_tokens(output)
                    .total_tokens(input + output)
                    .build()
                    .expect("token usage"),
            )
            .build(),
    )
}

fn message_stop(reason: StopReason) -> ConverseStreamOutput {
    ConverseStreamOutput::MessageStop(
        MessageStopEvent::builder()
            .stop_reason(reason)
            .build()
            .expect("message stop"),
    )
}

#[test]
fn text_delta_emits_delta() {
    let mut state = StreamState::default();
    let out = state.handle(text_delta(0, "Hel"));
    assert_eq!(out.len(), 1);
    match &out[0] {
        Ok(ChatEvent::Delta(s)) => assert_eq!(s, "Hel"),
        other => panic!("wrong variant: {other:?}"),
    }
}

#[test]
fn reasoning_delta_emits_reasoning() {
    let mut state = StreamState::default();
    let out = state.handle(reasoning_delta(0, "Let me think"));
    assert_eq!(out.len(), 1);
    match &out[0] {
        Ok(ChatEvent::Reasoning { thinking }) => assert_eq!(thinking, "Let me think"),
        other => panic!("wrong variant: {other:?}"),
    }
}

#[test]
fn streamed_tool_use_emits_single_tool_call() {
    let mut state = StreamState::default();

    assert!(
        state
            .handle(tool_use_start(1, "toolu_abc", "get_weather"))
            .is_empty()
    );

    assert!(state.handle(tool_use_delta(1, r#"{"city":"#)).is_empty());
    assert!(state.handle(tool_use_delta(1, r#""Perth"}"#)).is_empty());

    let out = state.handle(block_stop(1));
    assert_eq!(out.len(), 1);
    match &out[0] {
        Ok(ChatEvent::ToolCall {
            id,
            name,
            arguments,
        }) => {
            assert_eq!(id, "toolu_abc");
            assert_eq!(name, "get_weather");
            assert_eq!(arguments, r#"{"city":"Perth"}"#);
        }
        other => panic!("wrong variant: {other:?}"),
    }

    assert!(state.handle(block_stop(1)).is_empty());
}

#[test]
fn no_arg_tool_use_emits_empty_object_args() {
    let mut state = StreamState::default();
    state.handle(tool_use_start(0, "toolu_x", "ping"));
    let out = state.handle(block_stop(0));
    assert_eq!(out.len(), 1);
    match &out[0] {
        Ok(ChatEvent::ToolCall { arguments, .. }) => assert_eq!(arguments, "{}"),
        other => panic!("wrong variant: {other:?}"),
    }
}

#[test]
fn text_block_stop_emits_nothing() {
    let mut state = StreamState::default();
    state.handle(text_delta(0, "hi"));
    assert!(state.handle(block_stop(0)).is_empty());
}

#[test]
fn message_stop_emits_nothing_and_captures_reason() {
    let mut state = StreamState::default();
    assert!(state.handle(message_stop(StopReason::ToolUse)).is_empty());
    let out = state.finish_on_stream_end();
    assert_eq!(out.len(), 2);
    assert!(matches!(out[0], Ok(ChatEvent::Usage { .. })));
    match &out[1] {
        Ok(ChatEvent::Done { finish_reason }) => assert_eq!(finish_reason, "tool_calls"),
        other => panic!("wrong variant: {other:?}"),
    }
}

#[test]
fn full_sequence_emits_single_done_last_with_usage_before() {
    let mut state = StreamState::default();
    let mut events: Vec<ChatEvent> = Vec::new();

    let drive = |state: &mut StreamState, ev: ConverseStreamOutput, out: &mut Vec<ChatEvent>| {
        for r in state.handle(ev) {
            out.push(r.expect("event"));
        }
    };

    drive(
        &mut state,
        tool_use_start(0, "toolu_1", "get_weather"),
        &mut events,
    );
    drive(
        &mut state,
        tool_use_delta(0, r#"{"city":"Perth"}"#),
        &mut events,
    );
    drive(&mut state, block_stop(0), &mut events);
    drive(&mut state, message_stop(StopReason::ToolUse), &mut events);
    drive(&mut state, metadata_usage(11, 22), &mut events);
    for r in state.finish_on_stream_end() {
        events.push(r.expect("event"));
    }

    let done_count = events
        .iter()
        .filter(|e| matches!(e, ChatEvent::Done { .. }))
        .count();
    assert_eq!(done_count, 1, "exactly one Done");

    match events.last() {
        Some(ChatEvent::Done { finish_reason }) => assert_eq!(finish_reason, "tool_calls"),
        other => panic!("last event not Done: {other:?}"),
    }

    let usage_count = events
        .iter()
        .filter(|e| matches!(e, ChatEvent::Usage { .. }))
        .count();
    assert_eq!(usage_count, 1, "single Usage from metadata");
    match &events[events.len() - 2] {
        ChatEvent::Usage {
            prompt_tokens,
            completion_tokens,
            ..
        } => {
            assert_eq!(*prompt_tokens, 11);
            assert_eq!(*completion_tokens, 22);
        }
        other => panic!("expected Usage before Done: {other:?}"),
    }

    assert!(matches!(events[0], ChatEvent::ToolCall { .. }));
}

#[test]
fn maps_stop_reasons() {
    assert_eq!(map_stop_reason(&StopReason::EndTurn), "stop");
    assert_eq!(map_stop_reason(&StopReason::StopSequence), "stop");
    assert_eq!(map_stop_reason(&StopReason::ToolUse), "tool_calls");
    assert_eq!(map_stop_reason(&StopReason::MaxTokens), "length");
    assert_eq!(
        map_stop_reason(&StopReason::GuardrailIntervened),
        "content_filter"
    );
    assert_eq!(
        map_stop_reason(&StopReason::ContentFiltered),
        "content_filter"
    );
}

#[test]
fn json_to_document_round_trips_object() {
    let v = serde_json::json!({
        "city": "Perth",
        "count": 3,
        "neg": -2,
        "ratio": 1.5,
        "on": true,
        "missing": null,
        "tags": ["a", "b"],
    });
    let doc = json_to_document(&v);
    match doc {
        Document::Object(map) => {
            assert_eq!(map.get("city"), Some(&Document::String("Perth".into())));
            assert_eq!(
                map.get("count"),
                Some(&Document::Number(SmithyNumber::PosInt(3)))
            );
            assert_eq!(
                map.get("neg"),
                Some(&Document::Number(SmithyNumber::NegInt(-2)))
            );
            assert_eq!(
                map.get("ratio"),
                Some(&Document::Number(SmithyNumber::Float(1.5)))
            );
            assert_eq!(map.get("on"), Some(&Document::Bool(true)));
            assert_eq!(map.get("missing"), Some(&Document::Null));
            match map.get("tags") {
                Some(Document::Array(a)) => assert_eq!(a.len(), 2),
                other => panic!("wrong tags: {other:?}"),
            }
        }
        other => panic!("expected object: {other:?}"),
    }
}

fn req_with(messages: Vec<ChatMessage>, tools: Option<Vec<ToolDefinition>>) -> ChatRequest {
    ChatRequest {
        model: "anthropic.claude-3-5-sonnet-20241022-v2:0".into(),
        messages,
        temperature: None,
        max_tokens: None,
        tools,
        ..Default::default()
    }
}

#[test]
fn build_tool_config_maps_tools() {
    let tools = vec![ToolDefinition {
        r#type: "function".into(),
        function: ToolFunction {
            name: "get_weather".into(),
            description: Some("Get the weather".into()),
            parameters: serde_json::json!({"type":"object","properties":{}}),
        },
    }];
    let cfg = build_tool_config(Some(&tools)).expect("tool config");
    assert_eq!(cfg.tools().len(), 1);
    match &cfg.tools()[0] {
        Tool::ToolSpec(spec) => {
            assert_eq!(spec.name(), "get_weather");
            assert_eq!(spec.description(), Some("Get the weather"));
            assert!(matches!(
                spec.input_schema(),
                Some(ToolInputSchema::Json(_))
            ));
        }
        other => panic!("wrong tool variant: {other:?}"),
    }
}

#[test]
fn build_tool_config_none_when_absent_or_empty() {
    assert!(build_tool_config(None).is_none());
    assert!(build_tool_config(Some(&[])).is_none());
}

#[test]
fn build_inference_config_sets_temperature_and_max_tokens() {
    let mut req = req_with(
        vec![ChatMessage::text(MessageRole::User, "hi".into())],
        None,
    );
    req.temperature = Some(0.7);
    req.max_tokens = Some(2048);
    let cfg = build_inference_config(&req).expect("inference config");
    assert_eq!(cfg.temperature(), Some(0.7));
    assert_eq!(cfg.max_tokens(), Some(2048));
}

#[test]
fn build_inference_config_sets_only_present_field() {
    let mut req = req_with(
        vec![ChatMessage::text(MessageRole::User, "hi".into())],
        None,
    );
    req.max_tokens = Some(512);
    let cfg = build_inference_config(&req).expect("inference config");
    assert_eq!(cfg.max_tokens(), Some(512));
    assert_eq!(cfg.temperature(), None);
}

#[test]
fn build_inference_config_none_when_both_absent() {
    let req = req_with(
        vec![ChatMessage::text(MessageRole::User, "hi".into())],
        None,
    );
    assert!(build_inference_config(&req).is_none());
}

#[test]
fn build_inference_config_clamps_out_of_range_max_tokens() {
    let mut req = req_with(
        vec![ChatMessage::text(MessageRole::User, "hi".into())],
        None,
    );
    req.max_tokens = Some(u32::MAX);
    let cfg = build_inference_config(&req).expect("inference config");
    assert_eq!(cfg.max_tokens(), Some(i32::MAX));
}

#[test]
fn bedrock_supports_prompt_cache_only_for_anthropic() {
    assert!(bedrock_supports_prompt_cache("anthropic.claude-sonnet-4-6"));
    assert!(bedrock_supports_prompt_cache(
        "us.anthropic.claude-opus-4-5-20251101-v1:0"
    ));
    assert!(!bedrock_supports_prompt_cache(
        "amazon.titan-text-express-v1"
    ));
    assert!(!bedrock_supports_prompt_cache(
        "meta.llama3-70b-instruct-v1:0"
    ));
    assert!(!bedrock_supports_prompt_cache(
        "mistral.mistral-large-2402-v1:0"
    ));
}

#[test]
fn with_message_cache_points_appends_to_last_two() {
    let req = req_with(
        vec![
            ChatMessage::text(MessageRole::User, "first".into()),
            ChatMessage::text(MessageRole::Assistant, "reply".into()),
            ChatMessage::text(MessageRole::User, "second".into()),
        ],
        None,
    );
    let (_system, messages) = split_messages(&req).expect("messages");
    let pre: Vec<usize> = messages.iter().map(|m| m.content().len()).collect();
    let cached = with_message_cache_points(messages, true);
    assert_eq!(cached.len(), 3);
    assert_eq!(cached[0].content().len(), pre[0]);
    assert!(
        !cached[0]
            .content()
            .iter()
            .any(|b| matches!(b, ContentBlock::CachePoint(_)))
    );
    for idx in [1usize, 2] {
        assert_eq!(cached[idx].content().len(), pre[idx] + 1);
        assert!(matches!(
            cached[idx].content().last(),
            Some(ContentBlock::CachePoint(_))
        ));
    }
}

#[test]
fn with_message_cache_points_noop_when_unsupported() {
    let req = req_with(
        vec![ChatMessage::text(MessageRole::User, "hi".into())],
        None,
    );
    let (_system, messages) = split_messages(&req).expect("messages");
    let pre_len = messages[0].content().len();
    let cached = with_message_cache_points(messages, false);
    assert_eq!(cached[0].content().len(), pre_len);
    assert!(
        !cached[0]
            .content()
            .iter()
            .any(|b| matches!(b, ContentBlock::CachePoint(_)))
    );
}

#[test]
fn cache_point_block_is_default_type() {
    let cp = cache_point_block().expect("cache point");
    assert_eq!(cp.r#type(), &CachePointType::Default);
}

fn metadata_usage_with_cache(
    input: i32,
    output: i32,
    cache_read: i32,
    cache_write: i32,
) -> ConverseStreamOutput {
    ConverseStreamOutput::Metadata(
        ConverseStreamMetadataEvent::builder()
            .usage(
                TokenUsage::builder()
                    .input_tokens(input)
                    .output_tokens(output)
                    .total_tokens(input + output)
                    .cache_read_input_tokens(cache_read)
                    .cache_write_input_tokens(cache_write)
                    .build()
                    .expect("token usage"),
            )
            .build(),
    )
}

#[test]
fn metadata_folds_cache_read_into_prompt_tokens() {
    let mut state = StreamState::default();
    let events = state.handle(metadata_usage_with_cache(100, 22, 900, 50));
    match &events[0] {
        Ok(ChatEvent::Usage {
            prompt_tokens,
            completion_tokens,
            reasoning_tokens,
            cache_read_tokens,
            cache_write_tokens,
        }) => {
            assert_eq!(*prompt_tokens, 1000);
            assert_eq!(*completion_tokens, 22);
            assert_eq!(*reasoning_tokens, None);
            assert_eq!(*cache_read_tokens, Some(900));
            assert_eq!(*cache_write_tokens, Some(50));
        }
        other => panic!("wrong variant: {other:?}"),
    }
}

#[test]
fn metadata_omits_cache_fields_when_absent() {
    let mut state = StreamState::default();
    let events = state.handle(metadata_usage(11, 22));
    match &events[0] {
        Ok(ChatEvent::Usage {
            prompt_tokens,
            cache_read_tokens,
            cache_write_tokens,
            ..
        }) => {
            assert_eq!(*prompt_tokens, 11);
            assert_eq!(*cache_read_tokens, None);
            assert_eq!(*cache_write_tokens, None);
        }
        other => panic!("wrong variant: {other:?}"),
    }
}

#[test]
fn split_messages_assistant_tool_call_to_tool_use_block() {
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
    let (_system, messages) = split_messages(&req).expect("messages");
    assert_eq!(messages.len(), 2);
    let asst = &messages[1];
    assert_eq!(*asst.role(), ConversationRole::Assistant);
    assert_eq!(asst.content().len(), 1);
    match &asst.content()[0] {
        ContentBlock::ToolUse(tu) => {
            assert_eq!(tu.tool_use_id(), "toolu_1");
            assert_eq!(tu.name(), "get_weather");
            match tu.input() {
                Document::Object(map) => {
                    assert_eq!(map.get("city"), Some(&Document::String("Perth".into())));
                }
                other => panic!("wrong input: {other:?}"),
            }
        }
        other => panic!("wrong block: {other:?}"),
    }
}

#[test]
fn split_messages_tool_result_to_user_tool_result_block() {
    let tool_result = ChatMessage {
        reasoning: None,
        role: MessageRole::Tool,
        content: "18C and sunny".into(),
        tool_calls: None,
        tool_call_id: Some("toolu_1".into()),
        attachments: Vec::new(),
    };
    let req = req_with(vec![tool_result], None);
    let (_system, messages) = split_messages(&req).expect("messages");
    assert_eq!(messages.len(), 1);
    let msg = &messages[0];
    assert_eq!(*msg.role(), ConversationRole::User);
    match &msg.content()[0] {
        ContentBlock::ToolResult(tr) => {
            assert_eq!(tr.tool_use_id(), "toolu_1");
            match &tr.content()[0] {
                ToolResultContentBlock::Text(t) => assert_eq!(t, "18C and sunny"),
                other => panic!("wrong tool result content: {other:?}"),
            }
        }
        other => panic!("wrong block: {other:?}"),
    }
}

#[test]
fn split_messages_assistant_tool_call_with_text_keeps_text_block() {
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
    let (_system, messages) = split_messages(&req).expect("messages");
    let content = messages[0].content();
    assert_eq!(content.len(), 2);
    assert!(matches!(content[0], ContentBlock::Text(_)));
    assert!(matches!(content[1], ContentBlock::ToolUse(_)));
}

#[test]
fn split_messages_extracts_system() {
    let req = req_with(
        vec![
            ChatMessage::text(MessageRole::System, "be terse".into()),
            ChatMessage::text(MessageRole::User, "hi".into()),
        ],
        None,
    );
    let (system, messages) = split_messages(&req).expect("messages");
    assert_eq!(system, vec!["be terse".to_string()]);
    assert_eq!(messages.len(), 1);
    assert_eq!(*messages[0].role(), ConversationRole::User);
}

#[test]
fn parse_bedrock_auth_accepts_access_key_json() {
    let auth = parse_bedrock_auth(
        r#"{"access_key_id":"test-access-key-id","secret_access_key":"test-secret","session_token":null}"#,
    )
    .unwrap();
    match auth {
        BedrockAuth::SigV4(parsed) => {
            assert_eq!(parsed.access_key_id, "test-access-key-id");
            assert_eq!(parsed.secret_access_key, "test-secret");
            assert!(parsed.session_token.is_none());
        }
        BedrockAuth::ApiKey(_) => panic!("expected SigV4"),
    }
}

#[test]
fn parse_bedrock_auth_treats_plain_string_as_api_key() {
    let auth = parse_bedrock_auth("  bedrock-api-key-ABC123  ").unwrap();
    match auth {
        BedrockAuth::ApiKey(token) => assert_eq!(token, "bedrock-api-key-ABC123"),
        BedrockAuth::SigV4(_) => panic!("expected ApiKey"),
    }
}

#[test]
fn parse_bedrock_auth_rejects_malformed_json() {
    assert!(parse_bedrock_auth(r#"{"access_key_id":"only-half"#).is_err());
    assert!(parse_bedrock_auth(r#"{"wrong_field":"x"}"#).is_err());
}

#[test]
fn parse_bedrock_auth_rejects_empty() {
    assert!(parse_bedrock_auth("").is_err());
    assert!(parse_bedrock_auth("   ").is_err());
}

#[test]
fn an_open_tool_block_rejects_message_stop() {
    let mut state = StreamState::default();
    state.handle(tool_use_start(0, "call", "read"));
    assert!(matches!(
        state.handle(message_stop(StopReason::ToolUse)).as_slice(),
        [Err(_)]
    ));
    assert!(matches!(state.finish_on_stream_end().as_slice(), [Err(_)]));
}
