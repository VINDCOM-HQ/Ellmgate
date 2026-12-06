use serde_json::Value;

use super::*;
#[test]
fn parse_sse_json_rpc_finds_matching_id() {
    let body = "event: message\ndata: {\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"tools\":[{\"name\":\"list\"}]}}\n\n";
    let result = parse_sse_json_rpc(body, Some(2)).expect("sse parse");
    assert_eq!(
        result
            .get("tools")
            .and_then(|v| v.as_array())
            .map(|a| a.len()),
        Some(1)
    );
}

#[test]
fn parse_json_body_for_initialize() {
    let body =
        r#"{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2024-11-05","capabilities":{}}}"#;
    let result = parse_json_rpc_result("application/json", body, Some(1)).expect("json parse");
    assert_eq!(
        result.get("protocolVersion").and_then(|v| v.as_str()),
        Some("2024-11-05")
    );
}

#[test]
fn parse_sse_json_rpc_joins_a_result_split_across_data_lines() {
    let body = concat!(
        "event: message\n",
        "data: {\"jsonrpc\":\"2.0\",\"id\":2,\n",
        "data: \"result\":{\"tools\":[{\"name\":\"list\"},{\"name\":\"read\"}]}}\n",
        "\n"
    );
    let result = parse_sse_json_rpc(body, Some(2)).expect("a split payload is one event");
    assert_eq!(
        result.get("tools").and_then(|v| v.as_array()).map(Vec::len),
        Some(2)
    );
}

#[test]
fn parse_sse_json_rpc_skips_a_preceding_event_for_another_request() {
    let body = concat!(
        "event: message\n",
        "data: {\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"tools\":[]}}\n",
        "\n",
        "event: message\n",
        "data: {\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"tools\":[{\"name\":\"list\"}]}}\n",
        "\n"
    );
    let result = parse_sse_json_rpc(body, Some(2)).expect("the matching event is selected");
    assert_eq!(
        result.get("tools").and_then(|v| v.as_array()).map(Vec::len),
        Some(1)
    );
}

#[test]
fn parse_sse_json_rpc_skips_a_notification_event_before_the_response() {
    let body = concat!(
        "event: message\n",
        "data: {\"jsonrpc\":\"2.0\",\"method\":\"notifications/message\",\"params\":{\"level\":\"info\"}}\n",
        "\n",
        "event: message\n",
        "data: {\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"tools\":[{\"name\":\"list\"}]}}\n",
        "\n"
    );
    let result = parse_sse_json_rpc(body, Some(2)).expect("the response event is selected");
    assert_eq!(
        result.get("tools").and_then(|v| v.as_array()).map(Vec::len),
        Some(1)
    );
}

#[test]
fn an_event_stream_content_type_is_matched_by_its_essence() {
    let body = "data: {\"jsonrpc\":\"2.0\",\"id\":4,\"result\":{\"ok\":true}}\n\n";
    for content_type in ["text/event-stream", "Text/Event-Stream; charset=utf-8"] {
        let result = parse_json_rpc_result(content_type, body, Some(4)).expect("event stream");
        assert_eq!(result.get("ok").and_then(Value::as_bool), Some(true));
    }
}

#[test]
fn an_event_stream_body_served_as_json_is_never_sniffed() {
    let body = "data: {\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"tools\":[]}}\n\n";
    assert!(parse_json_rpc_result("application/json", body, Some(2)).is_err());
    assert!(parse_json_rpc_result("", body, Some(2)).is_err());
}

#[test]
fn crlf_and_cr_line_endings_frame_events() {
    for body in [
        "event: message\r\ndata: {\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"n\":1}}\r\n\r\n",
        "event: message\rdata: {\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"n\":1}}\r\r",
    ] {
        let result = parse_json_rpc_result("text/event-stream", body, Some(2)).expect("framed");
        assert_eq!(result.get("n").and_then(Value::as_u64), Some(1));
    }
}

#[test]
fn an_unterminated_final_event_is_discarded() {
    let body = "data: {\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"n\":1}}";
    assert!(parse_json_rpc_result("text/event-stream", body, Some(2)).is_err());
}

#[test]
fn a_comment_line_is_not_data() {
    let body = ": keepalive\n\ndata: {\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"n\":2}}\n\n";
    let result =
        parse_json_rpc_result("text/event-stream", body, Some(2)).expect("comment skipped");
    assert_eq!(result.get("n").and_then(Value::as_u64), Some(2));
}
