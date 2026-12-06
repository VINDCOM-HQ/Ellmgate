use std::fmt;

use async_trait::async_trait;
use chrono::{DateTime, Utc};
use secrecy::SecretString;
use thiserror::Error;

use crate::ids::{TenantId, UserId};

use super::token::AudienceVerdict;

pub const REDACTED: &str = "redacted";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
pub enum VaultError {
    #[error("per-user credential vault is not available")]
    Unavailable,
    #[error("per-user credential could not be stored")]
    WriteFailed,
}

#[derive(Clone)]
pub struct McpUserCredential {
    pub tenant_id: TenantId,
    pub user_id: UserId,
    pub server_name: String,
    pub mcp_server_id: Option<String>,
    pub issuer: String,
    pub resource: String,
    pub access_token: SecretString,
    pub refresh_token: Option<SecretString>,
    pub token_type: String,
    pub scope: Option<String>,
    pub access_token_expires_at: Option<DateTime<Utc>>,
    pub refresh_token_expires_at: Option<DateTime<Utc>>,
    pub audience: AudienceVerdict,
}

impl fmt::Debug for McpUserCredential {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("McpUserCredential")
            .field("tenant_id", &self.tenant_id)
            .field("user_id", &self.user_id)
            .field("server_name", &self.server_name)
            .field("mcp_server_id", &self.mcp_server_id)
            .field("issuer", &self.issuer)
            .field("resource", &self.resource)
            .field("access", &REDACTED)
            .field("refresh", &self.refresh_token.as_ref().map(|_| REDACTED))
            .field("token_type", &self.token_type)
            .field("scope", &self.scope)
            .field("access_expires_at", &self.access_token_expires_at)
            .field("refresh_expires_at", &self.refresh_token_expires_at)
            .field("audience", &self.audience)
            .finish()
    }
}

#[async_trait]
pub trait McpTokenVault: Send + Sync {
    async fn store(&self, credential: McpUserCredential) -> Result<(), VaultError>;
}

pub struct UnavailableVault;

#[async_trait]
impl McpTokenVault for UnavailableVault {
    async fn store(&self, _credential: McpUserCredential) -> Result<(), VaultError> {
        Err(VaultError::Unavailable)
    }
}

#[cfg(any(test, feature = "testing"))]
pub struct RecordingVault {
    records: std::sync::Mutex<Vec<McpUserCredential>>,
}

#[cfg(any(test, feature = "testing"))]
impl Default for RecordingVault {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(any(test, feature = "testing"))]
impl RecordingVault {
    #[must_use]
    pub fn new() -> Self {
        Self {
            records: std::sync::Mutex::new(Vec::new()),
        }
    }

    #[must_use]
    pub fn len(&self) -> usize {
        self.records.lock().map(|r| r.len()).unwrap_or(0)
    }

    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    #[must_use]
    pub fn first(&self) -> Option<McpUserCredential> {
        self.records.lock().ok().and_then(|r| r.first().cloned())
    }

    #[must_use]
    pub fn has_credential_for(&self, tenant: TenantId, user: UserId) -> bool {
        self.records.lock().is_ok_and(|records| {
            records
                .iter()
                .any(|c| c.tenant_id == tenant && c.user_id == user)
        })
    }
}

#[cfg(any(test, feature = "testing"))]
#[async_trait]
impl McpTokenVault for RecordingVault {
    async fn store(&self, credential: McpUserCredential) -> Result<(), VaultError> {
        let mut guard = self.records.lock().map_err(|_| VaultError::WriteFailed)?;
        guard.push(credential);
        Ok(())
    }
}

pub struct McpCredentialVaultSink {
    vault: std::sync::Arc<crate::mcp_credentials::McpCredentialVault>,
}

impl McpCredentialVaultSink {
    #[must_use]
    pub fn new(vault: std::sync::Arc<crate::mcp_credentials::McpCredentialVault>) -> Self {
        Self { vault }
    }
}

#[async_trait]
impl McpTokenVault for McpCredentialVaultSink {
    async fn store(&self, credential: McpUserCredential) -> Result<(), VaultError> {
        use crate::mcp_credentials::{
            McpAudienceBinding, McpCredentialKey, McpCredentialPurpose, McpIssuer,
            McpResourceAudience, McpServerId, McpTokenType, NewMcpCredential,
        };

        let mcp_server_id = credential
            .mcp_server_id
            .as_deref()
            .and_then(|raw| McpServerId::parse(raw).ok())
            .ok_or(VaultError::WriteFailed)?;
        let audience = McpResourceAudience::canonicalise(&credential.resource)
            .map_err(|_| VaultError::WriteFailed)?;
        let issuer = McpIssuer::canonicalise(&credential.issuer).ok();
        let token_type =
            McpTokenType::parse(&credential.token_type).map_err(|_| VaultError::WriteFailed)?;
        let audience_binding = match credential.audience {
            AudienceVerdict::Bound => McpAudienceBinding::ProviderAsserted,
            AudienceVerdict::Unverifiable => McpAudienceBinding::GatewayOnly,
        };

        let key = McpCredentialKey::new(
            credential.tenant_id,
            credential.user_id,
            mcp_server_id,
            McpCredentialPurpose::default_purpose(),
        );

        self.vault
            .store(
                &key,
                NewMcpCredential {
                    audience,
                    audience_binding,
                    issuer,
                    token_type,
                    access_token: credential.access_token,
                    access_token_expires_at: credential.access_token_expires_at,
                    refresh_token: credential.refresh_token,
                    refresh_token_expires_at: credential.refresh_token_expires_at,
                    scope: credential.scope,
                },
            )
            .await
            .map(|_| ())
            .map_err(|_| VaultError::WriteFailed)
    }
}
