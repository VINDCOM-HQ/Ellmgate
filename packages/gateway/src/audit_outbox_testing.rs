use uuid::Uuid;

use super::{AuditKind, AuditOutbox, AuditRecord, open_body};
use crate::crypto::Sealed;
use crate::error::{GatewayError, Result};
use crate::ids::UserId;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DropCount {
    pub kind: String,
    pub reason: String,
    pub dropped: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingAudit {
    pub record: AuditRecord,
    pub attempts: i32,
    pub due_in_seconds: i64,
}

type PendingRow = (Uuid, String, String, Vec<u8>, Vec<u8>, i32, i64);

impl AuditOutbox {
    pub async fn pending_for_tests(&self) -> Result<Vec<PendingAudit>> {
        let mut scoped = self.worker_scope().await?;
        let rows: Vec<PendingRow> = sqlx::query_as(
            "SELECT user_id, kind, event_key, payload_ct, payload_nonce, attempts, extract(epoch FROM next_attempt_at - now())::bigint FROM gateway_audit_outbox WHERE tenant_id = $1 ORDER BY created_at",
        )
        .bind(self.tenant.as_uuid())
        .fetch_all(scoped.tx().as_mut())
        .await?;
        scoped.commit().await?;
        rows.into_iter()
            .map(|(user, kind, key, ciphertext, nonce, attempts, due)| {
                let kind = AuditKind::parse(&kind).ok_or(GatewayError::AdminConsoleUnavailable)?;
                let nonce = <[u8; 12]>::try_from(nonce)
                    .map_err(|_| GatewayError::AdminConsoleUnavailable)?;
                let user = UserId::new(user);
                let sealed = Sealed { ciphertext, nonce };
                let body = open_body(&self.kek, self.tenant, user, kind, &key, &sealed)?;
                Ok(PendingAudit {
                    record: AuditRecord {
                        kind,
                        user,
                        event_key: key,
                        body,
                    },
                    attempts,
                    due_in_seconds: due,
                })
            })
            .collect()
    }

    pub async fn make_due_for_tests(&self) -> Result<()> {
        let mut scoped = self.worker_scope().await?;
        sqlx::query("UPDATE gateway_audit_outbox SET next_attempt_at = now() WHERE tenant_id = $1")
            .bind(self.tenant.as_uuid())
            .execute(scoped.tx().as_mut())
            .await?;
        scoped.commit().await
    }

    pub async fn clear_for_tests(&self) -> Result<()> {
        let mut scoped = self.worker_scope().await?;
        sqlx::query("DELETE FROM gateway_audit_outbox WHERE tenant_id = $1")
            .bind(self.tenant.as_uuid())
            .execute(scoped.tx().as_mut())
            .await?;
        sqlx::query("DELETE FROM gateway_audit_drops WHERE tenant_id = $1")
            .bind(self.tenant.as_uuid())
            .execute(scoped.tx().as_mut())
            .await?;
        scoped.commit().await?;
        self.approx_pending
            .store(super::UNKNOWN_BACKLOG, std::sync::atomic::Ordering::Relaxed);
        Ok(())
    }

    pub async fn park_since_for_tests(&self, seconds_ago: i64) -> Result<()> {
        let mut scoped = self.worker_scope().await?;
        sqlx::query(
            "UPDATE gateway_audit_outbox SET first_parked_at = now() - ($2 * interval '1 second'), next_attempt_at = now() WHERE tenant_id = $1",
        )
        .bind(self.tenant.as_uuid())
        .bind(seconds_ago)
        .execute(scoped.tx().as_mut())
        .await?;
        scoped.commit().await
    }

    pub async fn drops_for_tests(&self) -> Result<Vec<DropCount>> {
        let mut scoped = self.worker_scope().await?;
        let rows: Vec<(String, String, i64)> = sqlx::query_as(
            "SELECT kind, reason, dropped FROM gateway_audit_drops WHERE tenant_id = $1 ORDER BY kind, reason",
        )
        .bind(self.tenant.as_uuid())
        .fetch_all(scoped.tx().as_mut())
        .await?;
        scoped.commit().await?;
        Ok(rows
            .into_iter()
            .map(|(kind, reason, dropped)| DropCount {
                kind,
                reason,
                dropped,
            })
            .collect())
    }
}
