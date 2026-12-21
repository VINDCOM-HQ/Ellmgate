use std::collections::BTreeSet;
use std::time::Duration;

use super::*;

const MAX_REPORTED_NAMES: usize = 64;
const MAX_TOOL_NAME_BYTES: usize = 64;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ObservedClientTools<'a> {
    pub(super) tool_names: BTreeSet<&'a str>,
}

impl HttpAdminClient {
    pub(super) async fn report_integration_client_tools_http(
        &self,
        auth: &AuthContext,
        key_id: uuid::Uuid,
        tool_names: &[String],
    ) -> Result<()> {
        if !auth.is_integration() || auth.integration_key_id() != Some(key_id) {
            return Err(GatewayError::Unauthenticated);
        }

        let url = self.console_url(
            auth.tenant(),
            &format!("/integration-access-keys/{key_id}/observed-client-tools"),
        )?;
        let tool_names: BTreeSet<_> = tool_names
            .iter()
            .filter(|name| {
                !name.is_empty()
                    && name.len() <= MAX_TOOL_NAME_BYTES
                    && name
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
            })
            .map(String::as_str)
            .take(MAX_REPORTED_NAMES)
            .collect();
        if tool_names.is_empty() {
            return Ok(());
        }

        let response = crate::request_correlation::house(self.http.post(url))
            .header("authorization", self.bearer())
            .timeout(Duration::from_millis(500))
            .json(&ObservedClientTools { tool_names })
            .send()
            .await
            .map_err(|_| GatewayError::AdminConsoleUnavailable)?;
        if response.status() != reqwest::StatusCode::NO_CONTENT {
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        Ok(())
    }
}
