use std::collections::HashMap;
use std::fmt;

use async_trait::async_trait;
use chrono::{DateTime, Duration, Utc};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;
use thiserror::Error;
use tokio::sync::RwLock;
use uuid::Uuid;

use crate::ids::{TenantId, UserId};

use super::vault::REDACTED;

pub const TRANSACTION_TTL_SECONDS: i64 = 600;
pub const MAX_LIVE_TRANSACTIONS: usize = 20_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
pub enum StoreError {
    #[error("transaction store is at capacity")]
    AtCapacity,
    #[error("transaction store unavailable")]
    Unavailable,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TransactionStatus {
    Initiated,
    Launched,
    Completed,
    Failed,
}

impl TransactionStatus {
    #[must_use]
    pub const fn to_wire(self) -> ellmgate_gateway_api::mcp::AuthorizationStatus {
        match self {
            Self::Initiated => ellmgate_gateway_api::mcp::AuthorizationStatus::Initiated,
            Self::Launched => ellmgate_gateway_api::mcp::AuthorizationStatus::Launched,
            Self::Completed => ellmgate_gateway_api::mcp::AuthorizationStatus::Completed,
            Self::Failed => ellmgate_gateway_api::mcp::AuthorizationStatus::Failed,
        }
    }

    #[must_use]
    pub const fn as_wire(self) -> &'static str {
        match self {
            Self::Initiated => "initiated",
            Self::Launched => "launched",
            Self::Completed => "completed",
            Self::Failed => "failed",
        }
    }

    #[must_use]
    pub fn from_wire(value: &str) -> Option<Self> {
        match value {
            "initiated" => Some(Self::Initiated),
            "launched" => Some(Self::Launched),
            "completed" => Some(Self::Completed),
            "failed" => Some(Self::Failed),
            _ => None,
        }
    }

    #[must_use]
    pub const fn is_terminal(self) -> bool {
        matches!(self, Self::Completed | Self::Failed)
    }
}

#[derive(Clone)]
pub struct AuthorizationTransaction {
    pub id: Uuid,
    pub tenant_id: TenantId,
    pub user_id: UserId,
    pub server_name: String,
    pub mcp_server_id: Option<String>,
    pub resource: String,
    pub issuer: String,
    pub client_id: String,
    pub client_secret: Option<secrecy::SecretString>,
    pub token_endpoint_auth_method: String,
    pub authorization_endpoint: String,
    pub token_endpoint: String,
    pub redirect_uri: String,
    pub scopes: Vec<String>,
    pub issuer_parameter_supported: bool,
    pub status: TransactionStatus,
    pub created_at: DateTime<Utc>,
    pub expires_at: DateTime<Utc>,
    state: String,
    code_verifier: String,
    launch_token_digest: [u8; 32],
}

impl fmt::Debug for AuthorizationTransaction {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("AuthorizationTransaction")
            .field("id", &self.id)
            .field("tenant_id", &self.tenant_id)
            .field("user_id", &self.user_id)
            .field("server_name", &self.server_name)
            .field("issuer", &self.issuer)
            .field("resource", &self.resource)
            .field("client_id", &self.client_id)
            .field(
                "client_secret",
                &self.client_secret.as_ref().map(|_| REDACTED),
            )
            .field("status", &self.status)
            .field("expires_at", &self.expires_at)
            .field("state", &REDACTED)
            .field("code_verifier", &REDACTED)
            .field("launch_token", &REDACTED)
            .finish()
    }
}

pub struct NewTransaction {
    pub tenant_id: TenantId,
    pub user_id: UserId,
    pub server_name: String,
    pub mcp_server_id: Option<String>,
    pub resource: String,
    pub issuer: String,
    pub client_id: String,
    pub client_secret: Option<secrecy::SecretString>,
    pub token_endpoint_auth_method: String,
    pub authorization_endpoint: String,
    pub token_endpoint: String,
    pub redirect_uri: String,
    pub scopes: Vec<String>,
    pub issuer_parameter_supported: bool,
    pub state: String,
    pub code_verifier: String,
    pub launch_token: String,
}

pub(super) struct RestoredTransaction {
    pub id: Uuid,
    pub tenant_id: TenantId,
    pub user_id: UserId,
    pub server_name: String,
    pub mcp_server_id: Option<String>,
    pub resource: String,
    pub issuer: String,
    pub client_id: String,
    pub client_secret: Option<secrecy::SecretString>,
    pub token_endpoint_auth_method: String,
    pub authorization_endpoint: String,
    pub token_endpoint: String,
    pub redirect_uri: String,
    pub scopes: Vec<String>,
    pub issuer_parameter_supported: bool,
    pub status: TransactionStatus,
    pub created_at: DateTime<Utc>,
    pub expires_at: DateTime<Utc>,
    pub state: String,
    pub code_verifier: String,
    pub launch_token_digest: [u8; 32],
}

impl AuthorizationTransaction {
    #[must_use]
    pub fn new(input: NewTransaction) -> Self {
        let created_at = Utc::now();
        Self {
            id: Uuid::new_v4(),
            tenant_id: input.tenant_id,
            user_id: input.user_id,
            server_name: input.server_name,
            mcp_server_id: input.mcp_server_id,
            resource: input.resource,
            issuer: input.issuer,
            client_id: input.client_id,
            client_secret: input.client_secret,
            token_endpoint_auth_method: input.token_endpoint_auth_method,
            authorization_endpoint: input.authorization_endpoint,
            token_endpoint: input.token_endpoint,
            redirect_uri: input.redirect_uri,
            scopes: input.scopes,
            issuer_parameter_supported: input.issuer_parameter_supported,
            status: TransactionStatus::Initiated,
            created_at,
            expires_at: created_at + Duration::seconds(TRANSACTION_TTL_SECONDS),
            state: input.state,
            code_verifier: input.code_verifier,
            launch_token_digest: digest(&input.launch_token),
        }
    }

    pub(super) fn restore(input: RestoredTransaction) -> Self {
        Self {
            id: input.id,
            tenant_id: input.tenant_id,
            user_id: input.user_id,
            server_name: input.server_name,
            mcp_server_id: input.mcp_server_id,
            resource: input.resource,
            issuer: input.issuer,
            client_id: input.client_id,
            client_secret: input.client_secret,
            token_endpoint_auth_method: input.token_endpoint_auth_method,
            authorization_endpoint: input.authorization_endpoint,
            token_endpoint: input.token_endpoint,
            redirect_uri: input.redirect_uri,
            scopes: input.scopes,
            issuer_parameter_supported: input.issuer_parameter_supported,
            status: input.status,
            created_at: input.created_at,
            expires_at: input.expires_at,
            state: input.state,
            code_verifier: input.code_verifier,
            launch_token_digest: input.launch_token_digest,
        }
    }

    pub(super) fn state(&self) -> &str {
        &self.state
    }

    pub(super) fn code_verifier(&self) -> &str {
        &self.code_verifier
    }

    pub(super) const fn launch_token_digest(&self) -> &[u8; 32] {
        &self.launch_token_digest
    }

    #[must_use]
    pub fn is_expired(&self, now: DateTime<Utc>) -> bool {
        self.expires_at <= now
    }

    #[cfg(any(test, feature = "testing"))]
    #[must_use]
    pub fn state_for_test(&self) -> String {
        self.state.clone()
    }

    #[cfg(any(test, feature = "testing"))]
    #[must_use]
    pub fn code_verifier_for_test(&self) -> String {
        self.code_verifier.clone()
    }
}

#[must_use]
pub fn digest(value: &str) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(value.as_bytes());
    hasher.finalize().into()
}

#[async_trait]
pub trait TransactionStore: Send + Sync {
    async fn insert(&self, transaction: AuthorizationTransaction) -> Result<(), StoreError>;

    async fn consume_launch(
        &self,
        authorization_id: Uuid,
        launch_token: &str,
    ) -> Result<Option<AuthorizationTransaction>, StoreError>;

    async fn consume_state(
        &self,
        state: &str,
    ) -> Result<Option<AuthorizationTransaction>, StoreError>;

    async fn status(
        &self,
        tenant: TenantId,
        user: UserId,
        authorization_id: Uuid,
    ) -> Result<Option<TransactionStatus>, StoreError>;

    async fn finish(
        &self,
        authorization_id: Uuid,
        status: TransactionStatus,
    ) -> Result<(), StoreError>;

    #[cfg(any(test, feature = "testing"))]
    async fn expire_all_for_test(&self);

    #[cfg(any(test, feature = "testing"))]
    async fn debug_snapshot_for_test(
        &self,
        authorization_id: Uuid,
    ) -> Option<AuthorizationTransaction>;
}

#[derive(Default)]
struct StoreInner {
    by_id: HashMap<Uuid, AuthorizationTransaction>,
    state_index: HashMap<[u8; 32], Uuid>,
}

pub struct InMemoryTransactionStore {
    inner: RwLock<StoreInner>,
}

impl Default for InMemoryTransactionStore {
    fn default() -> Self {
        Self::new()
    }
}

impl InMemoryTransactionStore {
    #[must_use]
    pub fn new() -> Self {
        Self {
            inner: RwLock::new(StoreInner::default()),
        }
    }
}

fn prune(inner: &mut StoreInner, now: DateTime<Utc>) {
    let expired: Vec<Uuid> = inner
        .by_id
        .iter()
        .filter(|(_, txn)| txn.is_expired(now))
        .map(|(id, _)| *id)
        .collect();
    for id in expired {
        if let Some(txn) = inner.by_id.remove(&id) {
            inner.state_index.remove(&digest(txn.state()));
        }
    }
}

#[async_trait]
impl TransactionStore for InMemoryTransactionStore {
    async fn insert(&self, transaction: AuthorizationTransaction) -> Result<(), StoreError> {
        let mut inner = self.inner.write().await;
        prune(&mut inner, Utc::now());
        if inner.by_id.len() >= MAX_LIVE_TRANSACTIONS {
            return Err(StoreError::AtCapacity);
        }
        inner
            .state_index
            .insert(digest(transaction.state()), transaction.id);
        inner.by_id.insert(transaction.id, transaction);
        Ok(())
    }

    async fn consume_launch(
        &self,
        authorization_id: Uuid,
        launch_token: &str,
    ) -> Result<Option<AuthorizationTransaction>, StoreError> {
        let now = Utc::now();
        let mut inner = self.inner.write().await;
        prune(&mut inner, now);
        let Some(transaction) = inner.by_id.get_mut(&authorization_id) else {
            return Ok(None);
        };
        if transaction.status != TransactionStatus::Initiated || transaction.is_expired(now) {
            return Ok(None);
        }
        let presented = digest(launch_token);
        if presented
            .ct_eq(&transaction.launch_token_digest)
            .unwrap_u8()
            != 1
        {
            return Ok(None);
        }
        transaction.status = TransactionStatus::Launched;
        Ok(Some(transaction.clone()))
    }

    async fn consume_state(
        &self,
        state: &str,
    ) -> Result<Option<AuthorizationTransaction>, StoreError> {
        let now = Utc::now();
        let mut inner = self.inner.write().await;
        prune(&mut inner, now);
        let Some(id) = inner.state_index.remove(&digest(state)) else {
            return Ok(None);
        };
        let Some(transaction) = inner.by_id.get(&id) else {
            return Ok(None);
        };
        if transaction.is_expired(now) {
            return Ok(None);
        }
        Ok(Some(transaction.clone()))
    }

    async fn status(
        &self,
        tenant: TenantId,
        user: UserId,
        authorization_id: Uuid,
    ) -> Result<Option<TransactionStatus>, StoreError> {
        let inner = self.inner.read().await;
        Ok(inner
            .by_id
            .get(&authorization_id)
            .filter(|txn| txn.tenant_id == tenant && txn.user_id == user)
            .map(|txn| txn.status))
    }

    async fn finish(
        &self,
        authorization_id: Uuid,
        status: TransactionStatus,
    ) -> Result<(), StoreError> {
        if !status.is_terminal() {
            return Ok(());
        }
        let mut inner = self.inner.write().await;
        if let Some(transaction) = inner.by_id.get_mut(&authorization_id) {
            if transaction.status.is_terminal() {
                return Ok(());
            }
            transaction.status = status;
            let state_digest = digest(transaction.state());
            inner.state_index.remove(&state_digest);
        }
        Ok(())
    }

    #[cfg(any(test, feature = "testing"))]
    async fn expire_all_for_test(&self) {
        let mut inner = self.inner.write().await;
        let past = Utc::now() - Duration::seconds(1);
        for transaction in inner.by_id.values_mut() {
            transaction.expires_at = past;
        }
    }

    #[cfg(any(test, feature = "testing"))]
    async fn debug_snapshot_for_test(
        &self,
        authorization_id: Uuid,
    ) -> Option<AuthorizationTransaction> {
        self.inner
            .read()
            .await
            .by_id
            .get(&authorization_id)
            .cloned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(tenant: TenantId, user: UserId) -> AuthorizationTransaction {
        AuthorizationTransaction::new(NewTransaction {
            tenant_id: tenant,
            user_id: user,
            server_name: "jira".to_string(),
            mcp_server_id: None,
            resource: "https://mcp.example.com/mcp".to_string(),
            issuer: "https://mcp.example.com".to_string(),
            client_id: "client".to_string(),
            client_secret: None,
            token_endpoint_auth_method: "none".to_string(),
            authorization_endpoint: "https://mcp.example.com/authorize".to_string(),
            token_endpoint: "https://mcp.example.com/token".to_string(),
            redirect_uri: "https://gw.example.com/mcp/oauth/callback".to_string(),
            scopes: vec![],
            issuer_parameter_supported: false,
            state: "state-value".to_string(),
            code_verifier: "verifier-value".to_string(),
            launch_token: "launch-value".to_string(),
        })
    }

    #[tokio::test]
    async fn state_index_is_consumed_exactly_once() {
        let store = InMemoryTransactionStore::new();
        let tenant = TenantId::new(Uuid::new_v4());
        let user = UserId::new(Uuid::new_v4());
        store.insert(sample(tenant, user)).await.unwrap();

        assert!(store.consume_state("state-value").await.unwrap().is_some());
        assert!(store.consume_state("state-value").await.unwrap().is_none());
    }

    #[tokio::test]
    async fn finishing_a_transaction_removes_its_state_index_entry() {
        let store = InMemoryTransactionStore::new();
        let tenant = TenantId::new(Uuid::new_v4());
        let user = UserId::new(Uuid::new_v4());
        let transaction = sample(tenant, user);
        let id = transaction.id;
        store.insert(transaction).await.unwrap();

        store.finish(id, TransactionStatus::Failed).await.unwrap();
        assert!(store.consume_state("state-value").await.unwrap().is_none());
        assert_eq!(
            store.status(tenant, user, id).await.unwrap(),
            Some(TransactionStatus::Failed)
        );
    }

    #[tokio::test]
    async fn a_terminal_transaction_cannot_be_re_terminated() {
        let store = InMemoryTransactionStore::new();
        let tenant = TenantId::new(Uuid::new_v4());
        let user = UserId::new(Uuid::new_v4());
        let transaction = sample(tenant, user);
        let id = transaction.id;
        store.insert(transaction).await.unwrap();

        store
            .finish(id, TransactionStatus::Completed)
            .await
            .unwrap();
        store.finish(id, TransactionStatus::Failed).await.unwrap();
        assert_eq!(
            store.status(tenant, user, id).await.unwrap(),
            Some(TransactionStatus::Completed),
            "finish terminates; a terminated transaction is not re-terminable"
        );

        let other = sample(tenant, user);
        let other_id = other.id;
        store.insert(other).await.unwrap();
        store
            .finish(other_id, TransactionStatus::Initiated)
            .await
            .unwrap();
        assert_eq!(
            store.status(tenant, user, other_id).await.unwrap(),
            Some(TransactionStatus::Initiated),
            "a non-terminal status is not a termination and changes nothing"
        );
    }

    #[tokio::test]
    async fn a_launched_transaction_cannot_be_relaunched() {
        let store = InMemoryTransactionStore::new();
        let tenant = TenantId::new(Uuid::new_v4());
        let user = UserId::new(Uuid::new_v4());
        let transaction = sample(tenant, user);
        let id = transaction.id;
        store.insert(transaction).await.unwrap();

        assert!(
            store
                .consume_launch(id, "launch-value")
                .await
                .unwrap()
                .is_some()
        );
        assert!(
            store
                .consume_launch(id, "launch-value")
                .await
                .unwrap()
                .is_none()
        );
    }
}
