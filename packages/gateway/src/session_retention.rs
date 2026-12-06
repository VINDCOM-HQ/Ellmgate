use std::collections::BTreeMap;
use std::sync::{Arc, LazyLock};
use std::time::Duration;

use chrono::{DateTime, Utc};
use moka::future::Cache;
use tracing::{error, info, warn};
use uuid::Uuid;

use crate::admin::{
    AdminClient, SESSION_RETENTION_PURGE_ACTION, SESSION_RETENTION_SYSTEM_INITIATOR,
    SessionRetentionAuditEvent, SessionRetentionUserCount,
};
use crate::db::Db;
use crate::error::{GatewayError, Result};
use crate::ids::{TenantId, UserId};

pub const SWEEP_INTERVAL: Duration = Duration::from_secs(60 * 60);
pub const PURGE_BATCH_SIZE: i64 = 500;
pub const MAX_AUDITED_USERS: usize = 1000;
pub const AUDIT_RETRY_BACKOFF: [Duration; 3] = [
    Duration::from_secs(1),
    Duration::from_secs(4),
    Duration::from_secs(16),
];
const CAPACITY: u64 = 1024;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PurgeReport {
    pub total: u64,
    pub per_user: BTreeMap<Uuid, u64>,
}

impl PurgeReport {
    fn absorb(&mut self, deleted_owners: Vec<Uuid>) {
        for owner in deleted_owners {
            self.total = self.total.saturating_add(1);
            let count = self.per_user.entry(owner).or_insert(0);
            *count = count.saturating_add(1);
        }
    }
}

#[derive(Clone)]
pub struct SessionRetentionSweeper {
    swept: Cache<TenantId, ()>,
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
        self.sweep_with_backoff(db, admin, tenant, now, keep, &AUDIT_RETRY_BACKOFF)
            .await
    }

    pub async fn sweep_with_backoff(
        &self,
        db: &Db,
        admin: &dyn AdminClient,
        tenant: TenantId,
        now: DateTime<Utc>,
        keep: &[Uuid],
        backoff: &[Duration],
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
        let report = purge_expired_sessions(db, tenant, cutoff, keep).await?;
        if report.total > 0 {
            info!(tenant = %tenant, purged = report.total, "expired gateway sessions purged");
            let event = retention_audit_event(cutoff, days, &report);
            deliver_retention_audit(admin, event, backoff).await;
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
    tenant: TenantId,
    cutoff: DateTime<Utc>,
    keep: &[Uuid],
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
        scoped.commit().await?;
        let deleted = owners.len() as u64;
        report.absorb(owners);
        if deleted < PURGE_BATCH_SIZE as u64 {
            return Ok(report);
        }
    }
}

pub fn retention_audit_event(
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
        request_id: Uuid::now_v7(),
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
    Delivered,
    Lost,
}

pub async fn deliver_retention_audit(
    admin: &dyn AdminClient,
    event: SessionRetentionAuditEvent,
    backoff: &[Duration],
) -> AuditDelivery {
    let mut delays = backoff.iter();
    loop {
        match admin.post_session_retention_audit(event.clone()).await {
            Ok(()) => return AuditDelivery::Delivered,
            Err(GatewayError::NotFound) => {
                error!(
                    purged = event.sessions_purged,
                    "the admin console has no session retention audit route; the audit was not delivered"
                );
                return AuditDelivery::Lost;
            }
            Err(failure) => match delays.next() {
                Some(delay) => {
                    warn!(error = %failure, "session retention audit delivery failed; retrying");
                    tokio::time::sleep(*delay).await;
                }
                None => {
                    error!(
                        purged = event.sessions_purged,
                        error = %failure,
                        "session retention audit could not be delivered after retries"
                    );
                    return AuditDelivery::Lost;
                }
            },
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
