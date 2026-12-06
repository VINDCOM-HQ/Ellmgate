use std::collections::HashMap;
use std::sync::Mutex;

use async_trait::async_trait;
use secrecy::SecretString;

use crate::error::{GatewayError, Result};
use crate::ids::{TenantId, UserId};

use super::identity::{McpCredentialKey, McpResourceAudience, McpServerId};
use super::model::{
    McpAccessToken, McpCredentialResolution, McpCredentialStatus, McpRevocableCredential,
    McpRevocation, McpServerCredentialPurge, McpTokenType,
};
use super::vault::{McpPerUserCredentials, denial_payload, reauth_payload};

pub enum StubCredentialOutcome {
    Authorized(SecretString),
    ReauthenticationRequired(super::model::McpReauthenticationReason),
    Denied(super::model::McpCredentialDenialReason),
    Unavailable,
}

#[derive(Default)]
pub struct StubPerUserCredentials {
    outcomes: Mutex<HashMap<String, StubCredentialOutcome>>,
    statuses: Mutex<Vec<McpCredentialStatus>>,
    revoked: Mutex<Vec<String>>,
    resolved_audiences: Mutex<Vec<String>>,
    resolved_server_names: Mutex<Vec<String>>,
    resolved_keys: Mutex<Vec<(TenantId, UserId, String)>>,
    stored: Mutex<HashMap<(TenantId, String), Vec<McpRevocableCredential>>>,
    purged_servers: Mutex<Vec<(TenantId, String)>>,
    purge_failure: Mutex<Option<&'static str>>,
}

impl StubPerUserCredentials {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    pub fn set_outcome(&self, mcp_server_id: &str, outcome: StubCredentialOutcome) {
        if let Ok(mut guard) = self.outcomes.lock() {
            guard.insert(mcp_server_id.to_string(), outcome);
        }
    }

    pub fn set_statuses(&self, statuses: Vec<McpCredentialStatus>) {
        if let Ok(mut guard) = self.statuses.lock() {
            *guard = statuses;
        }
    }

    pub fn seed_server_credentials(
        &self,
        tenant: TenantId,
        mcp_server_id: &str,
        credentials: Vec<McpRevocableCredential>,
    ) {
        if let Ok(mut guard) = self.stored.lock() {
            guard.insert((tenant, mcp_server_id.to_string()), credentials);
        }
    }

    pub fn fail_purge_with(&self, detail: &'static str) {
        if let Ok(mut guard) = self.purge_failure.lock() {
            *guard = Some(detail);
        }
    }

    #[must_use]
    pub fn purged_servers(&self) -> Vec<(TenantId, String)> {
        self.purged_servers
            .lock()
            .map(|guard| guard.clone())
            .unwrap_or_default()
    }

    #[must_use]
    pub fn stored_server_credentials(&self, tenant: TenantId, mcp_server_id: &str) -> usize {
        self.stored
            .lock()
            .map(|guard| {
                guard
                    .get(&(tenant, mcp_server_id.to_string()))
                    .map_or(0, Vec::len)
            })
            .unwrap_or(0)
    }

    #[must_use]
    pub fn revoked_servers(&self) -> Vec<String> {
        self.revoked
            .lock()
            .map(|guard| guard.clone())
            .unwrap_or_default()
    }

    #[must_use]
    pub fn resolved_audiences(&self) -> Vec<String> {
        self.resolved_audiences
            .lock()
            .map(|guard| guard.clone())
            .unwrap_or_default()
    }

    #[must_use]
    pub fn resolved_server_names(&self) -> Vec<String> {
        self.resolved_server_names
            .lock()
            .map(|guard| guard.clone())
            .unwrap_or_default()
    }

    #[must_use]
    pub fn resolved_keys(&self) -> Vec<(TenantId, UserId, String)> {
        self.resolved_keys
            .lock()
            .map(|guard| guard.clone())
            .unwrap_or_default()
    }
}

#[async_trait]
impl McpPerUserCredentials for StubPerUserCredentials {
    async fn resolve(
        &self,
        key: &McpCredentialKey,
        audience: &McpResourceAudience,
        server_name: &str,
    ) -> Result<McpCredentialResolution> {
        if let Ok(mut guard) = self.resolved_audiences.lock() {
            guard.push(audience.as_str().to_string());
        }
        if let Ok(mut guard) = self.resolved_server_names.lock() {
            guard.push(server_name.to_string());
        }
        if let Ok(mut guard) = self.resolved_keys.lock() {
            guard.push((key.tenant, key.user, key.mcp_server_id.as_str().to_string()));
        }
        let outcomes = self
            .outcomes
            .lock()
            .map_err(|_| GatewayError::Internal(anyhow::anyhow!("stub poisoned")))?;
        match outcomes.get(key.mcp_server_id.as_str()) {
            Some(StubCredentialOutcome::Authorized(token)) => {
                Ok(McpCredentialResolution::Authorized(McpAccessToken::new(
                    token.clone(),
                    McpTokenType::Bearer,
                    audience.clone(),
                    None,
                    None,
                    0,
                )))
            }
            Some(StubCredentialOutcome::ReauthenticationRequired(reason)) => {
                Ok(McpCredentialResolution::ReauthenticationRequired(
                    reauth_payload(key, audience, *reason),
                ))
            }
            Some(StubCredentialOutcome::Denied(reason)) => Ok(McpCredentialResolution::Denied(
                denial_payload(key, *reason),
            )),
            Some(StubCredentialOutcome::Unavailable) => Err(GatewayError::McpServerUnavailable),
            None => Ok(McpCredentialResolution::ReauthenticationRequired(
                reauth_payload(
                    key,
                    audience,
                    super::model::McpReauthenticationReason::NotConnected,
                ),
            )),
        }
    }

    async fn revoke(&self, key: &McpCredentialKey) -> Result<McpRevocation> {
        let removed = self
            .outcomes
            .lock()
            .map(|mut guard| guard.remove(key.mcp_server_id.as_str()).is_some())
            .unwrap_or(false);
        if let Ok(mut guard) = self.revoked.lock() {
            guard.push(key.mcp_server_id.as_str().to_string());
        }
        if let Ok(mut guard) = self.statuses.lock() {
            guard.retain(|status| status.mcp_server_id != key.mcp_server_id);
        }
        Ok(McpRevocation {
            credentials_revoked: usize::from(removed),
        })
    }

    async fn revocable_for_server(
        &self,
        tenant: TenantId,
        mcp_server_id: &McpServerId,
    ) -> Result<Vec<McpRevocableCredential>> {
        if let Some(detail) = self.purge_failure.lock().ok().and_then(|guard| *guard) {
            return Err(GatewayError::Internal(anyhow::anyhow!(detail)));
        }
        Ok(self
            .stored
            .lock()
            .map(|guard| {
                guard
                    .get(&(tenant, mcp_server_id.as_str().to_string()))
                    .cloned()
                    .unwrap_or_default()
            })
            .unwrap_or_default())
    }

    async fn purge_server(
        &self,
        tenant: TenantId,
        mcp_server_id: &McpServerId,
    ) -> Result<McpServerCredentialPurge> {
        if let Some(detail) = self.purge_failure.lock().ok().and_then(|guard| *guard) {
            return Err(GatewayError::Internal(anyhow::anyhow!(detail)));
        }
        if let Ok(mut guard) = self.purged_servers.lock() {
            guard.push((tenant, mcp_server_id.as_str().to_string()));
        }
        let removed = self
            .stored
            .lock()
            .map(|mut guard| {
                guard
                    .remove(&(tenant, mcp_server_id.as_str().to_string()))
                    .unwrap_or_default()
            })
            .unwrap_or_default();
        if let Ok(mut guard) = self.statuses.lock() {
            guard.retain(|status| status.mcp_server_id.as_str() != mcp_server_id.as_str());
        }
        let principals: std::collections::BTreeSet<_> =
            removed.iter().map(|credential| credential.user).collect();
        Ok(McpServerCredentialPurge {
            credentials_purged: removed.len(),
            principals_affected: principals.len(),
        })
    }

    async fn list_for_user(
        &self,
        _tenant: TenantId,
        _user: UserId,
    ) -> Result<Vec<McpCredentialStatus>> {
        Ok(self
            .statuses
            .lock()
            .map(|guard| guard.clone())
            .unwrap_or_default())
    }
}
