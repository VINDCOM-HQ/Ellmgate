use std::sync::atomic::Ordering;
use std::time::Duration;

use uuid::Uuid;

use super::UsageOutbox;
use crate::admin::{BudgetSettlement, IntegrationBudgetSettle, UsageRecord};
use crate::crypto::{self, RootKek, Sealed};
use crate::db::ScopedDb;
use crate::error::{GatewayError, Result};
use crate::ids::{TenantId, UserId};
use crate::operational_metrics as metrics;
use crate::provisional_usage::{
    ProvisionalSettlement, ProvisionalState, ProvisionalUsage, settle_tokens, settlement_resolved,
};

pub const PROVISIONAL_STALE_AFTER: Duration = Duration::from_secs(300);
pub const OWNER_DEAD_AFTER: Duration = Duration::from_secs(120);
pub const MAX_SWEEP_ATTEMPTS: i32 = 12;

const SWEEP_BATCH: usize = 100;
const SWEEP_LEASE: Duration = Duration::from_secs(120);
const MAX_PROVISIONAL_PER_USER: i64 = 1_000;
const CLOSED_RETENTION_DAYS: i32 = 30;
const INSTANCE_RETENTION_HOURS: i32 = 24;

#[derive(Debug, Clone, Copy)]
pub struct SweepWindows {
    pub row_stale_after: Duration,
    pub owner_dead_after: Duration,
}

impl Default for SweepWindows {
    fn default() -> Self {
        Self {
            row_stale_after: PROVISIONAL_STALE_AFTER,
            owner_dead_after: OWNER_DEAD_AFTER,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct SweepReport {
    pub converted: usize,
    pub settled: usize,
    pub dead_lettered: usize,
}

type ClaimedRow = (
    Uuid,
    Uuid,
    String,
    Vec<u8>,
    Vec<u8>,
    i32,
    String,
    chrono::DateTime<chrono::Utc>,
    i64,
);

pub(crate) const DEAD_LETTER_ACTION: &str = "gateway.usage_provisional.dead_lettered";
const SYSTEM_INITIATOR: &str = "system";

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UsageProvisionalAuditEvent {
    entry_id: Uuid,
    user_id: UserId,
    action: &'static str,
    initiated_by: &'static str,
    attempts: i32,
    entry_state: String,
    created_at: chrono::DateTime<chrono::Utc>,
}

pub(crate) fn dead_letter_audit_event(
    entry_id: Uuid,
    user_id: UserId,
    attempts: i32,
    entry_state: &str,
    created_at: chrono::DateTime<chrono::Utc>,
) -> UsageProvisionalAuditEvent {
    UsageProvisionalAuditEvent {
        entry_id,
        user_id,
        action: DEAD_LETTER_ACTION,
        initiated_by: SYSTEM_INITIATOR,
        attempts,
        entry_state: entry_state.to_string(),
        created_at,
    }
}

pub(crate) fn dead_letter_idempotency_key(entry_id: Uuid) -> String {
    format!("usage-dead-letter-{entry_id}")
}

async fn post_dead_letter_audit(
    http: &reqwest::Client,
    base_url: &str,
    bearer: &str,
    event: &UsageProvisionalAuditEvent,
) -> bool {
    let url = format!("{base_url}/internal/v1/gateway/usage-provisional-audit-events");
    match crate::request_correlation::house(http.post(url))
        .header("authorization", bearer)
        .header(
            crate::usage_delivery::IDEMPOTENCY_KEY_HEADER,
            dead_letter_idempotency_key(event.entry_id),
        )
        .json(event)
        .send()
        .await
    {
        Ok(response)
            if response.status() == reqwest::StatusCode::ACCEPTED
                || response.status() == reqwest::StatusCode::OK =>
        {
            response
                .json::<crate::admin::DataEnvelope<crate::admin::AcceptedCount>>()
                .await
                .is_ok()
        }
        Ok(_) | Err(_) => false,
    }
}

fn aad(key: &str, version: u64) -> Vec<u8> {
    format!("ellmgate/usage-provisional/v1/{key}/version/{version}").into_bytes()
}

fn ms(duration: Duration) -> i64 {
    i64::try_from(duration.as_millis()).unwrap_or(i64::MAX)
}

fn seal_usage(kek: &RootKek, usage: &ProvisionalUsage) -> Result<Sealed> {
    let bytes = serde_json::to_vec(usage).map_err(|e| GatewayError::Internal(e.into()))?;
    crypto::seal(
        kek,
        usage.record.tenant_id,
        usage.record.user_id,
        &aad(&usage.key, usage.version),
        &bytes,
    )
    .map_err(GatewayError::Internal)
}

fn open_usage(
    kek: &RootKek,
    tenant: TenantId,
    user: UserId,
    key: &str,
    version: i64,
    ciphertext: Vec<u8>,
    nonce: Vec<u8>,
) -> Result<ProvisionalUsage> {
    let version = u64::try_from(version).map_err(|_| GatewayError::AdminConsoleUnavailable)?;
    let nonce = nonce
        .try_into()
        .map_err(|_| GatewayError::AdminConsoleUnavailable)?;
    let bytes = crypto::open(
        kek,
        tenant,
        user,
        &aad(key, version),
        &Sealed { ciphertext, nonce },
    )
    .map_err(GatewayError::Internal)?;
    let usage: ProvisionalUsage =
        serde_json::from_slice(&bytes).map_err(|e| GatewayError::Internal(e.into()))?;
    if usage.record.tenant_id != tenant
        || usage.record.user_id != user
        || usage.key != key
        || usage.version != version
    {
        return Err(GatewayError::AdminConsoleUnavailable);
    }
    Ok(usage)
}

fn state_column(state: ProvisionalState) -> &'static str {
    match state {
        ProvisionalState::Open => "open",
        ProvisionalState::Finalized { .. } => "finalized",
        ProvisionalState::Swept { .. } => "swept",
    }
}

fn settle_url(base_url: &str, user: UserId, settlement: &ProvisionalSettlement) -> String {
    let prefix = crate::admin::CONSOLE_INTERNAL_PREFIX;
    match settlement.integration_key_id.as_deref() {
        Some(key_id) => {
            format!("{base_url}{prefix}/integration-access-keys/{key_id}/budget-settlements")
        }
        None => format!("{base_url}{prefix}/users/{user}/quota/settlements"),
    }
}

fn retry_delay_seconds(attempts: i32) -> i64 {
    (30_i64 << attempts.clamp(0, 7)).min(3_600)
}

async fn settle_reservation(
    http: &reqwest::Client,
    url: &str,
    bearer: &str,
    request: &IntegrationBudgetSettle,
) -> bool {
    let response = match crate::request_correlation::house(http.post(url))
        .header("authorization", bearer)
        .json(request)
        .send()
        .await
    {
        Ok(response) if response.status().as_u16() < 500 => response,
        Ok(_) | Err(_) => return false,
    };
    let (status, code) = crate::admin::reply_status_and_code(&response);
    match response.bytes().await {
        Ok(body) => {
            settlement_resolved(BudgetSettlement::from_reply(status, code.as_deref(), &body))
        }
        Err(_) => false,
    }
}

impl UsageOutbox {
    pub async fn register_instance(&self) -> Result<()> {
        self.heartbeat_instance().await
    }

    pub async fn heartbeat_instance(&self) -> Result<()> {
        let mut scoped = self.scope().await?;
        sqlx::query("INSERT INTO gateway_usage_instances (instance_id, tenant_id) VALUES ($1, $2) ON CONFLICT (instance_id) DO UPDATE SET heartbeat_at = now()")
            .bind(self.instance).bind(self.tenant.as_uuid())
            .execute(scoped.tx().as_mut()).await?;
        scoped.commit().await?;
        Ok(())
    }

    async fn load_for_update(
        &self,
        scoped: &mut ScopedDb<'_>,
        user: UserId,
        key: &str,
    ) -> Result<Option<(Uuid, ProvisionalUsage)>> {
        let row: Option<(Uuid, Vec<u8>, Vec<u8>, i64)> = sqlx::query_as("SELECT id, payload_ct, payload_nonce, payload_version FROM gateway_usage_provisional WHERE tenant_id=$1 AND user_id=$2 AND event_key=$3 AND state <> 'dead' FOR UPDATE")
            .bind(self.tenant.as_uuid()).bind(user.as_uuid()).bind(key)
            .fetch_optional(scoped.tx().as_mut()).await?;
        row.map(|(id, ciphertext, nonce, version)| {
            open_usage(
                &self.kek,
                self.tenant,
                user,
                key,
                version,
                ciphertext,
                nonce,
            )
            .map(|usage| (id, usage))
        })
        .transpose()
    }

    async fn store(
        &self,
        scoped: &mut ScopedDb<'_>,
        id: Uuid,
        usage: &ProvisionalUsage,
    ) -> Result<()> {
        let current =
            i64::try_from(usage.version).map_err(|_| GatewayError::AdminConsoleUnavailable)?;
        let next_version = usage.version.saturating_add(1);
        let next = ProvisionalUsage {
            version: next_version,
            ..usage.clone()
        };
        let sealed = seal_usage(&self.kek, &next)?;
        let closed = matches!(next.state, ProvisionalState::Swept { .. });
        let updated = sqlx::query("UPDATE gateway_usage_provisional SET payload_ct=$3, payload_nonce=$4, state=$5, payload_version=$7, heartbeat_at=now(), lease_until=NULL, closed_at=CASE WHEN $6 THEN now() ELSE NULL END WHERE id=$1 AND tenant_id=$2 AND payload_version=$8")
            .bind(id).bind(self.tenant.as_uuid()).bind(sealed.ciphertext).bind(sealed.nonce.to_vec())
            .bind(state_column(next.state)).bind(closed)
            .bind(i64::try_from(next_version).map_err(|_| GatewayError::AdminConsoleUnavailable)?)
            .bind(current)
            .execute(scoped.tx().as_mut()).await?.rows_affected();
        if updated != 1 {
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        Ok(())
    }

    async fn delete_row(&self, scoped: &mut ScopedDb<'_>, id: Uuid) -> Result<()> {
        sqlx::query("DELETE FROM gateway_usage_provisional WHERE id=$1 AND tenant_id=$2")
            .bind(id)
            .bind(self.tenant.as_uuid())
            .execute(scoped.tx().as_mut())
            .await?;
        Ok(())
    }

    async fn lock_tenant(&self, scoped: &mut ScopedDb<'_>) -> Result<()> {
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 81427))")
            .bind(self.tenant.to_string())
            .execute(scoped.tx().as_mut())
            .await?;
        Ok(())
    }

    pub async fn open_provisional(&self, usage: &ProvisionalUsage) -> Result<()> {
        if usage.record.tenant_id != self.tenant {
            return Err(GatewayError::Unauthenticated);
        }
        let sealed = seal_usage(&self.kek, usage)?;
        let user = usage.record.user_id;
        let mut scoped = self.scope().await?;
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 81428))")
            .bind(format!("{}:{}", self.tenant, user))
            .execute(scoped.tx().as_mut())
            .await?;
        let live: i64 = sqlx::query_scalar("SELECT count(*) FROM (SELECT 1 FROM gateway_usage_provisional WHERE tenant_id=$1 AND user_id=$2 AND state IN ('open', 'finalized') LIMIT $3) bounded")
            .bind(self.tenant.as_uuid()).bind(user.as_uuid()).bind(MAX_PROVISIONAL_PER_USER)
            .fetch_one(scoped.tx().as_mut()).await?;
        if live >= MAX_PROVISIONAL_PER_USER {
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        sqlx::query("INSERT INTO gateway_usage_provisional (id, tenant_id, user_id, event_key, payload_ct, payload_nonce, owner_instance) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (tenant_id, user_id, event_key) DO NOTHING")
            .bind(Uuid::now_v7()).bind(self.tenant.as_uuid()).bind(user.as_uuid()).bind(&usage.key)
            .bind(sealed.ciphertext).bind(sealed.nonce.to_vec()).bind(self.instance)
            .execute(scoped.tx().as_mut()).await?;
        scoped.commit().await?;
        Ok(())
    }

    pub async fn checkpoint_provisional(
        &self,
        user: UserId,
        key: &str,
        received_completion_chars: u64,
    ) -> Result<()> {
        let mut scoped = self.scope().await?;
        if let Some((id, usage)) = self.load_for_update(&mut scoped, user, key).await? {
            let usage = ProvisionalUsage {
                received_completion_chars: usage
                    .received_completion_chars
                    .max(received_completion_chars),
                ..usage
            };
            self.store(&mut scoped, id, &usage).await?;
        }
        scoped.commit().await?;
        Ok(())
    }

    pub async fn mark_provisional_settled(&self, user: UserId, key: &str) -> Result<()> {
        let mut scoped = self.scope().await?;
        if let Some((id, usage)) = self.load_for_update(&mut scoped, user, key).await? {
            match usage.state {
                ProvisionalState::Finalized { .. } => self.delete_row(&mut scoped, id).await?,
                ProvisionalState::Open => {
                    let usage = ProvisionalUsage {
                        budget_settled: true,
                        ..usage
                    };
                    self.store(&mut scoped, id, &usage).await?;
                }
                ProvisionalState::Swept { .. } => {}
            }
        }
        scoped.commit().await?;
        Ok(())
    }

    pub async fn discard_provisional(&self, user: UserId, key: &str) -> Result<()> {
        let mut scoped = self.scope().await?;
        sqlx::query("DELETE FROM gateway_usage_provisional WHERE tenant_id=$1 AND user_id=$2 AND event_key=$3 AND state='open'")
            .bind(self.tenant.as_uuid()).bind(user.as_uuid()).bind(key)
            .execute(scoped.tx().as_mut()).await?;
        scoped.commit().await?;
        Ok(())
    }

    pub async fn finalize_provisional_settlement(
        &self,
        user: UserId,
        key: &str,
        input_tokens: u64,
        output_tokens: u64,
    ) -> Result<()> {
        let mut scoped = self.scope().await?;
        if let Some((id, usage)) = self.load_for_update(&mut scoped, user, key).await?
            && usage.state == ProvisionalState::Open
        {
            let usage = ProvisionalUsage {
                state: ProvisionalState::Finalized {
                    input_tokens,
                    output_tokens,
                },
                ..usage
            };
            self.store(&mut scoped, id, &usage).await?;
        }
        scoped.commit().await?;
        Ok(())
    }

    pub async fn finalize(&self, record: UsageRecord) -> Result<()> {
        if record.tenant_id != self.tenant {
            return Err(GatewayError::Unauthenticated);
        }
        let record = record.with_idempotency_key();
        let key = record
            .idempotency_key()
            .ok_or(GatewayError::AdminConsoleUnavailable)?
            .to_string();
        let result = async {
            let mut scoped = self.scope().await?;
            self.lock_tenant(&mut scoped).await?;
            let row = self.load_for_update(&mut scoped, record.user_id, &key).await?;
            let inserted = match row {
                None => self.insert_in(&mut scoped, &record).await?,
                Some((id, usage)) => match usage.state {
                    ProvisionalState::Swept { .. } => {
                        let true_up = usage.true_up(&record);
                        self.delete_row(&mut scoped, id).await?;
                        match true_up {
                            Some(true_up) => {
                                tracing::warn!(
                                    "usage arrived after its call was swept as abandoned; queuing a true-up for the difference"
                                );
                                self.insert_in(&mut scoped, &true_up).await?
                            }
                            None => 0,
                        }
                    }
                    ProvisionalState::Finalized { .. } => {
                        self.insert_in(&mut scoped, &record).await?
                    }
                    ProvisionalState::Open => {
                        let inserted = self.insert_in(&mut scoped, &record).await?;
                        if usage.settlement_pending() {
                            let (input_tokens, output_tokens) = settle_tokens(&record);
                            let usage = ProvisionalUsage {
                                state: ProvisionalState::Finalized {
                                    input_tokens,
                                    output_tokens,
                                },
                                ..usage
                            };
                            self.store(&mut scoped, id, &usage).await?;
                        } else {
                            self.delete_row(&mut scoped, id).await?;
                        }
                        inserted
                    }
                },
            };
            scoped.commit().await?;
            Ok::<u64, GatewayError>(inserted)
        }
        .await;
        match result {
            Ok(inserted) => {
                metrics::OUTBOX_ENQUEUED.fetch_add(inserted, Ordering::Relaxed);
                self.wake.notify_one();
                Ok(())
            }
            Err(error) => {
                metrics::ACCOUNTING_READY.store(0, Ordering::Relaxed);
                metrics::OUTBOX_ENQUEUE_FAILURES.fetch_add(1, Ordering::Relaxed);
                Err(error)
            }
        }
    }

    async fn purge_closed(&self) -> Result<()> {
        let mut scoped = self.scope().await?;
        sqlx::query("DELETE FROM gateway_usage_provisional WHERE tenant_id=$1 AND state IN ('swept', 'dead') AND closed_at < now() - ($2 * interval '1 day')")
            .bind(self.tenant.as_uuid()).bind(CLOSED_RETENTION_DAYS)
            .execute(scoped.tx().as_mut()).await?;
        sqlx::query("DELETE FROM gateway_usage_instances WHERE tenant_id=$1 AND heartbeat_at < now() - ($2 * interval '1 hour')")
            .bind(self.tenant.as_uuid()).bind(INSTANCE_RETENTION_HOURS)
            .execute(scoped.tx().as_mut()).await?;
        scoped.commit().await?;
        Ok(())
    }

    async fn claim(&self, windows: SweepWindows) -> Result<Option<ClaimedRow>> {
        let mut scoped = self.scope().await?;
        let row: Option<ClaimedRow> = sqlx::query_as("SELECT p.id, p.user_id, p.event_key, p.payload_ct, p.payload_nonce, p.attempts, p.state, p.created_at, p.payload_version FROM gateway_usage_provisional p WHERE p.tenant_id = $1 AND p.state IN ('open', 'finalized') AND p.next_attempt_at <= now() AND (p.lease_until IS NULL OR p.lease_until < now()) AND (p.heartbeat_at <= now() - ($2 * interval '1 millisecond') OR NOT EXISTS (SELECT 1 FROM gateway_usage_instances i WHERE i.instance_id = p.owner_instance AND i.tenant_id = p.tenant_id AND i.heartbeat_at > now() - ($3 * interval '1 millisecond'))) ORDER BY p.next_attempt_at, p.created_at LIMIT 1 FOR UPDATE OF p SKIP LOCKED")
            .bind(self.tenant.as_uuid()).bind(ms(windows.row_stale_after)).bind(ms(windows.owner_dead_after))
            .fetch_optional(scoped.tx().as_mut()).await?;
        let Some(row) = row else {
            scoped.commit().await?;
            return Ok(None);
        };
        let attempts = row.5;
        if attempts >= MAX_SWEEP_ATTEMPTS {
            sqlx::query("UPDATE gateway_usage_provisional SET next_attempt_at=now()+($3 * interval '1 second'), lease_until=now()+($4 * interval '1 millisecond') WHERE id=$1 AND tenant_id=$2")
                .bind(row.0).bind(self.tenant.as_uuid()).bind(retry_delay_seconds(attempts)).bind(ms(SWEEP_LEASE))
                .execute(scoped.tx().as_mut()).await?;
        } else {
            sqlx::query("UPDATE gateway_usage_provisional SET attempts=attempts+1, next_attempt_at=now()+($3 * interval '1 second'), lease_until=now()+($4 * interval '1 millisecond') WHERE id=$1 AND tenant_id=$2")
                .bind(row.0).bind(self.tenant.as_uuid()).bind(retry_delay_seconds(attempts)).bind(ms(SWEEP_LEASE))
                .execute(scoped.tx().as_mut()).await?;
        }
        scoped.commit().await?;
        Ok(Some(row))
    }

    async fn mark_dead(&self, id: Uuid) -> Result<()> {
        let mut scoped = self.scope().await?;
        sqlx::query("UPDATE gateway_usage_provisional SET state='dead', closed_at=now(), lease_until=NULL WHERE id=$1 AND tenant_id=$2 AND state IN ('open', 'finalized')")
            .bind(id).bind(self.tenant.as_uuid())
            .execute(scoped.tx().as_mut()).await?;
        scoped.commit().await?;
        Ok(())
    }

    pub async fn sweep_provisional(
        &self,
        http: &reqwest::Client,
        base_url: &str,
        bearer: &str,
        windows: SweepWindows,
    ) -> Result<SweepReport> {
        self.purge_closed().await?;
        let mut report = SweepReport::default();
        for _ in 0..SWEEP_BATCH {
            let Some((id, user, key, ciphertext, nonce, attempts, state, created_at, version)) =
                self.claim(windows).await?
            else {
                break;
            };
            if attempts >= MAX_SWEEP_ATTEMPTS {
                let event =
                    dead_letter_audit_event(id, UserId::new(user), attempts, &state, created_at);
                if !post_dead_letter_audit(http, base_url, bearer, &event).await {
                    tracing::warn!(row = %id, "dead-letter audit event not accepted by the admin console; the entry is retried later");
                    continue;
                }
                self.mark_dead(id).await?;
                metrics::PROVISIONAL_DEAD_LETTERED.fetch_add(1, Ordering::Relaxed);
                tracing::error!(
                    event = DEAD_LETTER_ACTION,
                    row = %id,
                    attempts,
                    "an abandoned usage entry could not be settled after repeated attempts and was dead-lettered for operator review"
                );
                report.dead_lettered += 1;
                continue;
            }
            let user = UserId::new(user);
            let usage = match open_usage(
                &self.kek,
                self.tenant,
                user,
                &key,
                version,
                ciphertext,
                nonce,
            ) {
                Ok(usage) => usage,
                Err(error) => {
                    tracing::warn!(row = %id, error = %error, "abandoned usage entry could not be opened; it is retried with backoff");
                    continue;
                }
            };
            match self
                .resolve_abandoned(http, base_url, bearer, id, user, usage)
                .await
            {
                Ok(Some(ProvisionalState::Swept { .. })) => report.converted += 1,
                Ok(Some(_)) => report.settled += 1,
                Ok(None) => {}
                Err(error) => {
                    tracing::warn!(row = %id, error = %error, "abandoned usage entry could not be resolved yet; it is retried with backoff");
                }
            }
        }
        if report.converted > 0 || report.settled > 0 {
            tracing::warn!(
                converted = report.converted,
                settled = report.settled,
                "abandoned calls were charged and their reservations settled"
            );
            self.wake.notify_one();
        }
        Ok(report)
    }

    async fn resolve_abandoned(
        &self,
        http: &reqwest::Client,
        base_url: &str,
        bearer: &str,
        id: Uuid,
        user: UserId,
        usage: ProvisionalUsage,
    ) -> Result<Option<ProvisionalState>> {
        let estimate = usage.final_estimate(usage.received_completion_chars);
        let (input_tokens, output_tokens) = match usage.state {
            ProvisionalState::Finalized {
                input_tokens,
                output_tokens,
            } => (input_tokens, output_tokens),
            ProvisionalState::Open => settle_tokens(&estimate),
            ProvisionalState::Swept { .. } => return Ok(None),
        };
        if usage.settlement_pending()
            && let Some(settlement) = usage.settlement.as_ref()
        {
            let url = settle_url(base_url, user, settlement);
            let request = IntegrationBudgetSettle {
                reservation_id: settlement.reservation_id,
                input_tokens: Some(input_tokens),
                output_tokens: Some(output_tokens),
            };
            if !settle_reservation(http, &url, bearer, &request).await {
                return Err(GatewayError::AdminConsoleUnavailable);
            }
        }
        let mut scoped = self.scope().await?;
        self.lock_tenant(&mut scoped).await?;
        let current = self.load_for_update(&mut scoped, user, &usage.key).await?;
        let resolved = match current {
            Some((current_id, current)) if current_id == id && current.state == usage.state => {
                match usage.state {
                    ProvisionalState::Open => {
                        let inserted = self.insert_in(&mut scoped, &estimate).await?;
                        metrics::OUTBOX_ENQUEUED.fetch_add(inserted, Ordering::Relaxed);
                        let swept = ProvisionalUsage {
                            budget_settled: true,
                            state: ProvisionalState::Swept {
                                input_tokens: estimate.input_tokens,
                                output_tokens: estimate.output_tokens,
                            },
                            ..current
                        };
                        self.store(&mut scoped, id, &swept).await?;
                        Some(swept.state)
                    }
                    _ => {
                        self.delete_row(&mut scoped, id).await?;
                        Some(usage.state)
                    }
                }
            }
            _ => None,
        };
        scoped.commit().await?;
        Ok(resolved)
    }
}

#[cfg(test)]
#[path = "usage_provisional_tests.rs"]
mod tests;
