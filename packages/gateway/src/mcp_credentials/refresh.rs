use std::fmt;

use async_trait::async_trait;
use chrono::{DateTime, Utc};
use secrecy::SecretString;
use thiserror::Error;

use crate::ids::TenantId;

use super::identity::{McpCredentialPurpose, McpIssuer, McpResourceAudience, McpServerId};
use super::model::NewMcpCredential;

const REDACTED: &str = "<redacted>";

pub struct McpRefreshRequest {
    pub tenant: TenantId,
    pub mcp_server_id: McpServerId,
    pub server_name: String,
    pub purpose: McpCredentialPurpose,
    pub audience: McpResourceAudience,
    pub issuer: McpIssuer,
    pub scope: Option<String>,
    pub refresh_token: SecretString,
    pub refresh_token_expires_at: Option<DateTime<Utc>>,
}

impl fmt::Debug for McpRefreshRequest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("McpRefreshRequest")
            .field("tenant", &self.tenant)
            .field("mcp_server_id", &self.mcp_server_id)
            .field("server_name", &self.server_name)
            .field("purpose", &self.purpose)
            .field("audience", &self.audience)
            .field("issuer", &self.issuer)
            .field("scope", &self.scope)
            .field("refresh_token", &REDACTED)
            .field("refresh_token_expires_at", &self.refresh_token_expires_at)
            .finish()
    }
}

#[derive(Debug)]
pub enum McpRefreshOutcome {
    Rotated(NewMcpCredential),
    PermanentlyRejected,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
pub enum McpRefreshError {
    #[error("mcp token refresh could not reach the authorisation server")]
    Unavailable,
    #[error("mcp token refresh was refused by the authorisation server")]
    Rejected,
    #[error("mcp token refresh returned a response the gateway could not use")]
    Malformed,
    #[error("mcp token refresh is not configured for this deployment")]
    Unconfigured,
}

#[async_trait]
pub trait McpTokenRefresher: Send + Sync {
    async fn refresh(
        &self,
        request: McpRefreshRequest,
    ) -> Result<McpRefreshOutcome, McpRefreshError>;
}

#[derive(Debug, Default, Clone, Copy)]
pub struct UnconfiguredMcpTokenRefresher;

#[async_trait]
impl McpTokenRefresher for UnconfiguredMcpTokenRefresher {
    async fn refresh(
        &self,
        _request: McpRefreshRequest,
    ) -> Result<McpRefreshOutcome, McpRefreshError> {
        Err(McpRefreshError::Unconfigured)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request() -> McpRefreshRequest {
        McpRefreshRequest {
            tenant: TenantId::new(uuid::Uuid::nil()),
            mcp_server_id: McpServerId::parse("github").expect("id"),
            server_name: "GitHub".to_string(),
            purpose: McpCredentialPurpose::default_purpose(),
            audience: McpResourceAudience::canonicalise("https://mcp.example.com/mcp")
                .expect("aud"),
            issuer: McpIssuer::canonicalise("https://auth.example.com").expect("issuer"),
            scope: Some("repo".to_string()),
            refresh_token: SecretString::from("rt_liverefreshmaterial"),
            refresh_token_expires_at: None,
        }
    }

    #[test]
    fn refresh_request_debug_never_carries_refresh_token_material() {
        let request = request();
        let rendered = format!("{request:?}");
        assert!(
            !rendered.contains("rt_liverefreshmaterial"),
            "McpRefreshRequest Debug leaked refresh material: {rendered}"
        );
        assert!(rendered.contains(REDACTED));
        assert!(
            rendered.contains("GitHub"),
            "the server the refresh targets is identity, not secret material, and a log line \
             that cannot name it cannot be diagnosed: {rendered}"
        );
    }

    #[test]
    fn refresh_errors_carry_no_provider_supplied_payload() {
        for error in [
            McpRefreshError::Unavailable,
            McpRefreshError::Rejected,
            McpRefreshError::Malformed,
            McpRefreshError::Unconfigured,
        ] {
            let rendered = error.to_string();
            assert!(
                !rendered.contains('{') && !rendered.contains('"'),
                "refresh errors are fixed strings so a provider body can never be \
                 relayed into a log line: {rendered}"
            );
        }
    }

    #[tokio::test]
    async fn unconfigured_refresher_never_reports_a_permanent_rejection() {
        let refresher = UnconfiguredMcpTokenRefresher;
        let outcome = refresher.refresh(request()).await;
        assert_eq!(
            outcome.err(),
            Some(McpRefreshError::Unconfigured),
            "an unwired refresher must fail transiently; reporting a permanent \
             rejection would destroy stored credential material on every call"
        );
    }
}
