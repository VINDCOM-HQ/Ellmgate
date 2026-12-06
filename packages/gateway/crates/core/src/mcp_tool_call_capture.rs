use std::fmt;

use serde::Serialize;

pub const MCP_CAPTURE_PAYLOAD_MAX_BYTES: usize = 64 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum McpCallSurface {
    Engine,
    Agentic,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum McpCallOutcome {
    Completed,
    TimedOut,
    Failed,
}

#[derive(Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McpToolCallCapture {
    pub occurred_at: String,
    pub mcp_server_id: String,
    pub tool_name: String,
    pub wire_name: String,
    pub surface: McpCallSurface,
    pub user_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub integration_key_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    pub outcome: McpCallOutcome,
    pub is_error: bool,
    pub duration_ms: u64,
    pub payloads_withheld: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub arguments: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<String>,
    pub arguments_truncated: bool,
    pub result_truncated: bool,
}

#[derive(Debug, Serialize)]
pub struct McpToolCallBatch<'a> {
    pub calls: &'a [McpToolCallCapture],
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CappedPayload {
    pub text: String,
    pub truncated: bool,
}

#[must_use]
pub fn cap_payload(text: &str, max_bytes: usize) -> CappedPayload {
    if text.len() <= max_bytes {
        return CappedPayload {
            text: text.to_string(),
            truncated: false,
        };
    }
    let mut end = max_bytes;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    CappedPayload {
        text: text[..end].to_string(),
        truncated: true,
    }
}

impl McpToolCallCapture {
    #[must_use]
    pub fn withholding_payloads(self) -> Self {
        Self {
            payloads_withheld: true,
            arguments: None,
            result: None,
            arguments_truncated: false,
            result_truncated: false,
            ..self
        }
    }
}

struct PayloadPresence<'a>(&'a Option<String>);

impl fmt::Debug for PayloadPresence<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self.0 {
            Some(text) => write!(f, "<redacted {} bytes>", text.len()),
            None => write!(f, "<none>"),
        }
    }
}

impl fmt::Debug for McpToolCallCapture {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("McpToolCallCapture")
            .field("occurred_at", &self.occurred_at)
            .field("mcp_server_id", &self.mcp_server_id)
            .field("tool_name", &self.tool_name)
            .field("wire_name", &self.wire_name)
            .field("surface", &self.surface)
            .field("outcome", &self.outcome)
            .field("is_error", &self.is_error)
            .field("duration_ms", &self.duration_ms)
            .field("payloads_withheld", &self.payloads_withheld)
            .field("arguments", &PayloadPresence(&self.arguments))
            .field("result", &PayloadPresence(&self.result))
            .finish_non_exhaustive()
    }
}

#[cfg(test)]
#[path = "mcp_tool_call_capture_tests.rs"]
mod tests;
