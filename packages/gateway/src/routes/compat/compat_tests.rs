use super::*;
use base64::Engine;
use serde_json::json;
use uuid::Uuid;

use crate::providers::{ReasoningEffort, ToolCall};

fn json_of(value: impl serde::Serialize) -> Value {
    serde_json::to_value(value).expect("encode")
}

#[test]
fn split_provider_model_parses_slash_form() {
    let (provider, model) = split_provider_model("azure/my-deploy");
    assert_eq!(provider.as_deref(), Some("azure"));
    assert_eq!(model, "my-deploy");
}

#[test]
fn openai_sse_delta_includes_created_and_model() {
    let meta = OpenAiChunkMeta::new(Uuid::now_v7(), "openai/gpt-4o".into());
    let data = json_of(openai_content_chunk(&meta, "hi"));
    assert_eq!(data["object"], "chat.completion.chunk");
    assert_eq!(data["created"], meta.created);
    assert_eq!(data["model"], "openai/gpt-4o");
    assert_eq!(data["choices"][0]["index"], 0);
    assert_eq!(data["choices"][0]["delta"]["content"], "hi");
}

#[test]
fn openai_sse_finish_includes_finish_reason() {
    let meta = OpenAiChunkMeta::new(Uuid::now_v7(), "m".into());
    let data = json_of(openai_finish_chunk(&meta, "stop"));
    assert_eq!(data["choices"][0]["finish_reason"], "stop");
}

fn usage(prompt_tokens: u32, completion_tokens: u32) -> WireUsage {
    WireUsage {
        prompt_tokens,
        completion_tokens,
        ..WireUsage::default()
    }
}

#[test]
fn openai_chat_completion_json_matches_spec_shape() {
    let request_id = Uuid::parse_str("a1b2c3d4-e5f6-7890-abcd-ef1234567890").unwrap();
    let meta = OpenAiChunkMeta::new(request_id, "openai/gpt-4o".into());
    let json = json_of(openai_chat_completion(
        &meta,
        "hello",
        None,
        &[],
        &usage(3, 2),
        "stop",
    ));
    assert_eq!(json["object"], "chat.completion");
    assert_eq!(json["choices"][0]["message"]["content"], "hello");
    assert_eq!(json["choices"][0]["finish_reason"], "stop");
    assert_eq!(json["usage"]["total_tokens"], 5);
}

#[test]
fn parse_openai_body_stream_false_by_default() {
    let headers = HeaderMap::new();
    let raw = json!({
        "model": "openai/gpt-4o",
        "messages": [{ "role": "user", "content": "hey" }],
    });
    let (_, mode, opts) = parse_chat_body(WireMode::OpenAi, &headers, raw).expect("parse");
    assert_eq!(mode, WireMode::OpenAi);
    assert!(!opts.stream);
}

#[test]
fn parse_openai_body_stream_include_usage() {
    let headers = HeaderMap::new();
    let raw = json!({
        "model": "openai/gpt-4o",
        "messages": [{ "role": "user", "content": "hey" }],
        "stream": true,
        "stream_options": { "include_usage": true },
    });
    let (_, _, opts) = parse_chat_body(WireMode::OpenAi, &headers, raw).expect("parse");
    assert!(opts.stream);
    assert!(opts.stream_include_usage);
}

#[test]
fn parse_openai_body_max_completion_tokens() {
    let headers = HeaderMap::new();
    let raw = json!({
        "model": "openai/gpt-4o",
        "messages": [{ "role": "user", "content": "hey" }],
        "max_completion_tokens": 512,
    });
    let (body, _, _) = parse_chat_body(WireMode::OpenAi, &headers, raw).expect("parse");
    assert_eq!(body.max_tokens, Some(512));
}

#[test]
fn parse_openai_body_multimodal_text_parts() {
    let headers = HeaderMap::new();
    let raw = json!({
        "model": "openai/gpt-4o",
        "messages": [{
            "role": "user",
            "content": [
                { "type": "text", "text": "line1" },
                { "type": "text", "text": "line2" },
            ],
        }],
    });
    let (body, _, _) = parse_chat_body(WireMode::OpenAi, &headers, raw).expect("parse");
    assert_eq!(body.messages[0].content.as_deref(), Some("line1\nline2"));
}

#[test]
fn parse_openai_body_tools() {
    let headers = HeaderMap::new();
    let raw = json!({
        "model": "openai/gpt-4o",
        "messages": [{ "role": "user", "content": "hey" }],
        "tools": [{
            "type": "function",
            "function": {
                "name": "get_weather",
                "parameters": { "type": "object", "properties": {} },
            },
        }],
        "tool_choice": "auto",
    });
    let (body, _, _) = parse_chat_body(WireMode::OpenAi, &headers, raw).expect("parse");
    assert_eq!(body.tools.as_ref().map(|t| t.len()), Some(1));
    assert_eq!(
        body.tool_choice,
        Some(gateway_core::request_options::ToolChoice::Mode(
            gateway_core::request_options::ToolChoiceMode::Auto
        ))
    );
}

#[test]
fn parse_openai_body_accepts_full_reasoning_effort_allowlist() {
    let headers = HeaderMap::new();
    for (wire, expected) in [
        ("none", ReasoningEffort::None),
        ("minimal", ReasoningEffort::Minimal),
        ("low", ReasoningEffort::Low),
        ("medium", ReasoningEffort::Medium),
        ("high", ReasoningEffort::High),
        ("xhigh", ReasoningEffort::XHigh),
    ] {
        let raw = json!({
            "model": "openai/gpt-5",
            "messages": [{ "role": "user", "content": "hey" }],
            "reasoning_effort": wire,
        });
        let (body, _, _) = parse_chat_body(WireMode::OpenAi, &headers, raw).expect(wire);
        assert_eq!(body.reasoning_effort, Some(expected), "{wire}");
    }
}

#[test]
fn parse_openai_body_rejects_reasoning_effort_outside_allowlist() {
    let headers = HeaderMap::new();
    for wire in ["extreme", "x-high", "High", ""] {
        let raw = json!({
            "model": "openai/gpt-5",
            "messages": [{ "role": "user", "content": "hey" }],
            "reasoning_effort": wire,
        });
        assert!(
            parse_chat_body(WireMode::OpenAi, &headers, raw).is_err(),
            "{wire} must be rejected"
        );
    }
}

#[test]
fn parse_openai_body_developer_role_maps_to_system() {
    let headers = HeaderMap::new();
    let raw = json!({
        "model": "openai/gpt-4o",
        "messages": [
            { "role": "developer", "content": "be helpful" },
            { "role": "user", "content": "hey" },
        ],
    });
    let (body, _, _) = parse_chat_body(WireMode::OpenAi, &headers, raw).expect("parse");
    assert_eq!(body.messages[0].role, "system");
}

#[test]
fn parse_openai_body_top_p() {
    let headers = HeaderMap::new();
    let raw = json!({
        "model": "openai/gpt-4o",
        "messages": [{ "role": "user", "content": "hey" }],
        "top_p": 0.9,
    });
    let (body, _, _) = parse_chat_body(WireMode::OpenAi, &headers, raw).expect("parse");
    assert_eq!(body.top_p, Some(0.9));
}

#[test]
fn responses_accepts_tools() {
    let headers = HeaderMap::new();
    let raw = json!({
        "model": "openai/gpt-4o",
        "input": "weather?",
        "tools": [{
            "type": "function",
            "name": "get_weather",
            "parameters": { "type": "object", "properties": {} },
        }],
        "tool_choice": "auto",
    });
    let (body, _) = parse_responses_body(&headers, raw).expect("parse");
    assert_eq!(body.tools.as_ref().map(|t| t.len()), Some(1));
    assert_eq!(
        body.tool_choice,
        Some(gateway_core::request_options::ToolChoice::Mode(
            gateway_core::request_options::ToolChoiceMode::Auto
        ))
    );
}

#[test]
fn responses_input_string_to_messages() {
    let headers = HeaderMap::new();
    let raw = json!({
        "model": "openai/gpt-4o",
        "input": "hey",
    });
    let (body, _) = parse_responses_body(&headers, raw).expect("parse");
    assert_eq!(body.messages.len(), 1);
    assert_eq!(body.messages[0].role, "user");
    assert_eq!(body.messages[0].content.as_deref(), Some("hey"));
}

#[test]
fn responses_input_array_with_input_text() {
    let headers = HeaderMap::new();
    let raw = json!({
        "model": "openai/gpt-4o",
        "input": [{
            "role": "user",
            "content": [{ "type": "input_text", "text": "hello" }],
        }],
    });
    let (body, _) = parse_responses_body(&headers, raw).expect("parse");
    assert_eq!(body.messages[0].content.as_deref(), Some("hello"));
}

#[test]
fn responses_accepts_stream_true() {
    let headers = HeaderMap::new();
    let raw = json!({
        "model": "openai/gpt-4o",
        "input": "hey",
        "stream": true,
    });
    let (_, opts) = parse_responses_body(&headers, raw).expect("parse");
    assert!(opts.stream);
}

#[test]
fn responses_rejects_unsupported_continuation_fields() {
    let headers = HeaderMap::new();
    for field in ["previous_response_id", "conversation"] {
        let raw = json!({
            "model": "openai/gpt-4o",
            "input": "hey",
            field: "unsupported",
        });
        assert!(parse_responses_body(&headers, raw).is_err(), "{field}");
    }
}

#[test]
fn responses_rejects_missing_or_invalid_input() {
    let headers = HeaderMap::new();
    for input in [json!(null), json!({}), json!(42)] {
        let raw = if input.is_null() {
            json!({ "model": "openai/gpt-4o" })
        } else {
            json!({ "model": "openai/gpt-4o", "input": input })
        };
        assert!(parse_responses_body(&headers, raw).is_err());
    }
}

#[test]
fn responses_normalizes_developer_role_to_system() {
    let headers = HeaderMap::new();
    let raw = json!({
        "model": "openai/gpt-4o",
        "input": [{ "role": "developer", "content": "be concise" }],
    });
    let (body, _) = parse_responses_body(&headers, raw).expect("parse");
    assert_eq!(body.messages[0].role, "system");
}

#[test]
fn responses_rejects_invalid_roles_and_content_parts() {
    let headers = HeaderMap::new();
    let invalid_role = json!({
        "model": "openai/gpt-4o",
        "input": [{ "role": "tool", "content": "x" }],
    });
    assert!(parse_responses_body(&headers, invalid_role).is_err());

    let invalid_content = json!({
        "model": "openai/gpt-4o",
        "input": [{ "role": "user", "content": [{ "type": "image" }] }],
    });
    assert!(parse_responses_body(&headers, invalid_content).is_err());
}

#[test]
fn openai_responses_json_shape() {
    let meta = ResponsesSseMeta::new(
        Uuid::parse_str("a1b2c3d4-e5f6-7890-abcd-ef1234567890").unwrap(),
        Uuid::parse_str("b2c3d4e5-f6a7-8901-bcde-f12345678901").unwrap(),
        "openai/gpt-4o".into(),
        std::sync::Arc::new(ResponsesEcho::default()),
    );
    let json = serde_json::to_value(openai_responses_json(
        &meta,
        "hi",
        &[],
        "stop",
        &usage(3, 2),
    ))
    .expect("response object");
    assert_eq!(json["object"], "response");
    assert_eq!(json["status"], "completed");
    assert_eq!(json["usage"]["total_tokens"], 5);
    assert_eq!(json["output"][0]["type"], "message");
    assert_eq!(json["output"][0]["content"][0]["type"], "output_text");
    assert_eq!(json["output"][0]["content"][0]["annotations"], json!([]));
}

#[test]
fn openai_chat_completion_json_tool_calls_finish_reason() {
    let meta = OpenAiChunkMeta::new(Uuid::now_v7(), "openai/gpt-4o".into());
    let tools = vec![ToolCall {
        id: "call_1".into(),
        r#type: "function".into(),
        function: crate::providers::ToolCallFunction {
            name: "get_weather".into(),
            arguments: r#"{"city":"Paris"}"#.into(),
        },
    }];
    let json = json_of(openai_chat_completion(
        &meta,
        "",
        None,
        &tools,
        &usage(5, 0),
        "tool_calls",
    ));
    assert_eq!(json["choices"][0]["finish_reason"], "tool_calls");
    assert!(json["choices"][0]["message"]["content"].is_null());
    assert_eq!(
        json["choices"][0]["message"]["tool_calls"][0]["id"],
        "call_1"
    );
}

#[test]
fn parse_openai_body_assistant_tool_calls_roundtrip() {
    let headers = HeaderMap::new();
    let raw = json!({
        "model": "openai/gpt-4o",
        "messages": [
            { "role": "user", "content": "weather?" },
            {
                "role": "assistant",
                "content": null,
                "tool_calls": [{
                    "id": "call_abc",
                    "type": "function",
                    "function": {
                        "name": "get_weather",
                        "arguments": "{\"city\":\"Paris\"}"
                    }
                }]
            },
            {
                "role": "tool",
                "tool_call_id": "call_abc",
                "content": "{\"temp\":20}"
            }
        ],
    });
    let (body, _, _) = parse_chat_body(WireMode::OpenAi, &headers, raw).expect("parse");
    assert_eq!(body.messages.len(), 3);
    assert_eq!(
        body.messages[1].tool_calls.as_ref().map(|t| t.len()),
        Some(1)
    );
    assert_eq!(body.messages[2].tool_call_id.as_deref(), Some("call_abc"));
    assert_eq!(body.messages[2].role, "tool");
}

#[test]
fn parse_openai_body_rejects_input_audio() {
    let headers = HeaderMap::new();
    let raw = json!({
        "model": "openai/gpt-4o",
        "messages": [{
            "role": "user",
            "content": [{ "type": "input_audio", "input_audio": { "data": "abc", "format": "wav" } }],
        }],
    });
    assert!(parse_chat_body(WireMode::OpenAi, &headers, raw).is_err());
}

#[test]
fn openai_sse_role_assistant_chunk_shape() {
    let meta = OpenAiChunkMeta::new(Uuid::now_v7(), "openai/gpt-4o".into());
    let chunk = json_of(openai_role_chunk(&meta));
    assert_eq!(chunk["choices"][0]["delta"]["role"], "assistant");
    assert!(chunk["choices"][0]["delta"].get("content").is_none());
}

#[test]
fn parse_openai_body_data_url_image() {
    let headers = HeaderMap::new();
    let png_b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    let raw = json!({
        "model": "openai/gpt-4o",
        "messages": [{
            "role": "user",
            "content": [{
                "type": "image_url",
                "image_url": { "url": format!("data:image/png;base64,{png_b64}") }
            }],
        }],
    });
    let (body, _, _) = parse_chat_body(WireMode::OpenAi, &headers, raw).expect("parse");
    assert!(body.attachments.is_empty());
    assert_eq!(body.messages[0].attachments.len(), 1);
    assert_eq!(body.messages[0].attachments[0].mime_type, "image/png");
    assert_eq!(body.messages[0].attachments[0].data_base64, png_b64);
}

#[test]
fn an_image_in_an_earlier_message_stays_on_that_message() {
    let headers = HeaderMap::new();
    let png_b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    let raw = json!({
        "model": "openai/gpt-4o",
        "messages": [
            { "role": "user", "content": [
                { "type": "text", "text": "what is this?" },
                { "type": "image_url", "image_url": { "url": format!("data:image/png;base64,{png_b64}") } },
                { "type": "image_url", "image_url": { "url": "https://images.example.com/a.png" } }
            ] },
            { "role": "assistant", "content": "a dot" },
            { "role": "user", "content": "what colour?" }
        ],
    });
    let (body, _, _) = parse_chat_body(WireMode::OpenAi, &headers, raw).expect("parse");
    assert!(body.attachments.is_empty());
    assert!(body.pending_remote_image_urls.is_empty());
    assert_eq!(body.messages[0].attachments.len(), 1);
    assert_eq!(
        body.messages[0].remote_image_urls,
        vec!["https://images.example.com/a.png".to_string()]
    );
    assert!(body.messages[2].attachments.is_empty());
}

#[test]
fn openai_json_omits_system_fingerprint() {
    let meta = OpenAiChunkMeta::new(Uuid::now_v7(), "openai/gpt-4o".into());
    let chunk = json_of(openai_content_chunk(&meta, "hi"));
    assert!(chunk.get("system_fingerprint").is_none());
    let completion = json_of(openai_chat_completion(
        &meta,
        "hi",
        None,
        &[],
        &usage(1, 1),
        "stop",
    ));
    assert!(completion.get("system_fingerprint").is_none());
}

#[test]
fn openai_contract_list_models_response_shape() {
    let models = vec![crate::admin::ModelInfo {
        provider_id: "openai".into(),
        model_id: "gpt-4o".into(),
    }];
    let json = json_of(openai_models_list(&models));
    assert_eq!(json["object"], "list");
    assert_eq!(json["data"][0]["object"], "model");
    assert_eq!(json["data"][0]["id"], "openai/gpt-4o");
    assert_eq!(json["data"][0]["owned_by"], "openai");
    assert_eq!(json["data"][0]["created"], 0);
    assert!(json["data"][0].get("permission").is_none());
}

#[test]
fn openai_model_object_shape() {
    let json = json_of(openai_model_object("azure", "my-deploy"));
    assert_eq!(json["id"], "azure/my-deploy");
    assert_eq!(json["object"], "model");
    assert!(json.get("permission").is_none());
}

#[test]
fn openai_contract_stream_chunk_required_fields() {
    let meta = OpenAiChunkMeta::new(Uuid::now_v7(), "openai/gpt-4o".into());
    let chunk = json_of(openai_content_chunk(&meta, "x"));
    assert!(chunk.get("id").is_some());
    assert_eq!(chunk["object"], "chat.completion.chunk");
    assert!(chunk.get("created").is_some());
    assert_eq!(chunk["model"], "openai/gpt-4o");
    assert_eq!(chunk["choices"][0]["index"], 0);
}

#[test]
fn openai_contract_tool_call_chunk_shape() {
    let meta = OpenAiChunkMeta::new(Uuid::now_v7(), "m".into());
    let completion_id = format!("chatcmpl-{}", meta.request_id);
    let expected = json!({
        "id": completion_id,
        "object": "chat.completion.chunk",
        "created": meta.created,
        "model": "m",
        "choices": [{
            "index": 0,
            "delta": {
                "tool_calls": [{
                    "index": 0,
                    "id": "call_abc",
                    "type": "function",
                    "function": { "name": "get_weather", "arguments": "{}" }
                }]
            },
            "logprobs": null,
            "finish_reason": null
        }]
    });
    assert_eq!(
        json_of(openai_tool_call_chunk(
            &meta,
            0,
            "call_abc",
            "get_weather",
            "{}"
        )),
        expected
    );
}

#[test]
fn floats_to_base64_roundtrip_length() {
    let vec = vec![1.0_f32, -2.5, 0.0];
    let encoded = floats_to_base64_embedding(&vec);
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .expect("decode");
    assert_eq!(decoded.len(), vec.len() * 4);
}
