use anyhow::Context as _;
use std::collections::VecDeque;
use std::io;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_trait::async_trait;
use chrono::Utc;
use ellmgate_gateway::crypto::RootKek;
use ellmgate_gateway::db::Db;
use ellmgate_gateway::ids::{TenantId, UserId};
use ellmgate_gateway::mcp_credentials::{
    McpAccessToken, McpAudienceBinding, McpCredentialDenial, McpCredentialDenialReason,
    McpCredentialKey, McpCredentialPurpose, McpCredentialResolution, McpCredentialState,
    McpCredentialVault, McpIssuer, McpReauthentication, McpReauthenticationReason, McpRefreshError,
    McpRefreshOutcome, McpRefreshRequest, McpResourceAudience, McpServerId, McpTokenRefresher,
    McpTokenType, NewMcpCredential,
};
use secrecy::{ExposeSecret, SecretString};
use sqlx::Row;
use tracing_subscriber::fmt::MakeWriter;
use uuid::Uuid;

const IGNORE_REASON: &str = "requires GATEWAY_TEST_DATABASE_URL and applied migrations";

const SERVER_A_AUDIENCE: &str = "https://mcp.alpha.example.com/mcp";
const SERVER_B_AUDIENCE: &str = "https://mcp.bravo.example.com/mcp";
const ISSUER: &str = "https://auth.example.com";

fn database_url() -> Option<String> {
    let url = std::env::var("GATEWAY_TEST_DATABASE_URL").ok()?;
    let trimmed = url.trim().to_string();
    if trimmed.is_empty() {
        return None;
    }
    Some(trimmed)
}

fn kek() -> anyhow::Result<Arc<RootKek>> {
    Ok(Arc::new(
        RootKek::from_secret(&SecretString::from("v".repeat(32))).context("root kek")?,
    ))
}

async fn connect() -> anyhow::Result<Db> {
    let url = database_url().context("GATEWAY_TEST_DATABASE_URL")?;
    Db::connect(&url, 8).await.context("connect")
}

fn audience(raw: &str) -> anyhow::Result<McpResourceAudience> {
    McpResourceAudience::canonicalise(raw).context("audience")
}

fn server(raw: &str) -> anyhow::Result<McpServerId> {
    McpServerId::parse(raw).context("server id")
}

fn key(tenant: TenantId, user: UserId, server_id: &str) -> anyhow::Result<McpCredentialKey> {
    Ok(McpCredentialKey::new(
        tenant,
        user,
        server(server_id)?,
        McpCredentialPurpose::default_purpose(),
    ))
}

fn credential(
    aud: &str,
    access: &str,
    refresh: Option<&str>,
    access_expiry_minutes: Option<i64>,
) -> anyhow::Result<NewMcpCredential> {
    Ok(NewMcpCredential {
        audience: audience(aud)?,
        issuer: Some(McpIssuer::canonicalise(ISSUER).context("issuer")?),
        audience_binding: McpAudienceBinding::ProviderAsserted,
        token_type: McpTokenType::Bearer,
        access_token: SecretString::from(access),
        access_token_expires_at: access_expiry_minutes
            .map(|minutes| Utc::now() + chrono::Duration::minutes(minutes)),
        refresh_token: refresh.map(SecretString::from),
        refresh_token_expires_at: None,
        scope: Some("repo".to_string()),
    })
}

enum StubResponse {
    Rotate {
        access: String,
        refresh: Option<String>,
        audience: String,
    },
    Reject,
    Fail,
}

struct StubRefresher {
    script: Mutex<VecDeque<StubResponse>>,
    presented: Mutex<Vec<String>>,
    named: Mutex<Vec<(TenantId, String)>>,
    calls: AtomicUsize,
    latency: Duration,
}

impl StubRefresher {
    fn new(script: Vec<StubResponse>) -> Arc<Self> {
        Arc::new(Self {
            script: Mutex::new(script.into()),
            presented: Mutex::new(Vec::new()),
            named: Mutex::new(Vec::new()),
            calls: AtomicUsize::new(0),
            latency: Duration::from_millis(0),
        })
    }

    fn with_latency(script: Vec<StubResponse>, latency: Duration) -> Arc<Self> {
        Arc::new(Self {
            script: Mutex::new(script.into()),
            presented: Mutex::new(Vec::new()),
            named: Mutex::new(Vec::new()),
            calls: AtomicUsize::new(0),
            latency,
        })
    }

    fn calls(&self) -> usize {
        self.calls.load(Ordering::SeqCst)
    }

    fn presented(&self) -> Vec<String> {
        self.presented
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    fn named(&self) -> Vec<(TenantId, String)> {
        self.named
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }
}

#[async_trait]
impl McpTokenRefresher for StubRefresher {
    async fn refresh(
        &self,
        request: McpRefreshRequest,
    ) -> Result<McpRefreshOutcome, McpRefreshError> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        self.presented
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(request.refresh_token.expose_secret().to_string());
        self.named
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push((request.tenant, request.server_name.clone()));
        if !self.latency.is_zero() {
            tokio::time::sleep(self.latency).await;
        }
        let next = self
            .script
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .pop_front();
        match next {
            Some(StubResponse::Rotate {
                access,
                refresh,
                audience: aud,
            }) => credential(&aud, &access, refresh.as_deref(), Some(60))
                .map(McpRefreshOutcome::Rotated)
                .map_err(|_| McpRefreshError::Unavailable),
            Some(StubResponse::Reject) => Ok(McpRefreshOutcome::PermanentlyRejected),
            Some(StubResponse::Fail) | None => Err(McpRefreshError::Unavailable),
        }
    }
}

fn vault(
    db: &Db,
    refresher: Arc<dyn McpTokenRefresher>,
) -> anyhow::Result<Arc<McpCredentialVault>> {
    Ok(Arc::new(McpCredentialVault::new(
        db.clone(),
        kek()?,
        refresher,
    )))
}

struct RawSlot {
    ciphertext: Vec<u8>,
    nonce: Vec<u8>,
    rotation_generation: i64,
}

async fn read_access_slot(db: &Db, key: &McpCredentialKey) -> anyhow::Result<RawSlot> {
    let mut scoped = db.scope_raw(key.tenant, key.user).await.context("scope")?;
    let row = sqlx::query(
        "SELECT access_token_ct, access_token_nonce, rotation_generation \
         FROM mcp_user_credentials \
         WHERE tenant_id = $1 AND user_id = $2 AND mcp_server_id = $3 AND purpose = $4",
    )
    .bind(key.tenant.as_uuid())
    .bind(key.user.as_uuid())
    .bind(key.mcp_server_id.as_str())
    .bind(key.purpose.as_str())
    .fetch_one(scoped.tx().as_mut())
    .await
    .context("raw row")?;
    let slot = RawSlot {
        ciphertext: row.get::<Option<Vec<u8>>, _>(0).context("ciphertext")?,
        nonce: row.get::<Option<Vec<u8>>, _>(1).context("nonce")?,
        rotation_generation: row.get::<i64, _>(2),
    };
    scoped.commit().await.context("commit")?;
    Ok(slot)
}

async fn overwrite_access_slot(
    db: &Db,
    key: &McpCredentialKey,
    slot: &RawSlot,
) -> anyhow::Result<()> {
    let mut scoped = db.scope_raw(key.tenant, key.user).await.context("scope")?;
    let affected = sqlx::query(
        "UPDATE mcp_user_credentials \
         SET access_token_ct = $5, access_token_nonce = $6 \
         WHERE tenant_id = $1 AND user_id = $2 AND mcp_server_id = $3 AND purpose = $4",
    )
    .bind(key.tenant.as_uuid())
    .bind(key.user.as_uuid())
    .bind(key.mcp_server_id.as_str())
    .bind(key.purpose.as_str())
    .bind(&slot.ciphertext)
    .bind(&slot.nonce)
    .execute(scoped.tx().as_mut())
    .await
    .context("tamper")?;
    assert_eq!(
        affected.rows_affected(),
        1,
        "the tamper step must actually land, otherwise the test proves nothing"
    );
    scoped.commit().await.context("commit")?;
    Ok(())
}

async fn overwrite_audience(
    db: &Db,
    key: &McpCredentialKey,
    new_audience: &str,
) -> anyhow::Result<()> {
    let mut scoped = db.scope_raw(key.tenant, key.user).await.context("scope")?;
    let affected = sqlx::query(
        "UPDATE mcp_user_credentials SET audience = $5 \
         WHERE tenant_id = $1 AND user_id = $2 AND mcp_server_id = $3 AND purpose = $4",
    )
    .bind(key.tenant.as_uuid())
    .bind(key.user.as_uuid())
    .bind(key.mcp_server_id.as_str())
    .bind(key.purpose.as_str())
    .bind(new_audience)
    .execute(scoped.tx().as_mut())
    .await
    .context("tamper")?;
    assert_eq!(affected.rows_affected(), 1);
    scoped.commit().await.context("commit")?;
    Ok(())
}

async fn overwrite_issuer(
    db: &Db,
    key: &McpCredentialKey,
    new_issuer: Option<&str>,
) -> anyhow::Result<()> {
    let mut scoped = db.scope_raw(key.tenant, key.user).await.context("scope")?;
    let affected = sqlx::query(
        "UPDATE mcp_user_credentials SET issuer = $5 \
         WHERE tenant_id = $1 AND user_id = $2 AND mcp_server_id = $3 AND purpose = $4",
    )
    .bind(key.tenant.as_uuid())
    .bind(key.user.as_uuid())
    .bind(key.mcp_server_id.as_str())
    .bind(key.purpose.as_str())
    .bind(new_issuer)
    .execute(scoped.tx().as_mut())
    .await
    .context("tamper")?;
    assert_eq!(affected.rows_affected(), 1);
    scoped.commit().await.context("commit")?;
    Ok(())
}

async fn overwrite_audience_binding(
    db: &Db,
    key: &McpCredentialKey,
    forged: &str,
) -> anyhow::Result<()> {
    let mut scoped = db.scope_raw(key.tenant, key.user).await.context("scope")?;
    let affected = sqlx::query(
        "UPDATE mcp_user_credentials SET audience_binding = $5 \
         WHERE tenant_id = $1 AND user_id = $2 AND mcp_server_id = $3 AND purpose = $4",
    )
    .bind(key.tenant.as_uuid())
    .bind(key.user.as_uuid())
    .bind(key.mcp_server_id.as_str())
    .bind(key.purpose.as_str())
    .bind(forged)
    .execute(scoped.tx().as_mut())
    .await
    .context("tamper")?;
    assert_eq!(affected.rows_affected(), 1);
    scoped.commit().await.context("commit")?;
    Ok(())
}

async fn material_columns_are_null(db: &Db, key: &McpCredentialKey) -> anyhow::Result<bool> {
    let mut scoped = db.scope_raw(key.tenant, key.user).await.context("scope")?;
    let row = sqlx::query(
        "SELECT access_token_ct IS NULL AND refresh_token_ct IS NULL AS empty, \
                revoked_at IS NOT NULL AS revoked \
         FROM mcp_user_credentials \
         WHERE tenant_id = $1 AND user_id = $2 AND mcp_server_id = $3 AND purpose = $4",
    )
    .bind(key.tenant.as_uuid())
    .bind(key.user.as_uuid())
    .bind(key.mcp_server_id.as_str())
    .bind(key.purpose.as_str())
    .fetch_one(scoped.tx().as_mut())
    .await
    .context("row")?;
    let empty: bool = row.get("empty");
    let revoked: bool = row.get("revoked");
    scoped.commit().await.context("commit")?;
    Ok(empty && revoked)
}

async fn assert_resolves_before_tamper(
    vault: &McpCredentialVault,
    key: &McpCredentialKey,
    aud: &str,
    expected: &str,
) -> anyhow::Result<()> {
    let token = expect_token(
        vault
            .resolve(key, &audience(aud)?, key.mcp_server_id.as_str())
            .await
            .context("baseline resolve")?,
    )?;
    assert_eq!(
        token.expose(),
        expected,
        "the row must resolve cleanly BEFORE the tamper, otherwise the tamper \
         assertion below passes vacuously"
    );
    Ok(())
}

fn expect_token(resolution: McpCredentialResolution) -> anyhow::Result<McpAccessToken> {
    Ok(match resolution {
        McpCredentialResolution::Authorized(token) => token,
        other => anyhow::bail!("expected an authorised token, got {other:?}"),
    })
}

fn expect_denied(resolution: McpCredentialResolution) -> anyhow::Result<McpCredentialDenial> {
    Ok(match resolution {
        McpCredentialResolution::Denied(denial) => denial,
        other => anyhow::bail!("expected a denial, got {other:?}"),
    })
}

fn expect_reauth(resolution: McpCredentialResolution) -> anyhow::Result<McpReauthentication> {
    Ok(match resolution {
        McpCredentialResolution::ReauthenticationRequired(reauth) => reauth,
        other => anyhow::bail!("expected a re-authentication prompt, got {other:?}"),
    })
}

async fn expire_access_token(db: &Db, key: &McpCredentialKey) -> anyhow::Result<()> {
    let mut scoped = db.scope_raw(key.tenant, key.user).await.context("scope")?;
    sqlx::query(
        "UPDATE mcp_user_credentials SET access_token_expires_at = now() - interval '1 hour' \
         WHERE tenant_id = $1 AND user_id = $2 AND mcp_server_id = $3 AND purpose = $4",
    )
    .bind(key.tenant.as_uuid())
    .bind(key.user.as_uuid())
    .bind(key.mcp_server_id.as_str())
    .bind(key.purpose.as_str())
    .execute(scoped.tx().as_mut())
    .await
    .context("expire")?;
    scoped.commit().await.context("commit")?;
    Ok(())
}

#[derive(Clone)]
struct SharedBuffer(Arc<Mutex<Vec<u8>>>);

impl io::Write for SharedBuffer {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.0
            .lock()
            .map_err(|_| io::Error::other("poisoned"))?
            .extend_from_slice(buf);
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

#[path = "mcp_credential_vault/tamper_cases.rs"]
mod tamper_cases;

#[path = "mcp_credential_vault/refresh_cases.rs"]
mod refresh_cases;

#[path = "mcp_credential_vault/revocation_cases.rs"]
mod revocation_cases;
