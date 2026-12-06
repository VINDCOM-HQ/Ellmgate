use chrono::{DateTime, Utc};
use secrecy::{ExposeSecret, SecretString};
use tracing::warn;

use crate::crypto::{self, RootKek, Sealed};
use crate::db::ScopedDb;
use crate::error::{GatewayError, Result};
use crate::ids::{TenantId, UserId};

use super::aad::McpCredentialAad;
use super::identity::{
    McpAudienceBinding, McpCredentialKey, McpCredentialSlot, McpIssuer, McpResourceAudience,
    McpServerId,
};
use super::model::NewMcpCredential;

const NONCE_LEN: usize = 12;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum SlotOpenFailure {
    Unauthenticated,
    Malformed,
}

#[derive(sqlx::FromRow)]
pub(crate) struct McpCredentialRow {
    pub audience: String,
    pub issuer: Option<String>,
    pub audience_binding: String,
    pub token_type: String,
    pub scope: Option<String>,
    pub access_token_ct: Option<Vec<u8>>,
    pub access_token_nonce: Option<Vec<u8>>,
    pub access_token_expires_at: Option<DateTime<Utc>>,
    pub refresh_token_ct: Option<Vec<u8>>,
    pub refresh_token_nonce: Option<Vec<u8>>,
    pub refresh_token_expires_at: Option<DateTime<Utc>>,
    pub rotation_generation: i64,
    pub revoked_at: Option<DateTime<Utc>>,
}

#[derive(sqlx::FromRow)]
pub(crate) struct McpCredentialSummaryRow {
    pub mcp_server_id: String,
    pub purpose: String,
    pub audience: String,
    pub issuer: Option<String>,
    pub audience_binding: String,
    pub token_type: String,
    pub scope: Option<String>,
    pub has_access_token: bool,
    pub access_token_expires_at: Option<DateTime<Utc>>,
    pub has_refresh_token: bool,
    pub refresh_token_expires_at: Option<DateTime<Utc>>,
    pub rotation_generation: i64,
    pub revoked_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

const SELECT_COLUMNS: &str = "audience, issuer, audience_binding, token_type, scope, \
     access_token_ct, access_token_nonce, access_token_expires_at, \
     refresh_token_ct, refresh_token_nonce, refresh_token_expires_at, \
     rotation_generation, revoked_at";

#[derive(sqlx::FromRow)]
pub(crate) struct McpServerCredentialRow {
    pub user_id: uuid::Uuid,
    pub purpose: String,
    pub audience: String,
    pub issuer: Option<String>,
    pub audience_binding: String,
    pub access_token_ct: Option<Vec<u8>>,
    pub access_token_nonce: Option<Vec<u8>>,
    pub refresh_token_ct: Option<Vec<u8>>,
    pub refresh_token_nonce: Option<Vec<u8>>,
    pub rotation_generation: i64,
}

pub(crate) async fn fetch(
    db: &mut ScopedDb<'_>,
    key: &McpCredentialKey,
) -> Result<Option<McpCredentialRow>> {
    let sql = format!(
        "SELECT {SELECT_COLUMNS} FROM mcp_user_credentials \
         WHERE tenant_id = $1 AND user_id = $2 AND mcp_server_id = $3 AND purpose = $4"
    );
    sqlx::query_as::<_, McpCredentialRow>(&sql)
        .bind(key.tenant.as_uuid())
        .bind(key.user.as_uuid())
        .bind(key.mcp_server_id.as_str())
        .bind(key.purpose.as_str())
        .fetch_optional(db.tx().as_mut())
        .await
        .map_err(|e| {
            warn!(error = %e, "mcp credential fetch failed");
            GatewayError::Internal(anyhow::anyhow!("mcp credential fetch"))
        })
}

pub(crate) async fn list_for_user(
    db: &mut ScopedDb<'_>,
    tenant: TenantId,
    user: UserId,
) -> Result<Vec<McpCredentialSummaryRow>> {
    sqlx::query_as::<_, McpCredentialSummaryRow>(
        r#"
        SELECT mcp_server_id, purpose, audience, issuer, audience_binding, token_type, scope,
               (access_token_ct IS NOT NULL) AS has_access_token,
               access_token_expires_at,
               (refresh_token_ct IS NOT NULL) AS has_refresh_token,
               refresh_token_expires_at,
               rotation_generation, revoked_at, created_at, updated_at
        FROM mcp_user_credentials
        WHERE tenant_id = $1 AND user_id = $2
        ORDER BY mcp_server_id, purpose
        "#,
    )
    .bind(tenant.as_uuid())
    .bind(user.as_uuid())
    .fetch_all(db.tx().as_mut())
    .await
    .map_err(|e| {
        warn!(error = %e, "mcp credential listing failed");
        GatewayError::Internal(anyhow::anyhow!("mcp credential listing"))
    })
}

async fn lock_generation(db: &mut ScopedDb<'_>, key: &McpCredentialKey) -> Result<Option<i64>> {
    sqlx::query_scalar::<_, i64>(
        r#"
        SELECT rotation_generation FROM mcp_user_credentials
        WHERE tenant_id = $1 AND user_id = $2 AND mcp_server_id = $3 AND purpose = $4
        FOR UPDATE
        "#,
    )
    .bind(key.tenant.as_uuid())
    .bind(key.user.as_uuid())
    .bind(key.mcp_server_id.as_str())
    .bind(key.purpose.as_str())
    .fetch_optional(db.tx().as_mut())
    .await
    .map_err(|e| {
        warn!(error = %e, "mcp credential generation lock failed");
        GatewayError::Internal(anyhow::anyhow!("mcp credential generation lock"))
    })
}

#[derive(Clone, Copy)]
pub(crate) struct SlotBinding<'a> {
    pub(crate) audience: &'a McpResourceAudience,
    pub(crate) issuer: Option<&'a McpIssuer>,
    pub(crate) audience_binding: McpAudienceBinding,
    pub(crate) slot: McpCredentialSlot,
    pub(crate) rotation_generation: i64,
}

pub(crate) fn seal_slot(
    kek: &RootKek,
    key: &McpCredentialKey,
    binding: SlotBinding<'_>,
    plaintext: &SecretString,
) -> Result<Sealed> {
    let SlotBinding {
        audience,
        issuer,
        audience_binding,
        slot,
        rotation_generation,
    } = binding;
    let aad = McpCredentialAad {
        tenant: key.tenant,
        user: key.user,
        mcp_server_id: &key.mcp_server_id,
        purpose: &key.purpose,
        audience,
        issuer,
        audience_binding,
        slot,
        rotation_generation,
    }
    .encode()
    .map_err(|e| {
        warn!(error = %e, "mcp credential aad encoding failed");
        GatewayError::Internal(anyhow::anyhow!("mcp credential aad"))
    })?;

    crypto::seal(
        kek,
        key.tenant,
        key.user,
        &aad,
        plaintext.expose_secret().as_bytes(),
    )
    .map_err(|_| {
        warn!("mcp credential sealing failed");
        GatewayError::Internal(anyhow::anyhow!("mcp credential seal"))
    })
}

pub(crate) fn open_slot(
    kek: &RootKek,
    key: &McpCredentialKey,
    binding: SlotBinding<'_>,
    ciphertext: &[u8],
    nonce: &[u8],
) -> std::result::Result<SecretString, SlotOpenFailure> {
    let SlotBinding {
        audience,
        issuer,
        audience_binding,
        slot,
        rotation_generation,
    } = binding;
    let aad = McpCredentialAad {
        tenant: key.tenant,
        user: key.user,
        mcp_server_id: &key.mcp_server_id,
        purpose: &key.purpose,
        audience,
        issuer,
        audience_binding,
        slot,
        rotation_generation,
    }
    .encode()
    .map_err(|_| SlotOpenFailure::Malformed)?;

    let nonce: [u8; NONCE_LEN] = nonce.try_into().map_err(|_| SlotOpenFailure::Malformed)?;

    let sealed = Sealed {
        ciphertext: ciphertext.to_vec(),
        nonce,
    };

    let plaintext = crypto::open(kek, key.tenant, key.user, &aad, &sealed)
        .map_err(|_| SlotOpenFailure::Unauthenticated)?;

    String::from_utf8(plaintext)
        .map(SecretString::from)
        .map_err(|_| SlotOpenFailure::Malformed)
}

struct SealedCredential {
    access: Sealed,
    refresh: Option<Sealed>,
}

fn seal_credential(
    kek: &RootKek,
    key: &McpCredentialKey,
    credential: &NewMcpCredential,
    rotation_generation: i64,
) -> Result<SealedCredential> {
    let access = seal_slot(
        kek,
        key,
        SlotBinding {
            audience: &credential.audience,
            issuer: credential.issuer.as_ref(),
            audience_binding: credential.audience_binding,
            slot: McpCredentialSlot::Access,
            rotation_generation,
        },
        &credential.access_token,
    )?;
    let refresh = match credential.refresh_token.as_ref() {
        Some(token) => Some(seal_slot(
            kek,
            key,
            SlotBinding {
                audience: &credential.audience,
                issuer: credential.issuer.as_ref(),
                audience_binding: credential.audience_binding,
                slot: McpCredentialSlot::Refresh,
                rotation_generation,
            },
            token,
        )?),
        None => None,
    };
    Ok(SealedCredential { access, refresh })
}

pub(crate) async fn connect(
    db: &mut ScopedDb<'_>,
    kek: &RootKek,
    key: &McpCredentialKey,
    credential: &NewMcpCredential,
) -> Result<i64> {
    let previous = lock_generation(db, key).await?;
    let next_generation = previous.map_or(0, |generation| generation.saturating_add(1));
    let sealed = seal_credential(kek, key, credential, next_generation)?;

    let affected = match previous {
        Some(previous_generation) => {
            sqlx::query(
                r#"
                UPDATE mcp_user_credentials SET
                    audience = $5,
                    issuer = $6,
                    audience_binding = $7,
                    token_type = $8,
                    scope = $9,
                    access_token_ct = $10,
                    access_token_nonce = $11,
                    access_token_expires_at = $12,
                    refresh_token_ct = $13,
                    refresh_token_nonce = $14,
                    refresh_token_expires_at = $15,
                    rotation_generation = $16,
                    revoked_at = NULL,
                    updated_at = now()
                WHERE tenant_id = $1 AND user_id = $2 AND mcp_server_id = $3 AND purpose = $4
                  AND rotation_generation = $17
                "#,
            )
            .bind(key.tenant.as_uuid())
            .bind(key.user.as_uuid())
            .bind(key.mcp_server_id.as_str())
            .bind(key.purpose.as_str())
            .bind(credential.audience.as_str())
            .bind(credential.issuer.as_ref().map(McpIssuer::as_str))
            .bind(credential.audience_binding.as_wire())
            .bind(credential.token_type.as_wire())
            .bind(credential.scope.as_deref())
            .bind(&sealed.access.ciphertext)
            .bind(&sealed.access.nonce[..])
            .bind(credential.access_token_expires_at)
            .bind(sealed.refresh.as_ref().map(|s| s.ciphertext.clone()))
            .bind(sealed.refresh.as_ref().map(|s| s.nonce.to_vec()))
            .bind(credential.refresh_token_expires_at)
            .bind(next_generation)
            .bind(previous_generation)
            .execute(db.tx().as_mut())
            .await
        }
        None => {
            sqlx::query(
                r#"
                INSERT INTO mcp_user_credentials (
                    tenant_id, user_id, mcp_server_id, purpose, audience, issuer,
                    audience_binding, token_type, scope,
                    access_token_ct, access_token_nonce, access_token_expires_at,
                    refresh_token_ct, refresh_token_nonce, refresh_token_expires_at,
                    rotation_generation
                ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
                "#,
            )
            .bind(key.tenant.as_uuid())
            .bind(key.user.as_uuid())
            .bind(key.mcp_server_id.as_str())
            .bind(key.purpose.as_str())
            .bind(credential.audience.as_str())
            .bind(credential.issuer.as_ref().map(McpIssuer::as_str))
            .bind(credential.audience_binding.as_wire())
            .bind(credential.token_type.as_wire())
            .bind(credential.scope.as_deref())
            .bind(&sealed.access.ciphertext)
            .bind(&sealed.access.nonce[..])
            .bind(credential.access_token_expires_at)
            .bind(sealed.refresh.as_ref().map(|s| s.ciphertext.clone()))
            .bind(sealed.refresh.as_ref().map(|s| s.nonce.to_vec()))
            .bind(credential.refresh_token_expires_at)
            .bind(next_generation)
            .execute(db.tx().as_mut())
            .await
        }
    }
    .map_err(|e| {
        warn!(error = %e, "mcp credential write failed");
        GatewayError::Internal(anyhow::anyhow!("mcp credential write"))
    })?;

    if affected.rows_affected() != 1 {
        return Err(GatewayError::Internal(anyhow::anyhow!(
            "mcp credential write raced a concurrent writer"
        )));
    }

    Ok(next_generation)
}

pub(crate) async fn rotate(
    db: &mut ScopedDb<'_>,
    kek: &RootKek,
    key: &McpCredentialKey,
    credential: &NewMcpCredential,
    expected_generation: i64,
) -> Result<Option<i64>> {
    let next_generation = expected_generation.saturating_add(1);
    let sealed = seal_credential(kek, key, credential, next_generation)?;

    let affected = sqlx::query(
        r#"
        UPDATE mcp_user_credentials SET
            audience = $5,
            issuer = $6,
            audience_binding = $7,
            token_type = $8,
            scope = $9,
            access_token_ct = $10,
            access_token_nonce = $11,
            access_token_expires_at = $12,
            refresh_token_ct = $13,
            refresh_token_nonce = $14,
            refresh_token_expires_at = $15,
            rotation_generation = $16,
            updated_at = now()
        WHERE tenant_id = $1 AND user_id = $2 AND mcp_server_id = $3 AND purpose = $4
          AND rotation_generation = $17
          AND revoked_at IS NULL
        "#,
    )
    .bind(key.tenant.as_uuid())
    .bind(key.user.as_uuid())
    .bind(key.mcp_server_id.as_str())
    .bind(key.purpose.as_str())
    .bind(credential.audience.as_str())
    .bind(credential.issuer.as_ref().map(McpIssuer::as_str))
    .bind(credential.audience_binding.as_wire())
    .bind(credential.token_type.as_wire())
    .bind(credential.scope.as_deref())
    .bind(&sealed.access.ciphertext)
    .bind(&sealed.access.nonce[..])
    .bind(credential.access_token_expires_at)
    .bind(sealed.refresh.as_ref().map(|s| s.ciphertext.clone()))
    .bind(sealed.refresh.as_ref().map(|s| s.nonce.to_vec()))
    .bind(credential.refresh_token_expires_at)
    .bind(next_generation)
    .bind(expected_generation)
    .execute(db.tx().as_mut())
    .await
    .map_err(|e| {
        warn!(error = %e, "mcp credential rotation failed");
        GatewayError::Internal(anyhow::anyhow!("mcp credential rotation"))
    })?;

    if affected.rows_affected() == 1 {
        Ok(Some(next_generation))
    } else {
        Ok(None)
    }
}

pub(crate) async fn revoke(db: &mut ScopedDb<'_>, key: &McpCredentialKey) -> Result<usize> {
    let affected = sqlx::query(
        r#"
        UPDATE mcp_user_credentials SET
            access_token_ct = NULL,
            access_token_nonce = NULL,
            refresh_token_ct = NULL,
            refresh_token_nonce = NULL,
            revoked_at = now(),
            updated_at = now()
        WHERE tenant_id = $1 AND user_id = $2 AND mcp_server_id = $3 AND purpose = $4
          AND revoked_at IS NULL
        "#,
    )
    .bind(key.tenant.as_uuid())
    .bind(key.user.as_uuid())
    .bind(key.mcp_server_id.as_str())
    .bind(key.purpose.as_str())
    .execute(db.tx().as_mut())
    .await
    .map_err(|e| {
        tracing::error!(error = %e, "mcp credential revocation failed");
        GatewayError::Internal(anyhow::anyhow!("mcp credential revocation"))
    })?;

    Ok(usize::try_from(affected.rows_affected()).unwrap_or(usize::MAX))
}

pub(crate) async fn revoke_all_for_user(
    db: &mut ScopedDb<'_>,
    tenant: TenantId,
    user: UserId,
) -> Result<usize> {
    let affected = sqlx::query(
        r#"
        UPDATE mcp_user_credentials SET
            access_token_ct = NULL,
            access_token_nonce = NULL,
            refresh_token_ct = NULL,
            refresh_token_nonce = NULL,
            revoked_at = now(),
            updated_at = now()
        WHERE tenant_id = $1 AND user_id = $2 AND revoked_at IS NULL
        "#,
    )
    .bind(tenant.as_uuid())
    .bind(user.as_uuid())
    .execute(db.tx().as_mut())
    .await
    .map_err(|e| {
        warn!(error = %e, "bulk mcp credential revocation failed");
        GatewayError::Internal(anyhow::anyhow!("bulk mcp credential revocation"))
    })?;

    Ok(usize::try_from(affected.rows_affected()).unwrap_or(usize::MAX))
}

pub(crate) async fn list_for_server(
    db: &mut ScopedDb<'_>,
    tenant: TenantId,
    mcp_server_id: &McpServerId,
) -> Result<Vec<McpServerCredentialRow>> {
    sqlx::query_as::<_, McpServerCredentialRow>(
        r#"
        SELECT user_id, purpose, audience, issuer, audience_binding,
               access_token_ct, access_token_nonce,
               refresh_token_ct, refresh_token_nonce,
               rotation_generation
        FROM mcp_user_credentials
        WHERE tenant_id = $1 AND mcp_server_id = $2
        ORDER BY user_id, purpose
        "#,
    )
    .bind(tenant.as_uuid())
    .bind(mcp_server_id.as_str())
    .fetch_all(db.tx().as_mut())
    .await
    .map_err(|e| {
        warn!(error = %e, "mcp server credential listing failed");
        GatewayError::Internal(anyhow::anyhow!("mcp server credential listing"))
    })
}

pub(crate) async fn purge_server(
    db: &mut ScopedDb<'_>,
    tenant: TenantId,
    mcp_server_id: &McpServerId,
) -> Result<Vec<uuid::Uuid>> {
    sqlx::query_scalar::<_, uuid::Uuid>(
        r#"
        DELETE FROM mcp_user_credentials
        WHERE tenant_id = $1 AND mcp_server_id = $2
        RETURNING user_id
        "#,
    )
    .bind(tenant.as_uuid())
    .bind(mcp_server_id.as_str())
    .fetch_all(db.tx().as_mut())
    .await
    .map_err(|e| {
        warn!(error = %e, "mcp server credential purge failed");
        GatewayError::Internal(anyhow::anyhow!("mcp server credential purge"))
    })
}
