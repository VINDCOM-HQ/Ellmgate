use axum::http::HeaderMap;
use serde_json::{Value, json};

use super::*;
use crate::error::GatewayError;
use crate::providers::ReasoningEffort;

fn with(extra: Value) -> Value {
    let mut body = json!({ "model": "openai/gpt-4o", "input": "hey" });
    if let (Some(body), Some(extra)) = (body.as_object_mut(), extra.as_object()) {
        body.extend(extra.clone());
    }
    body
}

fn parse(raw: Value) -> Result<(ChatCompletionBody, ResponsesWireOpts)> {
    parse_responses_body(&HeaderMap::new(), raw)
}

fn refused_param(raw: Value) -> Option<String> {
    match parse(raw) {
        Err(GatewayError::BadRequest(info)) => info.param,
        Err(other) => panic!("expected a 400, got {other:?}"),
        Ok(_) => panic!("expected a 400, the body was accepted"),
    }
}

#[test]
fn flat_function_tools_become_tool_definitions() {
    let (body, opts) = parse(with(json!({
        "tools": [{
            "type": "function",
            "name": "get_weather",
            "description": "Weather for a city",
            "parameters": { "type": "object", "properties": { "city": { "type": "string" } } },
            "strict": false,
        }],
        "tool_choice": "auto",
    })))
    .expect("parse");
    let tools = body.tools.expect("tools");
    assert_eq!(tools.len(), 1);
    assert_eq!(tools[0].r#type, "function");
    assert_eq!(tools[0].function.name, "get_weather");
    assert_eq!(
        tools[0].function.description.as_deref(),
        Some("Weather for a city")
    );
    assert_eq!(opts.echo.tools[0].name, "get_weather");
    assert!(!opts.echo.tools[0].strict);
}

#[test]
fn chat_style_nested_tools_are_refused() {
    let nested = with(json!({ "tools": [{
        "type": "function",
        "function": { "name": "get_weather", "parameters": { "type": "object" } },
    }] }));
    assert_eq!(refused_param(nested).as_deref(), Some("tools[0].function"));
}

#[test]
fn hosted_tools_are_refused_with_their_index() {
    for tool in [
        "web_search",
        "file_search",
        "mcp",
        "code_interpreter",
        "custom",
    ] {
        let raw = with(json!({ "tools": [{ "type": tool }] }));
        assert_eq!(
            refused_param(raw).as_deref(),
            Some("tools[0].type"),
            "{tool}"
        );
    }
}

#[test]
fn strict_true_is_refused() {
    let raw = with(json!({ "tools": [{ "type": "function", "name": "f", "strict": true }] }));
    assert_eq!(refused_param(raw).as_deref(), Some("tools[0].strict"));
}

#[test]
fn a_named_function_tool_choice_maps_to_the_chat_shape() {
    let (body, opts) = parse(with(json!({
        "tools": [{ "type": "function", "name": "f" }],
        "tool_choice": { "type": "function", "name": "f" },
    })))
    .expect("parse");
    assert_eq!(
        body.tool_choice,
        Some(gateway_core::request_options::ToolChoice::named("f"))
    );
    assert_eq!(
        serde_json::to_value(&opts.echo.tool_choice).ok(),
        Some(json!({ "type": "function", "name": "f" }))
    );
}

#[test]
fn other_tool_choice_forms_are_refused() {
    let raw = with(json!({ "tool_choice": { "type": "web_search_preview" } }));
    assert_eq!(refused_param(raw).as_deref(), Some("tool_choice"));
}

#[test]
fn function_call_and_output_items_round_trip_as_tool_turns() {
    let (body, _) = parse(with(json!({
        "input": [
            { "role": "user", "content": "weather in Paris?" },
            { "type": "function_call", "call_id": "call_1", "name": "get_weather", "arguments": "{\"city\":\"Paris\"}" },
            { "type": "function_call", "call_id": "call_2", "name": "get_time", "arguments": "{}" },
            { "type": "function_call_output", "call_id": "call_1", "output": "{\"temp\":20}" },
            { "type": "function_call_output", "call_id": "call_2", "output": [{ "type": "input_text", "text": "noon" }] },
        ],
    })))
    .expect("parse");
    assert_eq!(body.messages.len(), 4);
    assert_eq!(body.messages[1].role, "assistant");
    let calls = body.messages[1].tool_calls.as_ref().expect("tool calls");
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0].id, "call_1");
    assert_eq!(calls[0].function.name, "get_weather");
    assert_eq!(calls[1].id, "call_2");
    assert_eq!(body.messages[2].role, "tool");
    assert_eq!(body.messages[2].tool_call_id.as_deref(), Some("call_1"));
    assert_eq!(body.messages[2].content.as_deref(), Some("{\"temp\":20}"));
    assert_eq!(body.messages[3].content.as_deref(), Some("noon"));
}

#[test]
fn a_function_call_joins_the_assistant_message_before_it() {
    let (body, _) = parse(with(json!({
        "input": [
            { "role": "user", "content": "hi" },
            { "type": "message", "role": "assistant", "content": [{ "type": "output_text", "text": "Checking." }] },
            { "type": "function_call", "call_id": "call_1", "name": "f", "arguments": "{}" },
        ],
    })))
    .expect("parse");
    assert_eq!(body.messages.len(), 2);
    assert_eq!(body.messages[1].content.as_deref(), Some("Checking."));
    assert_eq!(body.messages[1].tool_calls.as_ref().map(Vec::len), Some(1));
}

#[test]
fn unsupported_input_items_and_parts_are_refused() {
    let reasoning = with(json!({ "input": [{ "type": "reasoning", "summary": [] }] }));
    assert_eq!(refused_param(reasoning).as_deref(), Some("input[0].type"));
    let file = with(
        json!({ "input": [{ "role": "user", "content": [{ "type": "input_file", "file_id": "f" }] }] }),
    );
    assert_eq!(
        refused_param(file).as_deref(),
        Some("input[0].content[0].type")
    );
    let tool_role = with(json!({ "input": [{ "role": "tool", "content": "x" }] }));
    assert_eq!(refused_param(tool_role).as_deref(), Some("input[0].role"));
}

#[test]
fn an_input_image_data_url_becomes_an_attachment() {
    let png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    let (body, _) = parse(with(json!({ "input": [{ "role": "user", "content": [
        { "type": "input_text", "text": "what is this?" },
        { "type": "input_image", "image_url": format!("data:image/png;base64,{png}"), "detail": "auto" },
    ] }] })))
    .expect("parse");
    assert!(body.attachments.is_empty());
    assert_eq!(body.messages[0].attachments.len(), 1);
    assert_eq!(body.messages[0].attachments[0].mime_type, "image/png");
    assert_eq!(body.messages[0].content.as_deref(), Some("what is this?"));
}

#[test]
fn text_format_json_schema_becomes_the_chat_response_format() {
    let (body, opts) = parse(with(json!({ "text": { "format": {
        "type": "json_schema",
        "name": "answer",
        "schema": { "type": "object" },
        "strict": true,
    } } })))
    .expect("parse");
    assert_eq!(
        serde_json::to_value(&body.response_format).ok(),
        Some(json!({ "type": "json_schema", "json_schema": {
            "name": "answer", "schema": { "type": "object" }, "strict": true,
        } }))
    );
    assert_eq!(
        serde_json::to_value(&opts.echo.text)
            .ok()
            .map(|text| text["format"]["name"].clone()),
        Some(json!("answer"))
    );
}

#[test]
fn text_verbosity_other_than_medium_is_refused() {
    let raw = with(json!({ "text": { "verbosity": "low" } }));
    assert_eq!(refused_param(raw).as_deref(), Some("text.verbosity"));
}

#[test]
fn reasoning_effort_is_honoured_and_summaries_are_refused() {
    let (body, _) = parse(with(json!({ "reasoning": { "effort": "high" } }))).expect("parse");
    assert_eq!(body.reasoning_effort, Some(ReasoningEffort::High));
    let summary = with(json!({ "reasoning": { "summary": "auto" } }));
    assert_eq!(refused_param(summary).as_deref(), Some("reasoning.summary"));
}

#[test]
fn sampling_and_identity_fields_are_honoured() {
    let (body, opts) = parse(with(json!({
        "top_p": 0.5,
        "temperature": 0.2,
        "safety_identifier": "hash-1",
        "max_output_tokens": 64,
    })))
    .expect("parse");
    assert_eq!(body.top_p, Some(0.5));
    assert_eq!(body.temperature, Some(0.2));
    assert_eq!(body.wire_user.as_deref(), Some("hash-1"));
    assert_eq!(body.max_tokens, Some(64));
    assert_eq!(opts.echo.max_output_tokens, Some(64));
}

#[test]
fn default_valued_fields_are_accepted_and_others_refused() {
    for (field, value) in [
        ("store", json!(false)),
        ("parallel_tool_calls", json!(true)),
        ("truncation", json!("disabled")),
        ("include", json!([])),
        ("metadata", json!({})),
        ("background", json!(false)),
        ("service_tier", json!("auto")),
        ("stream_options", json!({ "include_obfuscation": false })),
    ] {
        assert!(parse(with(json!({ field: value }))).is_ok(), "{field}");
    }
    for (field, value) in [
        ("store", json!(true)),
        ("parallel_tool_calls", json!(false)),
        ("truncation", json!("auto")),
        ("include", json!(["reasoning.encrypted_content"])),
        ("metadata", json!({ "k": "v" })),
        ("background", json!(true)),
        ("previous_response_id", json!("resp_1")),
        ("conversation", json!("conv_1")),
        ("prompt", json!({ "id": "p" })),
        ("prompt_cache_key", json!("k")),
        ("max_tool_calls", json!(3)),
        ("top_logprobs", json!(2)),
        ("service_tier", json!("priority")),
    ] {
        assert_eq!(
            refused_param(with(json!({ field: value }))).as_deref(),
            Some(field),
            "{field}"
        );
    }
}

#[test]
fn an_unknown_field_is_refused() {
    assert_eq!(
        refused_param(with(json!({ "session_id": "x" }))).as_deref(),
        Some("session_id")
    );
}

#[test]
fn missing_input_names_its_param() {
    assert_eq!(
        refused_param(json!({ "model": "openai/gpt-4o" })).as_deref(),
        Some("input")
    );
}
