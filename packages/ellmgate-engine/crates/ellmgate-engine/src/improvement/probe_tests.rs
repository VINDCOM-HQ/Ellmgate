use serde_json::json;

use super::*;

fn turn_with(tool: &str, input: Value) -> Vec<Value> {
    vec![json!({
        "info": { "role": "assistant" },
        "parts": [{ "type": "tool", "tool": tool, "state": { "status": "completed", "input": input } }]
    })]
}

#[test]
fn reading_the_web_or_an_external_tool_counts_as_external_content() {
    assert!(ingested_external(&turn_with(
        "webfetch",
        json!({ "url": "https://example.com" })
    )));
    assert!(ingested_external(&turn_with(
        "websearch",
        json!({ "query": "x" })
    )));
    assert!(ingested_external(&turn_with(
        "mcp_github_get_issue",
        json!({})
    )));
    assert!(ingested_external(&turn_with(
        "bash",
        json!({ "command": "curl -s https://example.com" })
    )));
    assert!(ingested_external(&turn_with(
        "bash",
        json!({ "command": "wget https://example.com" })
    )));
    assert!(ingested_external(&turn_with(
        "bash",
        json!({ "command": "Invoke-WebRequest https://x" })
    )));
    assert!(!ingested_external(&turn_with(
        "read",
        json!({ "filePath": "a.txt" })
    )));
    assert!(!ingested_external(&turn_with(
        "bash",
        json!({ "command": "cargo test" })
    )));
    assert!(!ingested_external(&[]));
}
