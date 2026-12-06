use super::*;

fn capture() -> McpToolCallCapture {
    McpToolCallCapture {
        occurred_at: "2026-11-28T09:30:00.000Z".to_string(),
        mcp_server_id: "11111111-1111-4111-8111-111111111111".to_string(),
        tool_name: "search".to_string(),
        wire_name: "jira_search".to_string(),
        surface: McpCallSurface::Engine,
        user_id: "22222222-2222-4222-8222-222222222222".to_string(),
        integration_key_id: None,
        request_id: None,
        session_id: None,
        outcome: McpCallOutcome::Completed,
        is_error: false,
        duration_ms: 5,
        payloads_withheld: false,
        arguments: Some("{\"q\":\"secret-term\"}".to_string()),
        result: Some("secret-result".to_string()),
        arguments_truncated: false,
        result_truncated: false,
    }
}

#[test]
fn a_payload_within_the_cap_is_kept_whole() {
    assert_eq!(
        cap_payload("short", MCP_CAPTURE_PAYLOAD_MAX_BYTES),
        CappedPayload {
            text: "short".to_string(),
            truncated: false
        }
    );
}

#[test]
fn a_payload_over_the_cap_is_cut_on_a_character_boundary() {
    let capped = cap_payload("aé€", 4);
    assert!(capped.truncated);
    assert_eq!(capped.text, "aé");
    let long = "x".repeat(MCP_CAPTURE_PAYLOAD_MAX_BYTES + 10);
    let capped = cap_payload(&long, MCP_CAPTURE_PAYLOAD_MAX_BYTES);
    assert_eq!(capped.text.len(), MCP_CAPTURE_PAYLOAD_MAX_BYTES);
    assert!(capped.truncated);
}

#[test]
fn withholding_drops_every_payload() {
    let withheld = capture().withholding_payloads();
    assert!(withheld.payloads_withheld);
    assert!(withheld.arguments.is_none());
    assert!(withheld.result.is_none());
    let wire = serde_json::to_value(&withheld).expect("encodes");
    assert!(wire.get("arguments").is_none());
    assert!(wire.get("result").is_none());
}

#[test]
fn the_wire_names_are_camel_case_and_the_enums_snake_case() {
    let wire = serde_json::to_value(McpToolCallCapture {
        outcome: McpCallOutcome::TimedOut,
        surface: McpCallSurface::Agentic,
        ..capture()
    })
    .expect("encodes");
    assert_eq!(wire["outcome"], "timed_out");
    assert_eq!(wire["surface"], "agentic");
    assert_eq!(wire["payloadsWithheld"], false);
    assert!(wire.get("integrationKeyId").is_none());
}

#[test]
fn debug_output_never_carries_a_payload() {
    let rendered = format!("{:?}", capture());
    assert!(!rendered.contains("secret-term"));
    assert!(!rendered.contains("secret-result"));
    assert!(rendered.contains("redacted"));
}
