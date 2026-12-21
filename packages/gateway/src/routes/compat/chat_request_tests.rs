use axum::http::HeaderMap;
use serde_json::{Value, json};

use super::*;
use crate::error::GatewayError;

fn base() -> Value {
    json!({
        "model": "openai/gpt-4o",
        "messages": [{ "role": "user", "content": "hey" }],
    })
}

fn with(extra: Value) -> Value {
    let mut body = base();
    if let (Some(body), Some(extra)) = (body.as_object_mut(), extra.as_object()) {
        body.extend(extra.clone());
    }
    body
}

fn parse(raw: Value) -> Result<ChatCompletionBody> {
    parse_chat_body(WireMode::OpenAi, &HeaderMap::new(), raw).map(|(body, _, _)| body)
}

fn refused_param(raw: Value) -> Option<String> {
    match parse(raw) {
        Err(GatewayError::BadRequest(info)) => info.param,
        Err(other) => panic!("expected a 400, got {other:?}"),
        Ok(_) => panic!("expected a 400, the body was accepted"),
    }
}

#[test]
fn parallel_tool_calls_true_is_the_honoured_default() {
    assert!(parse(with(json!({ "parallel_tool_calls": true }))).is_ok());
}

#[test]
fn parallel_tool_calls_false_is_refused_with_its_param() {
    assert_eq!(
        refused_param(with(json!({ "parallel_tool_calls": false }))).as_deref(),
        Some("parallel_tool_calls")
    );
}

#[test]
fn logit_bias_is_refused_unless_empty() {
    assert!(parse(with(json!({ "logit_bias": {} }))).is_ok());
    assert_eq!(
        refused_param(with(json!({ "logit_bias": { "50256": -100 } }))).as_deref(),
        Some("logit_bias")
    );
}

#[test]
fn every_unsupported_specification_field_names_itself() {
    for (field, value) in [
        ("functions", json!([])),
        ("function_call", json!("auto")),
        ("audio", json!({ "voice": "alloy", "format": "wav" })),
        ("prediction", json!({ "type": "content", "content": "x" })),
        ("metadata", json!({ "k": "v" })),
        ("prompt_cache_key", json!("k")),
        ("prompt_cache_retention", json!("24h")),
        ("verbosity", json!("high")),
        ("service_tier", json!("flex")),
        ("top_logprobs", json!(2)),
        ("logprobs", json!(true)),
        ("n", json!(2)),
        ("modalities", json!(["text", "audio"])),
        ("web_search_options", json!({})),
        ("moderation", json!({})),
    ] {
        assert_eq!(
            refused_param(with(json!({ field: value }))).as_deref(),
            Some(field),
            "{field}"
        );
    }
}

#[test]
fn default_valued_specification_fields_are_accepted() {
    for (field, value) in [
        ("n", json!(1)),
        ("logprobs", json!(false)),
        ("metadata", json!({})),
        ("modalities", json!(["text"])),
        ("service_tier", json!("auto")),
        ("verbosity", json!("medium")),
    ] {
        assert!(parse(with(json!({ field: value }))).is_ok(), "{field}");
    }
}

#[test]
fn a_null_field_is_read_as_absent() {
    let body = parse(with(json!({
        "temperature": null,
        "logit_bias": null,
        "functions": null,
        "parallel_tool_calls": null,
    })))
    .expect("nulls accepted");
    assert_eq!(body.temperature, None);
}

#[test]
fn an_unknown_field_is_refused_instead_of_dropped() {
    for field in ["session_id", "provider_id", "system_override", "mcp_names"] {
        assert_eq!(
            refused_param(with(json!({ field: "x" }))).as_deref(),
            Some(field),
            "{field}"
        );
    }
}

#[test]
fn stream_options_accepts_only_the_honoured_keys() {
    assert!(
        parse(with(json!({
            "stream": true,
            "stream_options": { "include_usage": true, "include_obfuscation": false },
        })))
        .is_ok()
    );
    assert_eq!(
        refused_param(with(json!({
            "stream": true,
            "stream_options": { "include_obfuscation": true },
        })))
        .as_deref(),
        Some("stream_options.include_obfuscation")
    );
    assert_eq!(
        refused_param(with(json!({ "stream_options": { "bogus": 1 } }))).as_deref(),
        Some("stream_options.bogus")
    );
}

#[test]
fn safety_identifier_is_the_wire_user() {
    let body = parse(with(json!({ "safety_identifier": "hash-1" }))).expect("parse");
    assert_eq!(body.wire_user.as_deref(), Some("hash-1"));
}

#[test]
fn unknown_and_unsupported_content_parts_are_refused() {
    for part in [
        json!({ "type": "file", "file": { "file_id": "file-1" } }),
        json!({ "type": "refusal", "refusal": "no" }),
        json!({ "type": "bogus" }),
        json!({ "type": "input_audio", "input_audio": { "data": "abc", "format": "wav" } }),
    ] {
        let raw = with(json!({ "messages": [{ "role": "user", "content": [part.clone()] }] }));
        assert_eq!(
            refused_param(raw).as_deref(),
            Some("messages[0].content[0].type"),
            "{part}"
        );
    }
}

#[test]
fn image_detail_other_than_auto_is_refused() {
    let raw = with(json!({ "messages": [{ "role": "user", "content": [
        { "type": "image_url", "image_url": { "url": "https://example.com/a.png", "detail": "high" } }
    ] }] }));
    assert_eq!(
        refused_param(raw).as_deref(),
        Some("messages[0].content[0].image_url.detail")
    );
}

#[test]
fn unsupported_message_roles_and_fields_are_refused() {
    let function_role = with(json!({ "messages": [{ "role": "function", "content": "x" }] }));
    assert_eq!(
        refused_param(function_role).as_deref(),
        Some("messages[0].role")
    );
    let named = with(json!({ "messages": [{ "role": "user", "name": "alice", "content": "x" }] }));
    assert_eq!(refused_param(named).as_deref(), Some("messages[0].name"));
}

#[test]
fn only_function_tools_are_accepted() {
    let custom = with(json!({ "tools": [{ "type": "custom", "custom": { "name": "x" } }] }));
    assert_eq!(refused_param(custom).as_deref(), Some("tools[0].type"));
}

#[test]
fn strict_function_tools_are_refused() {
    let strict = with(json!({ "tools": [{ "type": "function", "function": {
        "name": "f", "parameters": { "type": "object" }, "strict": true
    } }] }));
    assert_eq!(
        refused_param(strict).as_deref(),
        Some("tools[0].function.strict")
    );
}

#[test]
fn a_function_tool_without_parameters_takes_an_empty_object_schema() {
    let body = parse(with(
        json!({ "tools": [{ "type": "function", "function": { "name": "now" } }] }),
    ))
    .expect("parse");
    let tools = body.tools.expect("tools");
    assert_eq!(tools[0].function.name, "now");
    assert_eq!(tools[0].function.parameters["type"], "object");
}

#[test]
fn tool_choice_accepts_the_specification_forms_only() {
    for choice in [
        json!("auto"),
        json!("none"),
        json!("required"),
        json!({ "type": "function", "function": { "name": "f" } }),
    ] {
        assert!(
            parse(with(json!({ "tool_choice": choice.clone() }))).is_ok(),
            "{choice}"
        );
    }
    let allowed = with(json!({ "tool_choice": { "type": "allowed_tools", "allowed_tools": {} } }));
    assert_eq!(refused_param(allowed).as_deref(), Some("tool_choice"));
}

#[test]
fn response_format_refusal_names_its_param() {
    let raw = with(json!({ "response_format": { "type": "grammar" } }));
    assert_eq!(refused_param(raw).as_deref(), Some("response_format"));
}

#[test]
fn assistant_tool_call_arguments_must_be_a_json_object() {
    let messages = |arguments: &str| {
        json!({
            "messages": [
                { "role": "user", "content": "hey" },
                {
                    "role": "assistant",
                    "content": null,
                    "tool_calls": [
                        { "id": "call_1", "type": "function", "function": { "name": "ok", "arguments": "{}" } },
                        { "id": "call_2", "type": "function", "function": { "name": "bad", "arguments": arguments } }
                    ]
                },
                { "role": "tool", "tool_call_id": "call_1", "content": "done" }
            ]
        })
    };
    for invalid in ["not json", "[1,2]", "\"text\"", ""] {
        assert_eq!(
            refused_param(with(messages(invalid))).as_deref(),
            Some("messages[1].tool_calls[1].function.arguments"),
            "{invalid}"
        );
    }
    assert!(parse(with(messages("{\"q\":1}"))).is_ok());
}

#[test]
fn replayed_assistant_reasoning_is_preserved_separately_from_content_and_tool_authority() {
    let body = parse(with(json!({"messages": [
        {"role": "user", "content": "fixture"},
        {"role": "assistant", "content": "answer", "reasoning_content": "fixture reasoning"},
        {"role": "user", "content": "continue"}
    ]})))
    .expect("assistant reasoning replay");
    assert_eq!(body.messages.len(), 3);
    assert_eq!(body.messages[1].content.as_deref(), Some("answer"));
    assert_eq!(
        body.messages[1]
            .reasoning_content
            .as_ref()
            .map(|value| value.as_str()),
        Some("fixture reasoning")
    );
    assert!(body.messages[1].tool_calls.is_none());
    assert!(body.tools.is_none());
    assert!(
        body.messages
            .iter()
            .all(|message| message.content.as_deref() != Some("fixture reasoning"))
    );
}

#[test]
fn reasoning_replay_rejects_structured_values_and_non_assistant_roles() {
    for reasoning in [
        json!({"tool": "write"}),
        json!(["fixture"]),
        json!(true),
        json!(42),
    ] {
        assert_eq!(refused_param(with(json!({"messages": [{"role":"assistant", "content":"answer", "reasoning_content":reasoning}]}))).as_deref(), Some("messages[0].reasoning_content"));
    }
    for role in ["user", "system", "tool"] {
        assert_eq!(refused_param(with(json!({"messages": [{"role":role, "content":"fixture", "reasoning_content":"fixture"}]}))).as_deref(), Some("messages[0].reasoning_content"));
    }
}

#[test]
fn reasoning_replay_size_is_bounded_and_opaque_blocks_stay_unsupported() {
    let oversized = "x".repeat(gateway_core::providers::MAX_REASONING_HISTORY_BYTES + 1);
    assert_eq!(refused_param(with(json!({"messages":[{"role":"assistant","content":"answer","reasoning_content":oversized}]}))).as_deref(), Some("messages[0].reasoning_content"));
    assert_eq!(refused_param(with(json!({"messages":[{"role":"assistant","content":"answer","reasoning_details":[{"type":"reasoning.encrypted","data":"fixture"}]}]}))).as_deref(), Some("messages[0].reasoning_details"));
}

#[test]
fn reasoning_replay_preserves_empty_accepts_null_and_rejects_competing_protocol_fields() {
    for value in [json!(null), json!("")] {
        let body = parse(with(
            json!({"messages":[{"role":"assistant","content":"answer","reasoning_content":value}]}),
        ))
        .unwrap();
        assert_eq!(
            body.messages[0]
                .reasoning_content
                .as_ref()
                .map(|value| value.as_str()),
            value.as_str()
        );
    }
    assert_eq!(refused_param(with(json!({"messages":[{"role":"assistant","content":"answer","reasoning_content":"one","reasoning":"two"}]}))).as_deref(), Some("messages[0].reasoning"));
}
