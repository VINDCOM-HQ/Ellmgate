use axum::http::HeaderMap;
use serde_json::json;

use crate::routes::compat::{WireMode, parse_chat_body, parse_native_turn};

const SESSION: &str = "0192f1c2-7a4e-7b1d-9c3a-5e6f7a8b9c0d";

fn session() -> uuid::Uuid {
    uuid::Uuid::parse_str(SESSION).unwrap_or_default()
}

fn native(body: serde_json::Value) -> crate::error::Result<super::ChatCompletionBody> {
    parse_native_turn(session(), body)
}

#[test]
fn a_native_turn_request_maps_every_field_the_clients_send() {
    let body = native(json!({
        "model": "gpt-5",
        "providerId": "openai",
        "personaName": "build",
        "messages": [
            { "role": "user", "content": "List the files" },
            { "role": "assistant", "content": "", "toolCalls": [
                { "id": "call_1", "type": "function", "function": { "name": "list", "arguments": "{}" } }
            ] },
            { "role": "tool", "content": "README.md", "toolCallId": "call_1" }
        ],
        "tools": [{ "type": "function", "function": { "name": "list", "parameters": { "type": "object" } } }],
        "toolChoice": "auto",
        "reasoningEffort": "xhigh",
        "temperature": 0.5,
        "toolPreferences": { "web_search": false }
    }))
    .expect("the engine turn body is accepted");
    assert_eq!(body.session_id, session());
    assert_eq!(body.provider_id.as_deref(), Some("openai"));
    assert_eq!(body.messages.len(), 3);
    assert_eq!(body.messages[2].role, "tool");
    assert_eq!(
        body.messages[1]
            .tool_calls
            .as_ref()
            .map(|calls| calls[0].r#type.as_str()),
        Some("function")
    );
    assert_eq!(
        body.tool_choice,
        Some(gateway_core::request_options::ToolChoice::Mode(
            gateway_core::request_options::ToolChoiceMode::Auto
        ))
    );
    assert_eq!(
        body.reasoning_effort,
        Some(crate::providers::ReasoningEffort::XHigh)
    );
    assert_eq!(body.tool_preferences.get("web_search"), Some(&false));
    assert!(body.wire_user.is_none());
}

#[test]
fn a_native_turn_request_with_an_unknown_field_is_refused() {
    for extra in [
        json!({ "stream": true }),
        json!({ "response_format": { "type": "json_object" } }),
        json!({ "user": "someone" }),
        json!({ "sessionId": SESSION }),
        json!({ "provider_id": "openai" }),
    ] {
        let mut body = json!({
            "model": "gpt-5",
            "messages": [{ "role": "user", "content": "hi" }]
        });
        if let (Some(target), Some(source)) = (body.as_object_mut(), extra.as_object()) {
            target.extend(source.clone());
        }
        assert!(native(body).is_err(), "{extra} must be refused");
    }
}

#[test]
fn a_native_message_with_an_unknown_role_is_refused() {
    let body = json!({
        "model": "gpt-5",
        "messages": [{ "role": "developer", "content": "hi" }]
    });
    assert!(native(body).is_err());
}

#[test]
fn a_native_turn_without_its_path_session_is_refused() {
    let body = json!({ "model": "gpt-5", "messages": [{ "role": "user", "content": "hi" }] });
    assert!(parse_chat_body(WireMode::Native, &HeaderMap::new(), body).is_err());
}
