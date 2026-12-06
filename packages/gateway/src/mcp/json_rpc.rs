use anyhow::Context;
use gateway_core::mcp::parse_mcp_ingest_json;
use serde::Deserialize;
use serde_json::Value;

use crate::mcp_protocol::event_stream_payloads;

#[derive(Debug, Deserialize)]
struct JsonRpcResponse {
    result: Option<Value>,
    error: Option<Value>,
}

pub(super) fn parse_json_rpc_result(
    content_type: &str,
    text: &str,
    request_id: Option<u64>,
) -> anyhow::Result<Value> {
    if ellmgate_sse::is_event_stream(Some(content_type)) {
        return parse_sse_json_rpc(text, request_id);
    }
    let document = parse_mcp_ingest_json(text).context("mcp json-rpc parse")?;
    let parsed: JsonRpcResponse = serde_json::from_value(document).context("mcp json-rpc shape")?;
    if let Some(err) = parsed.error {
        anyhow::bail!("mcp error: {}", err);
    }
    parsed.result.context("mcp missing result")
}

fn parse_sse_json_rpc(text: &str, request_id: Option<u64>) -> anyhow::Result<Value> {
    let mut last_result: Option<Value> = None;
    for payload in event_stream_payloads(text).context("mcp sse framing")? {
        let data = payload.trim();
        if data.is_empty() {
            continue;
        }
        let val: Value = parse_mcp_ingest_json(data).context("mcp sse data json")?;
        if let Some(err) = val.get("error") {
            anyhow::bail!("mcp error: {}", err);
        }
        let Some(result) = val.get("result") else {
            continue;
        };
        if request_id.is_none() || val.get("id").and_then(Value::as_u64) == request_id {
            return Ok(result.clone());
        }
        last_result = Some(result.clone());
    }
    last_result.context("mcp missing result in sse stream")
}

#[cfg(test)]
#[path = "json_rpc_tests.rs"]
mod tests;
