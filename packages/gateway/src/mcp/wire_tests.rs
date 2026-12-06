use serde_json::{Map, Value, json};

use super::*;
use crate::mcp::McpToolError;
use crate::mcp_protocol::{META_CLIENT_CAPABILITIES, META_CLIENT_INFO, META_PROTOCOL_VERSION};

fn arguments(text: &str) -> Map<String, Value> {
    tool_arguments(text).expect("arguments parse")
}

#[test]
fn a_tools_call_request_carries_the_name_and_the_arguments_unchanged() {
    let args = arguments(r#"{"issue":"ABC-1","depth":2}"#);
    let method = McpMethod::ToolsCall(CallToolParams {
        name: "read_issue",
        arguments: &args,
    });
    let body = serde_json::to_value(JsonRpcRequest::new(method, None, 7)).expect("encode");
    assert_eq!(
        body,
        json!({
            "jsonrpc": "2.0",
            "method": "tools/call",
            "params": { "name": "read_issue", "arguments": { "issue": "ABC-1", "depth": 2 } },
            "id": 7
        })
    );
    assert_eq!(method.name_header_source(), Some("read_issue"));
}

#[test]
fn a_modern_request_carries_the_per_request_protocol_meta() {
    let meta = RequestMeta::new("2026-07-28", "ellmgate-gateway", "0.1.0");
    let body = serde_json::to_value(JsonRpcRequest::new(McpMethod::ToolsList, Some(meta), 2))
        .expect("encode");
    let encoded_meta = &body["params"]["_meta"];
    assert_eq!(encoded_meta[META_PROTOCOL_VERSION], "2026-07-28");
    assert_eq!(encoded_meta[META_CLIENT_INFO]["name"], "ellmgate-gateway");
    assert_eq!(encoded_meta[META_CLIENT_INFO]["version"], "0.1.0");
    assert_eq!(encoded_meta[META_CLIENT_CAPABILITIES], json!({}));
    assert_eq!(body["method"], "tools/list");
}

#[test]
fn a_listing_or_discovery_request_has_empty_params_and_no_name_header() {
    for (method, wire) in [
        (McpMethod::ToolsList, "tools/list"),
        (McpMethod::ServerDiscover, "server/discover"),
    ] {
        let body = serde_json::to_value(JsonRpcRequest::new(method, None, 3)).expect("encode");
        assert_eq!(
            body,
            json!({ "jsonrpc": "2.0", "method": wire, "params": {}, "id": 3 })
        );
        assert_eq!(method.name_header_source(), None);
    }
}

#[test]
fn an_empty_tool_name_never_becomes_a_name_header() {
    let args = Map::new();
    let method = McpMethod::ToolsCall(CallToolParams {
        name: "",
        arguments: &args,
    });
    assert_eq!(method.name_header_source(), None);
}

#[test]
fn the_initialize_request_and_the_initialized_notification_follow_the_specification() {
    let body = serde_json::to_value(InitializeRequest::new(
        "2025-11-25",
        "ellmgate-gateway",
        "0.1.0",
        1,
    ))
    .expect("encode");
    assert_eq!(
        body,
        json!({
            "jsonrpc": "2.0",
            "method": "initialize",
            "params": {
                "protocolVersion": "2025-11-25",
                "capabilities": {},
                "clientInfo": { "name": "ellmgate-gateway", "version": "0.1.0" }
            },
            "id": 1
        })
    );
    let notification = serde_json::to_value(JsonRpcNotification::new("notifications/initialized"))
        .expect("encode");
    assert_eq!(
        notification,
        json!({ "jsonrpc": "2.0", "method": "notifications/initialized" })
    );
}

#[test]
fn blank_arguments_are_an_empty_object() {
    assert!(arguments("").is_empty());
    assert!(arguments("   ").is_empty());
}

#[test]
fn arguments_that_are_not_a_json_object_are_refused_never_wrapped() {
    for text in ["not json", "[1,2]", "\"text\"", "42", "null", "{\"a\":"] {
        assert_eq!(
            tool_arguments(text),
            Err(McpToolError::InvalidArguments),
            "{text}"
        );
    }
}
