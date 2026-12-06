use std::sync::{Arc, atomic::Ordering};
use std::time::Duration;

use tokio::sync::Notify;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use crate::admin::UsageRecord;
use crate::crypto::{self, RootKek, Sealed};
use crate::db::{Db, ScopedDb};
use crate::error::{GatewayError, Result};
use crate::ids::{TenantId, UserId};
use crate::operational_metrics as metrics;

const MAX_PENDING: i64 = 100_000;
const PROVISIONAL_SWEEP_EVERY: Duration = Duration::from_secs(60);
const PROVISIONAL_SWEEP_BUDGET: Duration = Duration::from_secs(45);
const INSTANCE_HEARTBEAT_EVERY: Duration = Duration::from_secs(30);

pub struct UsageOutbox {
    db: Db,
    kek: Arc<RootKek>,
    tenant: TenantId,
    instance: Uuid,
    wake: Notify,
}

fn aad(key: &str) -> Vec<u8> {
    [b"ellmgate/usage-outbox/v1/".as_slice(), key.as_bytes()].concat()
}

fn seal_record(kek: &RootKek, record: &UsageRecord, key: &str) -> Result<Sealed> {
    let bytes = serde_json::to_vec(record).map_err(|e| GatewayError::Internal(e.into()))?;
    crypto::seal(kek, record.tenant_id, record.user_id, &aad(key), &bytes)
        .map_err(GatewayError::Internal)
}

fn open_record(
    kek: &RootKek,
    tenant: TenantId,
    user: UserId,
    key: &str,
    sealed: Sealed,
) -> Result<UsageRecord> {
    let bytes =
        crypto::open(kek, tenant, user, &aad(key), &sealed).map_err(GatewayError::Internal)?;
    let mut record: UsageRecord =
        serde_json::from_slice(&bytes).map_err(|e| GatewayError::Internal(e.into()))?;
    if record.tenant_id != tenant || record.user_id != user {
        return Err(GatewayError::AdminConsoleUnavailable);
    }
    record.idempotency_key = Some(key.to_string());
    Ok(record)
}

type UsageOutboxRow = (Uuid, Uuid, String, Vec<u8>, Vec<u8>, i32);

const REJECTED_RECORD_RETRY_SECONDS: i64 = 6 * 60 * 60;

fn backoff_seconds(attempts: i32) -> i64 {
    (1i64 << attempts.clamp(0, 8)).min(300)
}

fn retry_delay_seconds(
    attempts: i32,
    failure: Option<&crate::usage_delivery::DeliveryFailure>,
) -> i64 {
    match failure {
        Some(crate::usage_delivery::DeliveryFailure::Rejected { .. }) => {
            REJECTED_RECORD_RETRY_SECONDS
        }
        Some(crate::usage_delivery::DeliveryFailure::Unavailable {
            retry_after: Some(wait),
        }) => i64::try_from(wait.as_secs()).unwrap_or(i64::MAX),
        _ => {
            let backoff = std::time::Duration::from_secs(backoff_seconds(attempts).unsigned_abs());
            i64::try_from(crate::usage_delivery::jittered(backoff).as_secs())
                .unwrap_or(i64::MAX)
                .max(1)
        }
    }
}

impl UsageOutbox {
    pub fn new(db: Db, kek: Arc<RootKek>, tenant: TenantId) -> Self {
        Self {
            db,
            kek,
            tenant,
            instance: Uuid::now_v7(),
            wake: Notify::new(),
        }
    }

    pub fn tenant(&self) -> TenantId {
        self.tenant
    }

    pub fn instance(&self) -> Uuid {
        self.instance
    }

    pub async fn bind_deployment(&self) -> Result<()> {
        let mut scoped = self.scope().await?;
        sqlx::query("SELECT pg_advisory_xact_lock(81427, 1)")
            .execute(scoped.tx().as_mut())
            .await?;
        sqlx::query("SELECT set_config('app.deployment_binding_init', 'on', true)")
            .execute(scoped.tx().as_mut())
            .await?;
        sqlx::query("INSERT INTO gateway_deployment_binding (singleton, tenant_id) VALUES (true, $1) ON CONFLICT (singleton) DO NOTHING")
            .bind(self.tenant.as_uuid()).execute(scoped.tx().as_mut()).await?;
        let bound: Uuid =
            sqlx::query_scalar("SELECT tenant_id FROM gateway_deployment_binding WHERE singleton")
                .fetch_one(scoped.tx().as_mut())
                .await?;
        if bound != self.tenant.as_uuid() {
            return Err(GatewayError::Unauthenticated);
        }
        scoped.commit().await?;
        Ok(())
    }

    async fn scope(&self) -> Result<ScopedDb<'_>> {
        let mut scoped = self
            .db
            .scope_raw(self.tenant, UserId::new(Uuid::nil()))
            .await?;
        sqlx::query("SELECT set_config('app.usage_outbox_worker', 'on', true)")
            .execute(scoped.tx().as_mut())
            .await?;
        Ok(scoped)
    }

    pub async fn pending(&self) -> Result<(i64, i64)> {
        let mut scoped = self.scope().await?;
        let counts = sqlx::query_as("SELECT count(*), coalesce(extract(epoch FROM now() - min(created_at))::bigint, 0) FROM gateway_usage_outbox WHERE tenant_id = $1")
            .bind(self.tenant.as_uuid()).fetch_one(scoped.tx().as_mut()).await?;
        scoped.commit().await?;
        Ok(counts)
    }

    pub async fn admission(&self, tenant: TenantId) -> Result<()> {
        if tenant != self.tenant {
            return Err(GatewayError::Unauthenticated);
        }
        let result = async {
            let mut scoped = self.scope().await?;
            let probed = sqlx::query("UPDATE gateway_deployment_binding SET checked_at=now() WHERE singleton AND tenant_id=$1")
                .bind(self.tenant.as_uuid()).execute(scoped.tx().as_mut()).await?.rows_affected();
            if probed != 1 { return Err(GatewayError::AdminConsoleUnavailable); }
            scoped.commit().await?;
            self.pending().await
        }.await;
        match result {
            Ok((pending, age)) => {
                metrics::OUTBOX_PENDING.store(pending.max(0) as u64, Ordering::Relaxed);
                metrics::OUTBOX_OLDEST_SECONDS.store(age.max(0) as u64, Ordering::Relaxed);
                if pending < MAX_PENDING {
                    metrics::ACCOUNTING_READY.store(1, Ordering::Relaxed);
                    Ok(())
                } else {
                    metrics::ACCOUNTING_READY.store(0, Ordering::Relaxed);
                    Err(GatewayError::AdminConsoleUnavailable)
                }
            }
            Err(error) => {
                metrics::ACCOUNTING_READY.store(0, Ordering::Relaxed);
                Err(error)
            }
        }
    }

    pub async fn enqueue(&self, record: UsageRecord) -> Result<()> {
        if record.tenant_id != self.tenant {
            return Err(GatewayError::Unauthenticated);
        }
        let result = self.insert(record.with_idempotency_key()).await;
        if result.is_err() {
            metrics::ACCOUNTING_READY.store(0, Ordering::Relaxed);
            metrics::OUTBOX_ENQUEUE_FAILURES.fetch_add(1, Ordering::Relaxed);
        }
        result
    }

    async fn insert(&self, record: UsageRecord) -> Result<()> {
        let mut scoped = self.scope().await?;
        let inserted = self.insert_in(&mut scoped, &record).await?;
        scoped.commit().await?;
        metrics::OUTBOX_ENQUEUED.fetch_add(inserted, Ordering::Relaxed);
        self.wake.notify_one();
        Ok(())
    }

    async fn insert_in(&self, scoped: &mut ScopedDb<'_>, record: &UsageRecord) -> Result<u64> {
        let key = record
            .idempotency_key()
            .ok_or(GatewayError::AdminConsoleUnavailable)?;
        let sealed = seal_record(&self.kek, record, key)?;
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 81427))")
            .bind(self.tenant.to_string())
            .execute(scoped.tx().as_mut())
            .await?;
        let inserted = sqlx::query("INSERT INTO gateway_usage_outbox (id, tenant_id, user_id, event_key, payload_ct, payload_nonce) SELECT $1, $2, $3, $4, $5, $6 WHERE (SELECT count(*) FROM gateway_usage_outbox WHERE tenant_id = $2) < $7 ON CONFLICT (tenant_id, user_id, event_key) DO NOTHING")
            .bind(Uuid::now_v7()).bind(record.tenant_id.as_uuid()).bind(record.user_id.as_uuid())
            .bind(key).bind(sealed.ciphertext).bind(sealed.nonce.to_vec()).bind(MAX_PENDING)
            .execute(scoped.tx().as_mut()).await?.rows_affected();
        if inserted == 0 {
            let exists: bool = sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM gateway_usage_outbox WHERE tenant_id=$1 AND user_id=$2 AND event_key=$3)")
                .bind(self.tenant.as_uuid()).bind(record.user_id.as_uuid()).bind(key)
                .fetch_one(scoped.tx().as_mut()).await?;
            if !exists {
                return Err(GatewayError::AdminConsoleUnavailable);
            }
        }
        Ok(inserted)
    }

    pub async fn deliver_one(
        &self,
        http: &reqwest::Client,
        base_url: &str,
        bearer: &str,
    ) -> Result<bool> {
        let mut scoped = self.scope().await?;
        let row: Option<UsageOutboxRow> = sqlx::query_as("SELECT id, user_id, event_key, payload_ct, payload_nonce, attempts FROM gateway_usage_outbox WHERE tenant_id = $1 AND next_attempt_at <= now() ORDER BY next_attempt_at, created_at LIMIT 1 FOR UPDATE SKIP LOCKED")
            .bind(self.tenant.as_uuid()).fetch_optional(scoped.tx().as_mut()).await?;
        let Some((id, user, key, ciphertext, nonce, attempts)) = row else {
            scoped.commit().await?;
            return Ok(false);
        };
        let nonce = nonce
            .try_into()
            .map_err(|_| GatewayError::AdminConsoleUnavailable)?;
        let record = open_record(
            &self.kek,
            self.tenant,
            UserId::new(user),
            &key,
            Sealed { ciphertext, nonce },
        );
        let outcome = match record {
            Ok(record) => {
                let prefix = crate::admin::CONSOLE_INTERNAL_PREFIX;
                let url = format!("{base_url}{prefix}/users/{user}/quota/records");
                crate::usage_delivery::deliver_usage_record(http, &url, bearer, record, &[]).await
            }
            Err(_) => {
                Err(crate::usage_delivery::DeliveryFailure::Unavailable { retry_after: None })
            }
        };
        if let Err(crate::usage_delivery::DeliveryFailure::Rejected { status, .. }) = &outcome {
            tracing::warn!(
                event = "usage_record_parked",
                status,
                attempts,
                retry_in_seconds = REJECTED_RECORD_RETRY_SECONDS,
                "the admin console rejected a usage record; it is kept and retried later instead of in a burst"
            );
        }
        if outcome.is_ok() {
            sqlx::query("DELETE FROM gateway_usage_outbox WHERE id=$1 AND tenant_id=$2")
                .bind(id)
                .bind(self.tenant.as_uuid())
                .execute(scoped.tx().as_mut())
                .await?;
            metrics::OUTBOX_DELIVERED.fetch_add(1, Ordering::Relaxed);
        } else {
            let delay = retry_delay_seconds(attempts, outcome.as_ref().err());
            sqlx::query("UPDATE gateway_usage_outbox SET attempts=least(attempts + 1, 1000000), next_attempt_at=now()+($2 * interval '1 second') WHERE id=$1 AND tenant_id=$3")
                .bind(id).bind(delay).bind(self.tenant.as_uuid()).execute(scoped.tx().as_mut()).await?;
            metrics::OUTBOX_DELIVERY_FAILURES.fetch_add(1, Ordering::Relaxed);
        }
        scoped.commit().await?;
        Ok(true)
    }

    async fn delivery_loop(
        &self,
        http: &reqwest::Client,
        base_url: &str,
        bearer: &secrecy::SecretString,
        shutdown: &CancellationToken,
    ) {
        use secrecy::ExposeSecret;
        loop {
            if shutdown.is_cancelled() {
                break;
            }
            let result = self
                .deliver_one(http, base_url, bearer.expose_secret())
                .await;
            if matches!(result, Ok(true)) {
                continue;
            }
            if result.is_err() {
                metrics::OUTBOX_DELIVERY_FAILURES.fetch_add(1, Ordering::Relaxed);
                tracing::warn!("usage outbox worker unavailable; records retained");
            }
            if let Err(error) = self.admission(self.tenant).await {
                tracing::debug!(error = %error, "usage accounting admission probe failed");
            }
            tokio::select! {
                _ = shutdown.cancelled() => break,
                _ = self.wake.notified() => {},
                _ = tokio::time::sleep(Duration::from_secs(2)) => {},
            }
        }
    }

    async fn sweep_loop(
        &self,
        http: &reqwest::Client,
        base_url: &str,
        bearer: &secrecy::SecretString,
        shutdown: &CancellationToken,
    ) {
        use secrecy::ExposeSecret;
        loop {
            let sweep = self.sweep_provisional(
                http,
                base_url,
                bearer.expose_secret(),
                SweepWindows::default(),
            );
            match tokio::time::timeout(PROVISIONAL_SWEEP_BUDGET, sweep).await {
                Ok(Ok(_)) => {}
                Ok(Err(error)) => {
                    tracing::warn!(error = %error, "abandoned usage sweep unavailable; entries retained");
                }
                Err(_) => {
                    tracing::warn!(
                        "abandoned usage sweep ran out of its time budget; the rest waits for the next sweep"
                    );
                }
            }
            tokio::select! {
                _ = shutdown.cancelled() => break,
                _ = tokio::time::sleep(PROVISIONAL_SWEEP_EVERY) => {},
            }
        }
    }

    async fn liveness_loop(&self, shutdown: &CancellationToken) {
        loop {
            if let Err(error) = self.heartbeat_instance().await {
                tracing::warn!(error = %error, "gateway instance liveness heartbeat unavailable");
            }
            tokio::select! {
                _ = shutdown.cancelled() => break,
                _ = tokio::time::sleep(INSTANCE_HEARTBEAT_EVERY) => {},
            }
        }
    }

    pub fn spawn(
        self: Arc<Self>,
        http: reqwest::Client,
        base_url: String,
        bearer: secrecy::SecretString,
        shutdown: CancellationToken,
    ) -> tokio::task::JoinHandle<()> {
        tokio::spawn(async move {
            tokio::join!(
                self.delivery_loop(&http, &base_url, &bearer, &shutdown),
                self.sweep_loop(&http, &base_url, &bearer, &shutdown),
                self.liveness_loop(&shutdown),
            );
        })
    }
}

#[path = "usage_provisional.rs"]
mod provisional;

pub use provisional::{
    MAX_SWEEP_ATTEMPTS, OWNER_DEAD_AFTER, PROVISIONAL_STALE_AFTER, SweepReport, SweepWindows,
};

#[cfg(test)]
pub(crate) use provisional::dead_letter_audit_event;

#[cfg(test)]
#[path = "usage_outbox_tests.rs"]
mod tests;
