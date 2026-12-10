use std::collections::BTreeMap;
use std::sync::{Arc, LazyLock, OnceLock};
use std::time::Duration;

use chrono::{DateTime, Utc};
use moka::future::Cache;
use tracing::{error, info, warn};
use uuid::Uuid;

use crate::admin::{
    AdminClient, SESSION_RETENTION_PURGE_ACTION, SESSION_RETENTION_SYSTEM_INITIATOR,
    SessionRetentionAuditEvent, SessionRetentionUserCount,
};
use crate::audit_outbox::{AuditOutbox, AuditRecord};
use crate::db::{Db, ScopedDb};
use crate::error::Result;
use crate::ids::{TenantId, UserId};
use gateway_core::session_export::{SessionExportDeletion, SessionExportPrincipal};

pub const SWEEP_INTERVAL: Duration = Duration::from_secs(60 * 60);
pub const PURGE_BATCH_SIZE: i64 = 500;
pub const MAX_AUDITED_USERS: usize = 1000;
const CAPACITY: u64 = 1024;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PurgeReport {
    pub total: u64,
    pub per_user: BTreeMap<Uuid, u64>,
    pub kept_on_hold: u64,
    pub kept_refused: u64,
    pub audited_in_batches: bool,
}

impl PurgeReport {
    fn absorb(&mut self, deleted_owners: Vec<Uuid>) {
        for owner in deleted_owners {
            self.total = self.total.saturating_add(1);
            let count = self.per_user.entry(owner).or_insert(0);
            *count = count.saturating_add(1);
        }
    }

    fn hold_one(&mut self) {
        self.kept_on_hold = self.kept_on_hold.saturating_add(1);
    }

    fn refuse_one(&mut self) {
        self.kept_refused = self.kept_refused.saturating_add(1);
    }

    fn merge(&mut self, batch: PurgeReport) {
        self.total = self.total.saturating_add(batch.total);
        for (owner, count) in batch.per_user {
            let entry = self.per_user.entry(owner).or_insert(0);
            *entry = entry.saturating_add(count);
        }
    }

    fn of_owners(owners: Vec<Uuid>) -> Self {
        let mut report = Self::default();
        report.absorb(owners);
        report
    }
}

#[derive(Clone, Copy)]
pub struct BatchAudit<'a> {
    outbox: &'a AuditOutbox,
    sweep: Uuid,
    cutoff: DateTime<Utc>,
    retention_days: u32,
}

impl<'a> BatchAudit<'a> {
    #[must_use]
    pub fn new(
        outbox: &'a AuditOutbox,
        sweep: Uuid,
        cutoff: DateTime<Utc>,
        retention_days: u32,
    ) -> Self {
        Self {
            outbox,
            sweep,
            cutoff,
            retention_days,
        }
    }

    #[must_use]
    pub fn event_key(&self, batch: u64) -> Uuid {
        Uuid::new_v5(&self.sweep, &batch.to_be_bytes())
    }

    async fn stage(
        &self,
        scoped: &mut ScopedDb<'_>,
        batch: u64,
        report: &PurgeReport,
    ) -> Result<()> {
        if report.total == 0 {
            return Ok(());
        }
        let event = retention_batch_event(
            self.event_key(batch),
            self.cutoff,
            self.retention_days,
            report,
        );
        self.outbox
            .stage_in(scoped, &AuditRecord::session_retention(&event)?)
            .await
    }
}

#[derive(Debug, Clone, Copy)]
struct ExpiredShare {
    session: Uuid,
    owner: Uuid,
    updated_at: DateTime<Utc>,
    export: Uuid,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SharedOutcome {
    Deleted,
    Held,
    Touched,
    Refused,
    ConsoleDown,
}

#[derive(Clone)]
pub struct SessionRetentionSweeper {
    swept: Cache<TenantId, ()>,
    outbox: Arc<OnceLock<Arc<AuditOutbox>>>,
}

impl Default for SessionRetentionSweeper {
    fn default() -> Self {
        Self::with_interval(SWEEP_INTERVAL)
    }
}

impl SessionRetentionSweeper {
    pub fn with_interval(interval: Duration) -> Self {
        Self {
            swept: Cache::builder()
                .max_capacity(CAPACITY)
                .time_to_live(interval)
                .build(),
            outbox: Arc::new(OnceLock::new()),
        }
    }

    pub fn attach_outbox(&self, outbox: Arc<AuditOutbox>) {
        if self.outbox.set(outbox).is_err() {
            warn!("the session retention sweeper already has an audit outbox");
        }
    }

    pub async fn claim(&self, tenant: TenantId) -> bool {
        self.swept.entry(tenant).or_insert(()).await.is_fresh()
    }

    pub async fn sweep(
        &self,
        db: &Db,
        admin: &dyn AdminClient,
        tenant: TenantId,
        now: DateTime<Utc>,
        keep: &[Uuid],
    ) -> Result<PurgeReport> {
        if !self.claim(tenant).await {
            return Ok(PurgeReport::default());
        }
        let policy = match admin.context_policy(tenant).await {
            Ok(policy) => policy,
            Err(error) => {
                warn!(
                    tenant = %tenant,
                    error = %error,
                    "context policy could not be fetched fresh; skipping the session retention purge"
                );
                return Ok(PurgeReport::default());
            }
        };
        let Some(days) = policy
            .session_retention_days()
            .filter(|days| (1..=3650).contains(days))
        else {
            return Ok(PurgeReport::default());
        };
        let Some(cutoff) = retention_cutoff(Some(days), now) else {
            return Ok(PurgeReport::default());
        };
        let audit = self
            .outbox
            .get()
            .map(|outbox| BatchAudit::new(outbox, Uuid::now_v7(), cutoff, days));
        let report = purge_expired_sessions(db, admin, tenant, cutoff, keep, audit).await?;
        if let Some(audit) = audit.filter(|_| report.total > 0) {
            audit.outbox.wake();
        }
        if report.kept_refused > 0 {
            warn!(
                tenant = %tenant,
                kept = report.kept_refused,
                "expired shared gateway sessions kept because the console refused to release their shared copy"
            );
        }
        if report.kept_on_hold > 0 {
            info!(
                tenant = %tenant,
                kept = report.kept_on_hold,
                "expired gateway sessions kept because their shared copy is on legal hold"
            );
        }
        if report.total > 0 && !report.audited_in_batches {
            info!(tenant = %tenant, purged = report.total, "expired gateway sessions purged");
            let event = retention_audit_event(cutoff, days, &report);
            record_retention_audit(admin, event).await;
        } else if report.total > 0 {
            info!(tenant = %tenant, purged = report.total, "expired gateway sessions purged and audited per batch");
        }
        Ok(report)
    }
}

pub fn retention_cutoff(days: Option<u32>, now: DateTime<Utc>) -> Option<DateTime<Utc>> {
    let days = days.filter(|days| (1..=3650).contains(days))?;
    now.checked_sub_signed(chrono::Duration::days(i64::from(days)))
}

pub async fn purge_expired_sessions(
    db: &Db,
    admin: &dyn AdminClient,
    tenant: TenantId,
    cutoff: DateTime<Utc>,
    keep: &[Uuid],
    audit: Option<BatchAudit<'_>>,
) -> Result<PurgeReport> {
    let mut batches = 0u64;
    let unshared = purge_unshared_sessions(db, tenant, cutoff, keep, audit, &mut batches).await?;
    let purge = SharedPurge {
        db,
        admin,
        tenant,
        cutoff,
        audit,
        batch: 0,
    };
    let mut report = purge_shared_sessions(purge, keep, unshared, &mut batches).await?;
    report.audited_in_batches = audit.is_some();
    Ok(report)
}

async fn purge_unshared_sessions(
    db: &Db,
    tenant: TenantId,
    cutoff: DateTime<Utc>,
    keep: &[Uuid],
    audit: Option<BatchAudit<'_>>,
    batches: &mut u64,
) -> Result<PurgeReport> {
    let mut report = PurgeReport::default();
    loop {
        let mut scoped = db.scope_session_retention_purge(tenant, cutoff).await?;
        let owners: Vec<Uuid> = sqlx::query_scalar(
            "DELETE FROM chat_sessions
             WHERE id IN (
                 SELECT id FROM chat_sessions
                 WHERE updated_at < $1
                   AND NOT (id = ANY($3))
                   AND NOT EXISTS (
                       SELECT 1 FROM chat_shares WHERE chat_shares.session_id = chat_sessions.id
                   )
                 ORDER BY updated_at
                 LIMIT $2
             )
             RETURNING user_id",
        )
        .bind(cutoff)
        .bind(PURGE_BATCH_SIZE)
        .bind(keep)
        .fetch_all(scoped.tx().as_mut())
        .await?;
        let deleted = owners.len() as u64;
        let batch = PurgeReport::of_owners(owners);
        if let Some(audit) = audit {
            audit.stage(&mut scoped, *batches, &batch).await?;
        }
        scoped.commit().await?;
        *batches = batches.saturating_add(1);
        report.merge(batch);
        if deleted < PURGE_BATCH_SIZE as u64 {
            return Ok(report);
        }
    }
}

async fn purge_shared_sessions(
    purge: SharedPurge<'_>,
    keep: &[Uuid],
    start: PurgeReport,
    batches: &mut u64,
) -> Result<PurgeReport> {
    let mut report = start;
    let mut after: Option<(DateTime<Utc>, Uuid)> = None;
    loop {
        let batch = expired_shares_after(purge.db, purge.tenant, purge.cutoff, keep, after).await?;
        for share in &batch {
            let numbered = SharedPurge {
                batch: *batches,
                ..purge
            };
            match numbered.run(share).await? {
                SharedOutcome::Deleted => {
                    *batches = batches.saturating_add(1);
                    report.absorb(vec![share.owner]);
                }
                SharedOutcome::Held => report.hold_one(),
                SharedOutcome::Refused => report.refuse_one(),
                SharedOutcome::Touched => {}
                SharedOutcome::ConsoleDown => return Ok(report),
            }
        }
        if batch.len() < PURGE_BATCH_SIZE as usize {
            return Ok(report);
        }
        after = batch.last().map(|share| (share.updated_at, share.session));
    }
}

async fn expired_shares_after(
    db: &Db,
    tenant: TenantId,
    cutoff: DateTime<Utc>,
    keep: &[Uuid],
    after: Option<(DateTime<Utc>, Uuid)>,
) -> Result<Vec<ExpiredShare>> {
    let mut scoped = db.scope_session_retention_purge(tenant, cutoff).await?;
    let rows: Vec<(Uuid, Uuid, DateTime<Utc>, Uuid)> = sqlx::query_as(
        "SELECT s.id, s.user_id, s.updated_at, c.export_id
         FROM chat_sessions s
         JOIN chat_shares c ON c.session_id = s.id
         WHERE s.updated_at < $1
           AND NOT (s.id = ANY($3))
           AND ($4::timestamptz IS NULL OR (s.updated_at, s.id) > ($4, $5))
         ORDER BY s.updated_at, s.id
         LIMIT $2",
    )
    .bind(cutoff)
    .bind(PURGE_BATCH_SIZE)
    .bind(keep)
    .bind(after.map(|(at, _)| at))
    .bind(after.map_or(Uuid::nil(), |(_, id)| id))
    .fetch_all(scoped.tx().as_mut())
    .await?;
    scoped.commit().await?;
    Ok(rows
        .into_iter()
        .map(|(session, owner, updated_at, export)| ExpiredShare {
            session,
            owner,
            updated_at,
            export,
        })
        .collect())
}

#[derive(Clone, Copy)]
struct SharedPurge<'a> {
    db: &'a Db,
    admin: &'a dyn AdminClient,
    tenant: TenantId,
    cutoff: DateTime<Utc>,
    audit: Option<BatchAudit<'a>>,
    batch: u64,
}

impl SharedPurge<'_> {
    async fn run(&self, share: &ExpiredShare) -> Result<SharedOutcome> {
        let owner = SessionExportPrincipal::new(share.owner, None, &[]);
        match self.admin.delete_session_export(share.export, &owner).await {
            Ok(SessionExportDeletion::LegalHold) => Ok(SharedOutcome::Held),
            Ok(SessionExportDeletion::Deleted | SessionExportDeletion::NotFound) => {
                self.delete_released(share).await
            }
            Ok(SessionExportDeletion::Refused { status }) => {
                warn!(
                    tenant = %self.tenant,
                    export = %share.export,
                    status,
                    "the console refused to release this expired shared copy; the chat is kept and the sweep continues"
                );
                Ok(SharedOutcome::Refused)
            }
            Err(error) => {
                warn!(
                    tenant = %self.tenant,
                    error = %error,
                    "the console could not release an expired shared copy; shared sessions wait for the next sweep"
                );
                Ok(SharedOutcome::ConsoleDown)
            }
        }
    }

    async fn delete_released(&self, share: &ExpiredShare) -> Result<SharedOutcome> {
        let mut scoped = self
            .db
            .scope_session_retention_purge(self.tenant, self.cutoff)
            .await?;
        let deleted = sqlx::query("DELETE FROM chat_sessions WHERE id = $1")
            .bind(share.session)
            .execute(scoped.tx().as_mut())
            .await?
            .rows_affected();
        if deleted == 0 {
            scoped.commit().await?;
            self.forget_released_share(share).await?;
            return Ok(SharedOutcome::Touched);
        }
        if let Some(audit) = self.audit {
            let report = PurgeReport::of_owners(vec![share.owner]);
            audit.stage(&mut scoped, self.batch, &report).await?;
        }
        scoped.commit().await?;
        Ok(SharedOutcome::Deleted)
    }

    async fn forget_released_share(&self, share: &ExpiredShare) -> Result<()> {
        let mut scoped = self
            .db
            .scope_raw(self.tenant, UserId::new(share.owner))
            .await?;
        sqlx::query("DELETE FROM chat_shares WHERE export_id = $1 AND owner_user_id = $2")
            .bind(share.export)
            .bind(share.owner)
            .execute(scoped.tx().as_mut())
            .await?;
        scoped.commit().await?;
        info!(
            tenant = %self.tenant,
            export = %share.export,
            "a released shared copy's chat changed after the cutoff; the chat is kept and its share removed"
        );
        Ok(())
    }
}

pub fn retention_audit_event(
    cutoff: DateTime<Utc>,
    retention_days: u32,
    report: &PurgeReport,
) -> SessionRetentionAuditEvent {
    retention_batch_event(Uuid::now_v7(), cutoff, retention_days, report)
}

pub fn retention_batch_event(
    request_id: Uuid,
    cutoff: DateTime<Utc>,
    retention_days: u32,
    report: &PurgeReport,
) -> SessionRetentionAuditEvent {
    let users: Vec<SessionRetentionUserCount> = report
        .per_user
        .iter()
        .take(MAX_AUDITED_USERS)
        .map(|(user, count)| SessionRetentionUserCount {
            user_id: UserId::new(*user),
            sessions_purged: *count,
        })
        .collect();
    SessionRetentionAuditEvent {
        request_id,
        action: SESSION_RETENTION_PURGE_ACTION.to_string(),
        initiated_by: SESSION_RETENTION_SYSTEM_INITIATOR.to_string(),
        cutoff,
        retention_days,
        sessions_purged: report.total,
        users_truncated: report.per_user.len() > users.len(),
        users,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuditDelivery {
    Recorded,
    Lost,
}

pub async fn record_retention_audit(
    admin: &dyn AdminClient,
    event: SessionRetentionAuditEvent,
) -> AuditDelivery {
    let purged = event.sessions_purged;
    match admin.post_session_retention_audit(event).await {
        Ok(()) => AuditDelivery::Recorded,
        Err(failure) => {
            error!(
                event = "session_retention_audit_lost",
                purged,
                error = %failure,
                "the session retention audit could not be recorded"
            );
            AuditDelivery::Lost
        }
    }
}

static SHARED: LazyLock<SessionRetentionSweeper> = LazyLock::new(SessionRetentionSweeper::default);

pub fn shared() -> &'static SessionRetentionSweeper {
    &SHARED
}

pub fn spawn_sweep(
    db: Db,
    admin: Arc<dyn AdminClient>,
    tenant: TenantId,
    current_session: Option<Uuid>,
) {
    crate::lifecycle::spawn_tracked(async move {
        let keep: Vec<Uuid> = current_session.into_iter().collect();
        if let Err(error) = shared()
            .sweep(&db, admin.as_ref(), tenant, crate::clock::now(), &keep)
            .await
        {
            warn!(tenant = %tenant, error = %error, "session retention sweep failed");
        }
    });
}

#[cfg(test)]
#[path = "session_retention_tests.rs"]
mod tests;
