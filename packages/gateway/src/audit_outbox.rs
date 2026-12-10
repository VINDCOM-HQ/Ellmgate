use std::sync::Arc;
use std::sync::atomic::{AtomicI64, Ordering};

use chrono::{DateTime, Utc};
use serde::Serialize;
use tokio::sync::Notify;
use uuid::Uuid;

use crate::admin::{
    AuditDroppedEntry, AuditDroppedEvent, AuditEvent, SessionDeleteAuditEvent,
    SessionRetentionAuditEvent, ToolApprovalAuditEvent,
};
use crate::crypto::{self, RootKek, Sealed};
use crate::db::{Db, ScopedDb};
use crate::error::{GatewayError, Result};
use crate::ids::{TenantId, UserId};
use crate::operational_metrics as metrics;

pub const MAX_PENDING: i64 = 200_000;
pub const EXACT_COUNT_FROM: i64 = MAX_PENDING / 10 * 9;
pub const MAX_PAYLOAD_BYTES: usize = 1_048_576;
const UNKNOWN_BACKLOG: i64 = -1;
const WORKER_SETTING_ON: &str = "SELECT set_config('app.audit_outbox_worker', 'on', true)";
const WORKER_SETTING_OFF: &str = "SELECT set_config('app.audit_outbox_worker', '', true)";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuditKind {
    ChatOutcome,
    ToolApproval,
    SessionDelete,
    SessionRetention,
    AuditDropped,
}

impl AuditKind {
    pub const ALL: [Self; 5] = [
        Self::ChatOutcome,
        Self::ToolApproval,
        Self::SessionDelete,
        Self::SessionRetention,
        Self::AuditDropped,
    ];

    pub const DROPPABLE: [Self; 4] = [
        Self::ChatOutcome,
        Self::ToolApproval,
        Self::SessionDelete,
        Self::SessionRetention,
    ];

    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::ChatOutcome => "chat_outcome",
            Self::ToolApproval => "tool_approval",
            Self::SessionDelete => "session_delete",
            Self::SessionRetention => "session_retention",
            Self::AuditDropped => "audit_dropped",
        }
    }

    #[must_use]
    pub const fn console_path(self) -> &'static str {
        match self {
            Self::ChatOutcome => "/internal/v1/gateway/audit-events",
            Self::ToolApproval => "/internal/v1/gateway/tool-approval-audit-events",
            Self::SessionDelete => "/internal/v1/gateway/session-delete-audit-events",
            Self::SessionRetention => "/internal/v1/gateway/session-retention-audit-events",
            Self::AuditDropped => "/internal/v1/gateway/audit-dropped-events",
        }
    }

    #[must_use]
    pub const fn is_reserved(self) -> bool {
        matches!(self, Self::AuditDropped)
    }

    #[must_use]
    pub fn parse(value: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|kind| kind.as_str() == value)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DropReason {
    OutboxFull,
    Undeliverable,
}

impl DropReason {
    pub const ALL: [Self; 2] = [Self::OutboxFull, Self::Undeliverable];

    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::OutboxFull => "outbox_full",
            Self::Undeliverable => "undeliverable",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Admission {
    Stored,
    Full,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuditRecord {
    kind: AuditKind,
    user: UserId,
    event_key: String,
    body: Vec<u8>,
}

impl AuditRecord {
    fn of<T: Serialize>(kind: AuditKind, user: UserId, key: Uuid, event: &T) -> Result<Self> {
        let body = serde_json::to_vec(event).map_err(|e| GatewayError::Internal(e.into()))?;
        if body.len() > MAX_PAYLOAD_BYTES {
            return Err(GatewayError::Internal(anyhow::anyhow!(
                "the audit event is larger than the console accepts"
            )));
        }
        Ok(Self {
            kind,
            user,
            event_key: key.to_string(),
            body,
        })
    }

    pub fn chat_outcome(event: &AuditEvent) -> Result<Self> {
        Self::of(
            AuditKind::ChatOutcome,
            event.user_id,
            event.request_id,
            event,
        )
    }

    pub fn tool_approval(event: &ToolApprovalAuditEvent) -> Result<Self> {
        Self::of(
            AuditKind::ToolApproval,
            event.user_id,
            event.approval_id,
            event,
        )
    }

    pub fn session_delete(event: &SessionDeleteAuditEvent) -> Result<Self> {
        Self::of(
            AuditKind::SessionDelete,
            event.user_id,
            event.request_id,
            event,
        )
    }

    pub fn session_retention(event: &SessionRetentionAuditEvent) -> Result<Self> {
        Self::of(
            AuditKind::SessionRetention,
            UserId::new(Uuid::nil()),
            event.request_id,
            event,
        )
    }

    pub fn audit_dropped(event: &AuditDroppedEvent) -> Result<Self> {
        Self::of(
            AuditKind::AuditDropped,
            UserId::new(Uuid::nil()),
            event.request_id,
            event,
        )
    }

    #[must_use]
    pub const fn kind(&self) -> AuditKind {
        self.kind
    }

    #[must_use]
    pub const fn user(&self) -> UserId {
        self.user
    }

    #[must_use]
    pub fn event_key(&self) -> &str {
        &self.event_key
    }

    #[must_use]
    pub fn body(&self) -> &[u8] {
        &self.body
    }
}

fn aad(kind: AuditKind, key: &str) -> Vec<u8> {
    [
        b"ellmgate/audit-outbox/v1/".as_slice(),
        kind.as_str().as_bytes(),
        b"/",
        key.as_bytes(),
    ]
    .concat()
}

pub(crate) fn seal_body(kek: &RootKek, tenant: TenantId, record: &AuditRecord) -> Result<Sealed> {
    crypto::seal(
        kek,
        tenant,
        record.user,
        &aad(record.kind, &record.event_key),
        &record.body,
    )
    .map_err(GatewayError::Internal)
}

pub(crate) fn open_body(
    kek: &RootKek,
    tenant: TenantId,
    user: UserId,
    kind: AuditKind,
    key: &str,
    sealed: &Sealed,
) -> Result<Vec<u8>> {
    crypto::open(kek, tenant, user, &aad(kind, key), sealed).map_err(GatewayError::Internal)
}

pub struct AuditOutbox {
    db: Db,
    kek: Arc<RootKek>,
    tenant: TenantId,
    wake: Notify,
    approx_pending: AtomicI64,
}

#[derive(Clone, Default)]
pub struct AuditOutboxHandle(Option<Arc<AuditOutbox>>);

impl AuditOutboxHandle {
    #[must_use]
    pub fn new(outbox: Arc<AuditOutbox>) -> Self {
        Self(Some(outbox))
    }

    #[must_use]
    pub fn get(&self) -> Option<&AuditOutbox> {
        self.0.as_deref()
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Backlog {
    pub pending: i64,
    pub oldest_seconds: i64,
    pub parked: i64,
}

type DropRow = (String, String, i64, DateTime<Utc>, DateTime<Utc>);

impl AuditOutbox {
    #[must_use]
    pub fn new(db: Db, kek: Arc<RootKek>, tenant: TenantId) -> Self {
        Self {
            db,
            kek,
            tenant,
            wake: Notify::new(),
            approx_pending: AtomicI64::new(UNKNOWN_BACKLOG),
        }
    }

    #[must_use]
    pub fn tenant(&self) -> TenantId {
        self.tenant
    }

    pub fn wake(&self) {
        self.wake.notify_one();
    }

    pub(crate) fn kek(&self) -> &RootKek {
        &self.kek
    }

    pub(crate) async fn notified(&self) {
        self.wake.notified().await;
    }

    pub(crate) fn note_removed(&self) {
        let _ = self
            .approx_pending
            .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |current| {
                (current > 0).then(|| current - 1)
            });
    }

    fn note_added(&self) {
        let _ = self
            .approx_pending
            .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |current| {
                (current >= 0).then(|| current.saturating_add(1))
            });
    }

    fn needs_exact_count(&self) -> bool {
        let approx = self.approx_pending.load(Ordering::Relaxed);
        approx == UNKNOWN_BACKLOG || approx >= EXACT_COUNT_FROM
    }

    pub(crate) async fn worker_scope(&self) -> Result<ScopedDb<'_>> {
        let mut scoped = self
            .db
            .scope_raw(self.tenant, UserId::new(Uuid::nil()))
            .await?;
        sqlx::query(WORKER_SETTING_ON)
            .execute(scoped.tx().as_mut())
            .await?;
        Ok(scoped)
    }

    pub async fn enqueue(&self, record: AuditRecord) -> Result<()> {
        let result: Result<Admission> = async {
            let mut scoped = self.db.scope_raw(self.tenant, record.user).await?;
            let admission = self.write(&mut scoped, &record, false).await?;
            if admission == Admission::Stored {
                scoped.commit().await?;
            }
            Ok(admission)
        }
        .await;
        match result {
            Ok(Admission::Stored) => {
                self.observe(&record, None);
                self.note_added();
                self.wake();
                Ok(())
            }
            Ok(Admission::Full) => Err(self.refuse_full(&record).await),
            Err(error) => {
                self.observe(&record, Some(&error));
                Err(error)
            }
        }
    }

    pub async fn stage_in(&self, scoped: &mut ScopedDb<'_>, record: &AuditRecord) -> Result<()> {
        match self.write(scoped, record, false).await {
            Ok(Admission::Stored) => {
                self.observe(record, None);
                self.note_added();
                Ok(())
            }
            Ok(Admission::Full) => Err(self.refuse_full(record).await),
            Err(error) => {
                self.observe(record, Some(&error));
                Err(error)
            }
        }
    }

    fn observe(&self, record: &AuditRecord, failure: Option<&GatewayError>) {
        let Some(error) = failure else {
            metrics::AUDIT_ENQUEUED.fetch_add(1, Ordering::Relaxed);
            return;
        };
        metrics::AUDIT_ENQUEUE_FAILURES.fetch_add(1, Ordering::Relaxed);
        tracing::error!(
            event = "audit_outbox_write_failed",
            kind = record.kind.as_str(),
            event_key = %record.event_key,
            error = %error,
            "an audit event could not be written to the audit outbox"
        );
    }

    async fn write(
        &self,
        scoped: &mut ScopedDb<'_>,
        record: &AuditRecord,
        reserved: bool,
    ) -> Result<Admission> {
        let sealed = seal_body(&self.kek, self.tenant, record)?;
        sqlx::query(WORKER_SETTING_ON)
            .execute(scoped.tx().as_mut())
            .await?;
        if !reserved && self.needs_exact_count() {
            let backlog: i64 = sqlx::query_scalar(
                "SELECT count(*) FROM (SELECT 1 FROM gateway_audit_outbox WHERE tenant_id = $1 LIMIT $2) AS backlog",
            )
            .bind(self.tenant.as_uuid())
            .bind(MAX_PENDING)
            .fetch_one(scoped.tx().as_mut())
            .await?;
            self.approx_pending.store(backlog, Ordering::Relaxed);
            if backlog >= MAX_PENDING {
                sqlx::query(WORKER_SETTING_OFF)
                    .execute(scoped.tx().as_mut())
                    .await?;
                return Ok(Admission::Full);
            }
        }
        sqlx::query(
            "INSERT INTO gateway_audit_outbox (id, tenant_id, user_id, kind, event_key, payload_ct, payload_nonce) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (tenant_id, kind, event_key) DO NOTHING",
        )
        .bind(Uuid::now_v7())
        .bind(self.tenant.as_uuid())
        .bind(record.user.as_uuid())
        .bind(record.kind.as_str())
        .bind(&record.event_key)
        .bind(sealed.ciphertext)
        .bind(sealed.nonce.to_vec())
        .execute(scoped.tx().as_mut())
        .await?;
        sqlx::query(WORKER_SETTING_OFF)
            .execute(scoped.tx().as_mut())
            .await?;
        Ok(Admission::Stored)
    }

    async fn refuse_full(&self, record: &AuditRecord) -> GatewayError {
        metrics::AUDIT_REFUSED_FULL.fetch_add(1, Ordering::Relaxed);
        metrics::AUDIT_ENQUEUE_FAILURES.fetch_add(1, Ordering::Relaxed);
        tracing::error!(
            event = "audit_outbox_full",
            kind = record.kind.as_str(),
            event_key = %record.event_key,
            cap = MAX_PENDING,
            "the audit outbox is full; this audit event was not stored"
        );
        if let Err(error) = self.record_drop(record.kind, DropReason::OutboxFull).await {
            tracing::error!(
                event = "audit_drop_count_failed",
                kind = record.kind.as_str(),
                error = %error,
                "a refused audit event could not be counted for the console"
            );
        }
        GatewayError::AdminConsoleUnavailable
    }

    pub async fn record_drop(&self, kind: AuditKind, reason: DropReason) -> Result<()> {
        if kind.is_reserved() {
            return Ok(());
        }
        let mut scoped = self.worker_scope().await?;
        Self::count_drop(&mut scoped, self.tenant, kind, reason).await?;
        scoped.commit().await
    }

    pub(crate) async fn count_drop(
        scoped: &mut ScopedDb<'_>,
        tenant: TenantId,
        kind: AuditKind,
        reason: DropReason,
    ) -> Result<()> {
        if kind.is_reserved() {
            return Ok(());
        }
        sqlx::query(
            "INSERT INTO gateway_audit_drops (tenant_id, kind, reason, dropped, first_dropped_at, last_dropped_at)
             VALUES ($1, $2, $3, 1, now(), now())
             ON CONFLICT (tenant_id, kind, reason) DO UPDATE SET
                 dropped = least(gateway_audit_drops.dropped + 1, 9007199254740991),
                 last_dropped_at = greatest(gateway_audit_drops.last_dropped_at, excluded.last_dropped_at)",
        )
        .bind(tenant.as_uuid())
        .bind(kind.as_str())
        .bind(reason.as_str())
        .execute(scoped.tx().as_mut())
        .await?;
        Ok(())
    }

    pub async fn summarise_drops(&self) -> Result<Option<Uuid>> {
        let mut scoped = self.worker_scope().await?;
        let pending: Option<i32> = sqlx::query_scalar(
            "SELECT 1 FROM gateway_audit_outbox WHERE tenant_id = $1 AND kind = $2 LIMIT 1",
        )
        .bind(self.tenant.as_uuid())
        .bind(AuditKind::AuditDropped.as_str())
        .fetch_optional(scoped.tx().as_mut())
        .await?;
        if pending.is_some() {
            scoped.commit().await?;
            return Ok(None);
        }
        let rows: Vec<DropRow> = sqlx::query_as(
            "DELETE FROM gateway_audit_drops WHERE tenant_id = $1
             RETURNING kind, reason, dropped, first_dropped_at, last_dropped_at",
        )
        .bind(self.tenant.as_uuid())
        .fetch_all(scoped.tx().as_mut())
        .await?;
        let Some(event) = AuditDroppedEvent::summarise(Uuid::now_v7(), drop_entries(rows)) else {
            scoped.commit().await?;
            return Ok(None);
        };
        let record = AuditRecord::audit_dropped(&event)?;
        self.write(&mut scoped, &record, true).await?;
        scoped.commit().await?;
        metrics::AUDIT_DROP_SUMMARIES.fetch_add(1, Ordering::Relaxed);
        self.note_added();
        self.wake();
        tracing::error!(
            event = "audit_drop_summary_queued",
            dropped = event.dropped,
            "audit events were dropped; a summary is queued for the admin console"
        );
        Ok(Some(event.request_id))
    }

    pub async fn backlog_snapshot(&self) -> Result<Backlog> {
        let mut scoped = self.worker_scope().await?;
        let (pending, oldest_seconds, parked): (i64, i64, i64) = sqlx::query_as(
            "SELECT count(*), coalesce(extract(epoch FROM now() - min(created_at))::bigint, 0), count(*) FILTER (WHERE first_parked_at IS NOT NULL) FROM gateway_audit_outbox WHERE tenant_id = $1",
        )
        .bind(self.tenant.as_uuid())
        .fetch_one(scoped.tx().as_mut())
        .await?;
        scoped.commit().await?;
        Ok(Backlog {
            pending,
            oldest_seconds,
            parked,
        })
    }

    pub async fn backlog(&self) -> Result<(i64, i64)> {
        let snapshot = self.backlog_snapshot().await?;
        Ok((snapshot.pending, snapshot.oldest_seconds))
    }

    pub async fn refresh_backlog_metrics(&self) -> Result<()> {
        let snapshot = self.backlog_snapshot().await?;
        self.approx_pending
            .store(snapshot.pending.max(0), Ordering::Relaxed);
        metrics::AUDIT_PENDING.store(snapshot.pending.max(0).unsigned_abs(), Ordering::Relaxed);
        metrics::AUDIT_OLDEST_SECONDS.store(
            snapshot.oldest_seconds.max(0).unsigned_abs(),
            Ordering::Relaxed,
        );
        metrics::AUDIT_PARKED_PENDING
            .store(snapshot.parked.max(0).unsigned_abs(), Ordering::Relaxed);
        Ok(())
    }
}

fn drop_entries(rows: Vec<DropRow>) -> Vec<AuditDroppedEntry> {
    let mut entries: Vec<AuditDroppedEntry> = rows
        .into_iter()
        .map(|(kind, reason, dropped, first, last)| AuditDroppedEntry {
            kind,
            reason,
            dropped: dropped.max(1).unsigned_abs(),
            first_dropped_at: first,
            last_dropped_at: last,
        })
        .collect();
    entries.sort_by(|left, right| (&left.kind, &left.reason).cmp(&(&right.kind, &right.reason)));
    entries
}

#[path = "audit_outbox_delivery.rs"]
mod delivery;

pub use delivery::{
    BATCH_SIZE, CLAIM_LEASE_SECONDS, Delivery, DeliveryReport, MAX_PARKED_SECONDS, MissingRoute,
    PARKED_RETRY_SECONDS, POST_TIMEOUT, classify, retry_delay_seconds,
};

#[cfg(any(test, feature = "testing"))]
#[path = "audit_outbox_testing.rs"]
mod testing;

#[cfg(any(test, feature = "testing"))]
pub use testing::{DropCount, PendingAudit};

#[cfg(test)]
#[path = "audit_outbox_tests.rs"]
mod tests;
