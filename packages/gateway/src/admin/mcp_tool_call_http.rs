use super::*;
use crate::usage_delivery::IDEMPOTENCY_KEY_HEADER;
use gateway_core::mcp_tool_call_capture::{McpToolCallBatch, McpToolCallCapture};

impl HttpAdminClient {
    pub(super) async fn post_mcp_tool_calls_http(
        &self,
        tenant: TenantId,
        calls: &[McpToolCallCapture],
    ) -> Result<()> {
        let url = self.console_url(tenant, "/mcp-tool-calls")?;
        let response = crate::request_correlation::house(self.http.post(&url))
            .header("authorization", self.bearer())
            .header(IDEMPOTENCY_KEY_HEADER, fresh_ingest_key())
            .json(&McpToolCallBatch { calls })
            .send()
            .await
            .map_err(|_| GatewayError::AdminConsoleUnavailable)?;
        if !ingest_accepted(response.status()) {
            warn!(
                status = response.status().as_u16(),
                count = calls.len(),
                "admin-console refused the mcp tool call capture batch"
            );
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        read_reply::<DataEnvelope<AcceptedCount>>(response, "mcp-tool-calls")
            .await
            .map(|_| ())
    }
}
