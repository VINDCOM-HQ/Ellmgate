use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use chrono::{DateTime, Duration, Utc};
use secrecy::SecretString;
use tracing::warn;

use crate::crypto::RootKek;
use crate::db::Db;
use crate::error::{GatewayError, Result};
use crate::ids::{TenantId, UserId};

use super::identity::{
    McpAudienceBinding, McpCredentialKey, McpCredentialPurpose, McpCredentialSlot, McpIssuer,
    McpResourceAudience, McpServerId,
};
use super::model::{
    McpAccessToken, McpCredentialDenial, McpCredentialDenialReason, McpCredentialResolution,
    McpCredentialState, McpCredentialStatus, McpReauthentication, McpReauthenticationReason,
    McpRevocableCredential, McpRevocation, McpServerCredentialPurge, McpTokenType,
    NewMcpCredential,
};
use super::refresh::{McpRefreshOutcome, McpRefreshRequest, McpTokenRefresher};
use super::store::{self, McpCredentialRow, McpCredentialSummaryRow, SlotOpenFailure};

pub const ACCESS_TOKEN_REFRESH_SKEW_SECONDS: i64 = 60;
const REFRESH_LOCK_PRUNE_THRESHOLD: usize = 256;

struct PendingRefresh {
    issuer: McpIssuer,
    refresh_token: SecretString,
    refresh_token_expires_at: Option<DateTime<Utc>>,
    rotation_generation: i64,
    scope: Option<String>,
}

enum Classification {
    Resolved(Box<McpCredentialResolution>),
    NeedsRefresh(Box<PendingRefresh>),
}

pub struct McpCredentialVault {
    db: Db,
    kek: Arc<RootKek>,
    refresher: Arc<dyn McpTokenRefresher>,
    refresh_locks: RefreshLocks,
}

impl McpCredentialVault {
    #[must_use]
    pub fn new(db: Db, kek: Arc<RootKek>, refresher: Arc<dyn McpTokenRefresher>) -> Self {
        Self {
            db,
            kek,
            refresher,
            refresh_locks: Mutex::new(HashMap::new()),
        }
    }

    pub async fn store(
        &self,
        key: &McpCredentialKey,
        credential: NewMcpCredential,
    ) -> Result<McpCredentialStatus> {
        let mut scoped = self.db.scope_raw(key.tenant, key.user).await?;
        store::connect(&mut scoped, &self.kek, key, &credential).await?;
        scoped.commit().await?;
        self.status(key).await?.ok_or_else(|| {
            GatewayError::Internal(anyhow::anyhow!("stored mcp credential vanished"))
        })
    }

    pub async fn resolve(
        &self,
        key: &McpCredentialKey,
        audience: &McpResourceAudience,
        server_name: &str,
    ) -> Result<McpCredentialResolution> {
        let row = self.load(key).await?;
        match self.classify(row, key, audience) {
            Classification::Resolved(resolution) => Ok(*resolution),
            Classification::NeedsRefresh(_) => {
                self.refresh_under_single_flight(key, audience, server_name)
                    .await
            }
        }
    }

    pub async fn revoke(&self, key: &McpCredentialKey) -> Result<McpRevocation> {
        let mut scoped = self.db.scope_raw(key.tenant, key.user).await?;
        let revoked = store::revoke(&mut scoped, key).await?;
        scoped.commit().await?;
        Ok(McpRevocation {
            credentials_revoked: revoked,
        })
    }

    pub async fn revoke_all_for_user(
        &self,
        tenant: TenantId,
        user: UserId,
    ) -> Result<McpRevocation> {
        let mut scoped = self.db.scope_raw(tenant, user).await?;
        let revoked = store::revoke_all_for_user(&mut scoped, tenant, user).await?;
        scoped.commit().await?;
        Ok(McpRevocation {
            credentials_revoked: revoked,
        })
    }

    pub async fn revocable_for_server(
        &self,
        tenant: TenantId,
        mcp_server_id: &McpServerId,
    ) -> Result<Vec<McpRevocableCredential>> {
        let mut scoped = self
            .db
            .scope_mcp_server_purge(tenant, mcp_server_id.as_str())
            .await?;
        let rows = store::list_for_server(&mut scoped, tenant, mcp_server_id).await?;
        scoped.commit().await?;
        Ok(rows
            .into_iter()
            .filter_map(|row| self.open_revocable(tenant, mcp_server_id, row))
            .filter(McpRevocableCredential::holds_material)
            .collect())
    }

    pub async fn purge_server(
        &self,
        tenant: TenantId,
        mcp_server_id: &McpServerId,
    ) -> Result<McpServerCredentialPurge> {
        let mut scoped = self
            .db
            .scope_mcp_server_purge(tenant, mcp_server_id.as_str())
            .await?;
        let purged = store::purge_server(&mut scoped, tenant, mcp_server_id).await?;
        scoped.commit().await?;
        let principals: std::collections::BTreeSet<_> = purged.iter().copied().collect();
        Ok(McpServerCredentialPurge {
            credentials_purged: purged.len(),
            principals_affected: principals.len(),
        })
    }

    fn open_revocable(
        &self,
        tenant: TenantId,
        mcp_server_id: &McpServerId,
        row: store::McpServerCredentialRow,
    ) -> Option<McpRevocableCredential> {
        let user = UserId::new(row.user_id);
        let purpose = McpCredentialPurpose::parse(&row.purpose).ok()?;
        let audience = McpResourceAudience::canonicalise(&row.audience).ok()?;
        let issuer = match row.issuer.as_deref().map(McpIssuer::canonicalise) {
            None => None,
            Some(Ok(issuer)) => Some(issuer),
            Some(Err(_)) => return None,
        };
        let audience_binding = McpAudienceBinding::parse(&row.audience_binding).ok()?;
        let key = McpCredentialKey::new(tenant, user, mcp_server_id.clone(), purpose);

        let open = |slot, ciphertext: Option<&Vec<u8>>, nonce: Option<&Vec<u8>>| {
            let (ciphertext, nonce) = ciphertext.zip(nonce)?;
            store::open_slot(
                &self.kek,
                &key,
                store::SlotBinding {
                    audience: &audience,
                    issuer: issuer.as_ref(),
                    audience_binding,
                    slot,
                    rotation_generation: row.rotation_generation,
                },
                ciphertext,
                nonce,
            )
            .ok()
        };

        let access_token = open(
            McpCredentialSlot::Access,
            row.access_token_ct.as_ref(),
            row.access_token_nonce.as_ref(),
        );
        let refresh_token = open(
            McpCredentialSlot::Refresh,
            row.refresh_token_ct.as_ref(),
            row.refresh_token_nonce.as_ref(),
        );

        Some(McpRevocableCredential {
            user,
            issuer,
            access_token,
            refresh_token,
        })
    }

    pub async fn status(&self, key: &McpCredentialKey) -> Result<Option<McpCredentialStatus>> {
        let statuses = self.list_for_user(key.tenant, key.user).await?;
        Ok(statuses.into_iter().find(|status| {
            status.mcp_server_id == key.mcp_server_id && status.purpose == key.purpose
        }))
    }

    pub async fn list_for_user(
        &self,
        tenant: TenantId,
        user: UserId,
    ) -> Result<Vec<McpCredentialStatus>> {
        let mut scoped = self.db.scope_raw(tenant, user).await?;
        let rows = store::list_for_user(&mut scoped, tenant, user).await?;
        scoped.commit().await?;
        let now = Utc::now();
        rows.into_iter()
            .map(|row| summary_to_status(row, now))
            .collect()
    }

    async fn load(&self, key: &McpCredentialKey) -> Result<Option<McpCredentialRow>> {
        let mut scoped = self.db.scope_raw(key.tenant, key.user).await?;
        let row = store::fetch(&mut scoped, key).await?;
        scoped.commit().await?;
        Ok(row)
    }

    fn classify(
        &self,
        row: Option<McpCredentialRow>,
        key: &McpCredentialKey,
        audience: &McpResourceAudience,
    ) -> Classification {
        let Some(row) = row else {
            return resolved(reauthentication(
                key,
                audience,
                McpReauthenticationReason::NotConnected,
            ));
        };

        if row.revoked_at.is_some() {
            return resolved(reauthentication(
                key,
                audience,
                McpReauthenticationReason::Revoked,
            ));
        }

        if row.audience != audience.as_str() {
            warn!(
                mcp_server_id = key.mcp_server_id.as_str(),
                purpose = key.purpose.as_str(),
                "mcp credential resolution refused: stored audience does not match the \
                 server this call targets"
            );
            return resolved(denial(key, McpCredentialDenialReason::AudienceMismatch));
        }

        let Ok(token_type) = McpTokenType::parse(&row.token_type) else {
            return resolved(denial(key, McpCredentialDenialReason::CorruptRecord));
        };

        let issuer = match row.issuer.as_deref().map(McpIssuer::canonicalise) {
            None => None,
            Some(Ok(issuer)) => Some(issuer),
            Some(Err(_)) => {
                return resolved(denial(key, McpCredentialDenialReason::CorruptRecord));
            }
        };

        let Ok(audience_binding) = McpAudienceBinding::parse(&row.audience_binding) else {
            return resolved(denial(key, McpCredentialDenialReason::CorruptRecord));
        };

        let (Some(access_ct), Some(access_nonce)) = (
            row.access_token_ct.as_ref(),
            row.access_token_nonce.as_ref(),
        ) else {
            return resolved(reauthentication(
                key,
                audience,
                McpReauthenticationReason::NotConnected,
            ));
        };

        let now = Utc::now();
        if !access_needs_refresh(row.access_token_expires_at, now) {
            return match store::open_slot(
                &self.kek,
                key,
                store::SlotBinding {
                    audience,
                    issuer: issuer.as_ref(),
                    audience_binding,
                    slot: McpCredentialSlot::Access,
                    rotation_generation: row.rotation_generation,
                },
                access_ct,
                access_nonce,
            ) {
                Ok(token) => resolved(McpCredentialResolution::Authorized(McpAccessToken::new(
                    token,
                    token_type,
                    audience.clone(),
                    row.access_token_expires_at,
                    row.scope.clone(),
                    row.rotation_generation,
                ))),
                Err(failure) => resolved(denial(key, open_failure_reason(&failure, key))),
            };
        }

        let (Some(refresh_ct), Some(refresh_nonce)) = (
            row.refresh_token_ct.as_ref(),
            row.refresh_token_nonce.as_ref(),
        ) else {
            return resolved(reauthentication(
                key,
                audience,
                McpReauthenticationReason::RefreshUnavailable,
            ));
        };

        if row
            .refresh_token_expires_at
            .is_some_and(|expiry| expiry <= now)
        {
            return resolved(reauthentication(
                key,
                audience,
                McpReauthenticationReason::RefreshExpired,
            ));
        }

        let Some(bound_issuer) = issuer.clone() else {
            return resolved(reauthentication(
                key,
                audience,
                McpReauthenticationReason::RefreshUnavailable,
            ));
        };

        match store::open_slot(
            &self.kek,
            key,
            store::SlotBinding {
                audience,
                issuer: issuer.as_ref(),
                audience_binding,
                slot: McpCredentialSlot::Refresh,
                rotation_generation: row.rotation_generation,
            },
            refresh_ct,
            refresh_nonce,
        ) {
            Ok(refresh_token) => Classification::NeedsRefresh(Box::new(PendingRefresh {
                issuer: bound_issuer,
                refresh_token,
                refresh_token_expires_at: row.refresh_token_expires_at,
                rotation_generation: row.rotation_generation,
                scope: row.scope.clone(),
            })),
            Err(failure) => resolved(denial(key, open_failure_reason(&failure, key))),
        }
    }

    async fn refresh_under_single_flight(
        &self,
        key: &McpCredentialKey,
        audience: &McpResourceAudience,
        server_name: &str,
    ) -> Result<McpCredentialResolution> {
        let lock = self.refresh_lock_for(key);
        let _guard = lock.lock_owned().await;

        let row = self.load(key).await?;
        let pending = match self.classify(row, key, audience) {
            Classification::Resolved(resolution) => return Ok(*resolution),
            Classification::NeedsRefresh(pending) => pending,
        };

        let outcome = self
            .refresher
            .refresh(McpRefreshRequest {
                tenant: key.tenant,
                mcp_server_id: key.mcp_server_id.clone(),
                server_name: server_name.to_string(),
                purpose: key.purpose.clone(),
                audience: audience.clone(),
                issuer: pending.issuer,
                scope: pending.scope.clone(),
                refresh_token: pending.refresh_token,
                refresh_token_expires_at: pending.refresh_token_expires_at,
            })
            .await;

        match outcome {
            Ok(McpRefreshOutcome::Rotated(credential)) => {
                self.apply_rotation(key, audience, credential, pending.rotation_generation)
                    .await
            }
            Ok(McpRefreshOutcome::PermanentlyRejected) => {
                let mut scoped = self.db.scope_raw(key.tenant, key.user).await?;
                store::revoke(&mut scoped, key).await?;
                scoped.commit().await?;
                warn!(
                    mcp_server_id = key.mcp_server_id.as_str(),
                    purpose = key.purpose.as_str(),
                    "mcp credential permanently rejected at refresh; stored material cleared"
                );
                Ok(McpCredentialResolution::ReauthenticationRequired(
                    reauth_payload(key, audience, McpReauthenticationReason::RefreshRejected),
                ))
            }
            Err(error) => {
                warn!(
                    error = %error,
                    mcp_server_id = key.mcp_server_id.as_str(),
                    purpose = key.purpose.as_str(),
                    "mcp credential refresh failed"
                );
                Err(GatewayError::McpServerUnavailable)
            }
        }
    }

    async fn apply_rotation(
        &self,
        key: &McpCredentialKey,
        audience: &McpResourceAudience,
        credential: NewMcpCredential,
        expected_generation: i64,
    ) -> Result<McpCredentialResolution> {
        if !credential.audience.matches(audience) {
            warn!(
                mcp_server_id = key.mcp_server_id.as_str(),
                purpose = key.purpose.as_str(),
                "mcp credential refresh returned a token bound to a different resource"
            );
            return Ok(McpCredentialResolution::Denied(denial_payload(
                key,
                McpCredentialDenialReason::AudienceMismatch,
            )));
        }

        let mut scoped = self.db.scope_raw(key.tenant, key.user).await?;
        let rotated = store::rotate(
            &mut scoped,
            &self.kek,
            key,
            &credential,
            expected_generation,
        )
        .await?;
        scoped.commit().await?;

        let Some(generation) = rotated else {
            let row = self.load(key).await?;
            return match self.classify(row, key, audience) {
                Classification::Resolved(resolution) => Ok(*resolution),
                Classification::NeedsRefresh(_) => Err(GatewayError::McpServerUnavailable),
            };
        };

        Ok(McpCredentialResolution::Authorized(McpAccessToken::new(
            credential.access_token,
            credential.token_type,
            credential.audience,
            credential.access_token_expires_at,
            credential.scope,
            generation,
        )))
    }

    fn refresh_lock_for(&self, key: &McpCredentialKey) -> Arc<tokio::sync::Mutex<()>> {
        refresh_lock_in(&self.refresh_locks, key)
    }
}

type RefreshLocks = Mutex<HashMap<McpCredentialKey, Arc<tokio::sync::Mutex<()>>>>;

fn refresh_lock_in(locks: &RefreshLocks, key: &McpCredentialKey) -> Arc<tokio::sync::Mutex<()>> {
    let mut locks = locks
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if locks.len() > REFRESH_LOCK_PRUNE_THRESHOLD {
        locks.retain(|_, lock| Arc::strong_count(lock) > 1);
    }
    Arc::clone(
        locks
            .entry(key.clone())
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(()))),
    )
}

#[async_trait]
pub trait McpPerUserCredentials: Send + Sync {
    async fn resolve(
        &self,
        key: &McpCredentialKey,
        audience: &McpResourceAudience,
        server_name: &str,
    ) -> Result<McpCredentialResolution>;

    async fn revoke(&self, key: &McpCredentialKey) -> Result<McpRevocation>;

    async fn revocable_for_server(
        &self,
        tenant: TenantId,
        mcp_server_id: &McpServerId,
    ) -> Result<Vec<McpRevocableCredential>>;

    async fn purge_server(
        &self,
        tenant: TenantId,
        mcp_server_id: &McpServerId,
    ) -> Result<McpServerCredentialPurge>;

    async fn list_for_user(
        &self,
        tenant: TenantId,
        user: UserId,
    ) -> Result<Vec<McpCredentialStatus>>;
}

#[async_trait]
impl McpPerUserCredentials for McpCredentialVault {
    async fn resolve(
        &self,
        key: &McpCredentialKey,
        audience: &McpResourceAudience,
        server_name: &str,
    ) -> Result<McpCredentialResolution> {
        Self::resolve(self, key, audience, server_name).await
    }

    async fn revoke(&self, key: &McpCredentialKey) -> Result<McpRevocation> {
        Self::revoke(self, key).await
    }

    async fn revocable_for_server(
        &self,
        tenant: TenantId,
        mcp_server_id: &McpServerId,
    ) -> Result<Vec<McpRevocableCredential>> {
        Self::revocable_for_server(self, tenant, mcp_server_id).await
    }

    async fn purge_server(
        &self,
        tenant: TenantId,
        mcp_server_id: &McpServerId,
    ) -> Result<McpServerCredentialPurge> {
        Self::purge_server(self, tenant, mcp_server_id).await
    }

    async fn list_for_user(
        &self,
        tenant: TenantId,
        user: UserId,
    ) -> Result<Vec<McpCredentialStatus>> {
        Self::list_for_user(self, tenant, user).await
    }
}

fn access_needs_refresh(expires_at: Option<DateTime<Utc>>, now: DateTime<Utc>) -> bool {
    expires_at
        .is_some_and(|expiry| expiry <= now + Duration::seconds(ACCESS_TOKEN_REFRESH_SKEW_SECONDS))
}

fn resolved(resolution: McpCredentialResolution) -> Classification {
    Classification::Resolved(Box::new(resolution))
}

pub(super) fn reauth_payload(
    key: &McpCredentialKey,
    audience: &McpResourceAudience,
    reason: McpReauthenticationReason,
) -> McpReauthentication {
    McpReauthentication {
        mcp_server_id: key.mcp_server_id.clone(),
        purpose: key.purpose.clone(),
        audience: audience.clone(),
        reason,
    }
}

fn reauthentication(
    key: &McpCredentialKey,
    audience: &McpResourceAudience,
    reason: McpReauthenticationReason,
) -> McpCredentialResolution {
    McpCredentialResolution::ReauthenticationRequired(reauth_payload(key, audience, reason))
}

pub(super) fn denial_payload(
    key: &McpCredentialKey,
    reason: McpCredentialDenialReason,
) -> McpCredentialDenial {
    McpCredentialDenial {
        mcp_server_id: key.mcp_server_id.clone(),
        purpose: key.purpose.clone(),
        reason,
    }
}

fn denial(key: &McpCredentialKey, reason: McpCredentialDenialReason) -> McpCredentialResolution {
    McpCredentialResolution::Denied(denial_payload(key, reason))
}

fn open_failure_reason(
    failure: &SlotOpenFailure,
    key: &McpCredentialKey,
) -> McpCredentialDenialReason {
    match failure {
        SlotOpenFailure::Unauthenticated => {
            warn!(
                mcp_server_id = key.mcp_server_id.as_str(),
                purpose = key.purpose.as_str(),
                "mcp credential ciphertext failed authentication for its own identity tuple"
            );
            McpCredentialDenialReason::CiphertextUnauthenticated
        }
        SlotOpenFailure::Malformed => McpCredentialDenialReason::CorruptRecord,
    }
}

fn summary_to_status(
    row: McpCredentialSummaryRow,
    now: DateTime<Utc>,
) -> Result<McpCredentialStatus> {
    let mcp_server_id = McpServerId::parse(&row.mcp_server_id)
        .map_err(|_| GatewayError::Internal(anyhow::anyhow!("stored mcp server id is invalid")))?;
    let purpose = McpCredentialPurpose::parse(&row.purpose)
        .map_err(|_| GatewayError::Internal(anyhow::anyhow!("stored mcp purpose is invalid")))?;
    let audience = McpResourceAudience::canonicalise(&row.audience)
        .map_err(|_| GatewayError::Internal(anyhow::anyhow!("stored mcp audience is invalid")))?;
    let issuer = row
        .issuer
        .as_deref()
        .map(McpIssuer::canonicalise)
        .transpose()
        .map_err(|_| GatewayError::Internal(anyhow::anyhow!("stored mcp issuer is invalid")))?;
    let audience_binding = McpAudienceBinding::parse(&row.audience_binding).map_err(|_| {
        GatewayError::Internal(anyhow::anyhow!("stored mcp audience binding is invalid"))
    })?;
    let token_type = McpTokenType::parse(&row.token_type)
        .map_err(|_| GatewayError::Internal(anyhow::anyhow!("stored mcp token type is invalid")))?;

    let refreshable = row.has_refresh_token
        && row
            .refresh_token_expires_at
            .is_none_or(|expiry| expiry > now);
    let access_usable =
        row.has_access_token && !access_needs_refresh(row.access_token_expires_at, now);

    let state = if row.revoked_at.is_some() {
        McpCredentialState::Revoked
    } else if access_usable || refreshable {
        McpCredentialState::Active
    } else {
        McpCredentialState::ReauthenticationRequired
    };

    Ok(McpCredentialStatus {
        mcp_server_id,
        purpose,
        audience,
        issuer,
        audience_binding,
        state,
        token_type,
        scope: row.scope,
        access_token_expires_at: row.access_token_expires_at,
        refreshable,
        rotation_generation: row.rotation_generation,
        connected_at: row.created_at,
        updated_at: row.updated_at,
        revoked_at: row.revoked_at,
    })
}

#[cfg(test)]
#[path = "vault_tests.rs"]
mod tests;
