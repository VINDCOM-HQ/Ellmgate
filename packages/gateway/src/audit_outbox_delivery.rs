use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant, SystemTime};

use chrono::{DateTime, Utc};
use reqwest::StatusCode;
use secrecy::{ExposeSecret, SecretString};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use super::{AuditKind, AuditOutbox, DropReason, open_body};
use crate::admin::{AcceptedCount, DataEnvelope};
use crate::crypto::Sealed;
use crate::error::Result;
use crate::ids::UserId;
use crate::operational_metrics as metrics;
use crate::usage_delivery::{IDEMPOTENCY_KEY_HEADER, jittered};

pub const BATCH_SIZE: i64 = 25;
pub const POST_TIMEOUT: Duration = Duration::from_secs(10);
pub const CLAIM_LEASE_SECONDS: i64 = 300;
pub const PARKED_RETRY_SECONDS: i64 = 6 * 60 * 60;
pub const MAX_PARKED_SECONDS: i64 = 7 * 24 * 60 * 60;
const PER_ROW_REJECTIONS: [u16; 3] = [400, 413, 422];
const MAX_BACKOFF_SECONDS: i64 = 300;
const MAX_RETRY_AFTER_SECONDS: u64 = 3600;
const IDLE_POLL: Duration = Duration::from_secs(2);
const BACKLOG_PROBE_EVERY: Duration = Duration::from_secs(15);
const KEY_REUSED_CODE: &str = "idempotency_key_reused";
const ERROR_CODE_HEADER: &str = "x-ellmgate-error-code";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Delivery {
    Delivered,
    Retry { retry_after: Option<Duration> },
    Rejected { status: u16 },
    Unreadable,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MissingRoute {
    Retry,
    Park,
}

impl AuditKind {
    #[must_use]
    pub const fn missing_route(self) -> MissingRoute {
        if self.is_reserved() {
            MissingRoute::Park
        } else {
            MissingRoute::Retry
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct DeliveryReport {
    pub claimed: usize,
    pub delivered: usize,
    pub parked: usize,
    pub dropped: usize,
    pub deferred: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Settled {
    Removed,
    Kept,
    Dropped,
}

type ClaimedRow = (
    Uuid,
    Uuid,
    String,
    String,
    Vec<u8>,
    Vec<u8>,
    i32,
    DateTime<Utc>,
    Option<DateTime<Utc>>,
);

struct Claimed {
    id: Uuid,
    user: UserId,
    kind: Option<AuditKind>,
    key: String,
    sealed: Option<Sealed>,
    attempts: i32,
    created_at: DateTime<Utc>,
    first_parked_at: Option<DateTime<Utc>>,
}

impl Claimed {
    fn parked_too_long(&self, now: DateTime<Utc>) -> bool {
        let droppable = self.kind.is_some_and(|kind| !kind.is_reserved());
        droppable
            && self
                .first_parked_at
                .is_some_and(|since| (now - since).num_seconds() >= MAX_PARKED_SECONDS)
    }
}

impl From<ClaimedRow> for Claimed {
    fn from(row: ClaimedRow) -> Self {
        let (id, user, kind, key, ciphertext, nonce, attempts, created_at, first_parked_at) = row;
        let sealed = <[u8; 12]>::try_from(nonce)
            .ok()
            .map(|nonce| Sealed { ciphertext, nonce });
        Self {
            id,
            user: UserId::new(user),
            kind: AuditKind::parse(&kind),
            key,
            sealed,
            attempts,
            created_at,
            first_parked_at,
        }
    }
}

#[must_use]
pub fn retry_delay_seconds(attempts: i32, delivery: &Delivery) -> i64 {
    match delivery {
        Delivery::Delivered => 0,
        Delivery::Rejected { .. } | Delivery::Unreadable => PARKED_RETRY_SECONDS,
        Delivery::Retry {
            retry_after: Some(wait),
        } => i64::try_from(wait.as_secs().clamp(1, MAX_RETRY_AFTER_SECONDS))
            .unwrap_or(MAX_BACKOFF_SECONDS),
        Delivery::Retry { retry_after: None } => {
            let base = (1i64 << attempts.clamp(0, 8)).min(MAX_BACKOFF_SECONDS);
            let wait = jittered(Duration::from_secs(base.unsigned_abs()));
            i64::try_from(wait.as_secs())
                .unwrap_or(MAX_BACKOFF_SECONDS)
                .max(1)
        }
    }
}

#[must_use]
pub fn classify(
    status: StatusCode,
    code: Option<&str>,
    retry_after: Option<Duration>,
    missing_route: MissingRoute,
) -> Delivery {
    let rejected = Delivery::Rejected {
        status: status.as_u16(),
    };
    if PER_ROW_REJECTIONS.contains(&status.as_u16())
        || (status == StatusCode::CONFLICT && code == Some(KEY_REUSED_CODE))
        || (status == StatusCode::NOT_FOUND && missing_route == MissingRoute::Park)
    {
        return rejected;
    }
    if status.is_client_error() || status.is_server_error() {
        return Delivery::Retry { retry_after };
    }
    rejected
}

async fn answer(response: reqwest::Response, missing_route: MissingRoute) -> Delivery {
    let status = response.status();
    if status == StatusCode::OK || status == StatusCode::ACCEPTED {
        return match response.json::<DataEnvelope<AcceptedCount>>().await {
            Ok(_) => Delivery::Delivered,
            Err(_) => Delivery::Retry { retry_after: None },
        };
    }
    let code = response
        .headers()
        .get(ERROR_CODE_HEADER)
        .and_then(|value| value.to_str().ok());
    let retry_after = crate::retry_after::from_headers(response.headers(), SystemTime::now());
    classify(status, code, retry_after, missing_route)
}

pub(crate) async fn post(
    http: &reqwest::Client,
    url: &str,
    bearer: &str,
    key: &str,
    body: Vec<u8>,
    missing_route: MissingRoute,
) -> Delivery {
    let request = crate::request_correlation::house(http.post(url))
        .timeout(POST_TIMEOUT)
        .header("authorization", bearer)
        .header(IDEMPOTENCY_KEY_HEADER, key)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .body(body);
    match request.send().await {
        Ok(response) => answer(response, missing_route).await,
        Err(_) => Delivery::Retry { retry_after: None },
    }
}

impl AuditOutbox {
    async fn claim(&self) -> Result<Vec<Claimed>> {
        let mut scoped = self.worker_scope().await?;
        let rows: Vec<ClaimedRow> = sqlx::query_as(
            "WITH due AS (
                 SELECT id FROM gateway_audit_outbox
                 WHERE tenant_id = $1 AND next_attempt_at <= now()
                 ORDER BY next_attempt_at, created_at
                 LIMIT $2
                 FOR UPDATE SKIP LOCKED
             )
             UPDATE gateway_audit_outbox AS o
             SET next_attempt_at = now() + ($3 * interval '1 second')
             FROM due
             WHERE o.id = due.id AND o.tenant_id = $1
             RETURNING o.id, o.user_id, o.kind, o.event_key, o.payload_ct, o.payload_nonce, o.attempts, o.created_at, o.first_parked_at",
        )
        .bind(self.tenant.as_uuid())
        .bind(BATCH_SIZE)
        .bind(CLAIM_LEASE_SECONDS)
        .fetch_all(scoped.tx().as_mut())
        .await?;
        scoped.commit().await?;
        let mut claimed: Vec<Claimed> = rows.into_iter().map(Claimed::from).collect();
        claimed.sort_by_key(|row| row.created_at);
        Ok(claimed)
    }

    async fn settle(&self, row: &Claimed, delay: i64, delivery: &Delivery) -> Result<Settled> {
        let mut scoped = self.worker_scope().await?;
        let parked = matches!(delivery, Delivery::Rejected { .. } | Delivery::Unreadable);
        let remove =
            *delivery == Delivery::Delivered || (parked && row.parked_too_long(Utc::now()));
        let settled = if remove {
            sqlx::query("DELETE FROM gateway_audit_outbox WHERE id = $1 AND tenant_id = $2")
                .bind(row.id)
                .bind(self.tenant.as_uuid())
                .execute(scoped.tx().as_mut())
                .await?;
            match (parked, row.kind) {
                (true, Some(kind)) => {
                    Self::count_drop(&mut scoped, self.tenant, kind, DropReason::Undeliverable)
                        .await?;
                    Settled::Dropped
                }
                _ => Settled::Removed,
            }
        } else {
            sqlx::query(
                "UPDATE gateway_audit_outbox SET attempts = least(attempts + 1, 1000000), next_attempt_at = now() + ($2 * interval '1 second'), first_parked_at = CASE WHEN $4 THEN coalesce(first_parked_at, now()) ELSE NULL END WHERE id = $1 AND tenant_id = $3",
            )
            .bind(row.id)
            .bind(delay)
            .bind(self.tenant.as_uuid())
            .bind(parked)
            .execute(scoped.tx().as_mut())
            .await?;
            Settled::Kept
        };
        scoped.commit().await?;
        if settled != Settled::Kept {
            self.note_removed();
        }
        Ok(settled)
    }

    async fn defer(&self, ids: &[Uuid], delay: i64) -> Result<()> {
        if ids.is_empty() {
            return Ok(());
        }
        let mut scoped = self.worker_scope().await?;
        sqlx::query(
            "UPDATE gateway_audit_outbox SET next_attempt_at = now() + ($2 * interval '1 second') WHERE tenant_id = $1 AND id = ANY($3)",
        )
        .bind(self.tenant.as_uuid())
        .bind(delay)
        .bind(ids)
        .execute(scoped.tx().as_mut())
        .await?;
        scoped.commit().await
    }

    async fn deliver_row(
        &self,
        http: &reqwest::Client,
        base_url: &str,
        bearer: &str,
        row: &Claimed,
    ) -> Delivery {
        let (Some(kind), Some(sealed)) = (row.kind, row.sealed.as_ref()) else {
            return Delivery::Unreadable;
        };
        let Ok(body) = open_body(self.kek(), self.tenant, row.user, kind, &row.key, sealed) else {
            return Delivery::Unreadable;
        };
        let url = format!("{base_url}{}", kind.console_path());
        post(http, &url, bearer, &row.key, body, kind.missing_route()).await
    }

    fn report_dropped(row: &Claimed, delivery: &Delivery) {
        metrics::AUDIT_DROPPED_UNDELIVERABLE.fetch_add(1, Ordering::Relaxed);
        let kind = row.kind.map_or("unknown", AuditKind::as_str);
        let status = match delivery {
            Delivery::Rejected { status } => Some(*status),
            _ => None,
        };
        tracing::error!(
            event = "audit_event_dropped",
            kind,
            status,
            attempts = row.attempts,
            parked_for_seconds = MAX_PARKED_SECONDS,
            "an audit event the admin console kept refusing was dropped and counted for the console"
        );
    }

    fn report_parked(row: &Claimed, delivery: &Delivery) {
        metrics::AUDIT_PARKED.fetch_add(1, Ordering::Relaxed);
        let kind = row.kind.map_or("unknown", AuditKind::as_str);
        match delivery {
            Delivery::Rejected { status } => tracing::warn!(
                event = "audit_event_parked",
                kind,
                status,
                attempts = row.attempts,
                retry_in_seconds = PARKED_RETRY_SECONDS,
                "the admin console rejected an audit event; it is kept and retried later"
            ),
            _ => tracing::error!(
                event = "audit_outbox_unreadable",
                kind,
                attempts = row.attempts,
                retry_in_seconds = PARKED_RETRY_SECONDS,
                "an audit outbox row could not be opened; it is kept and retried later"
            ),
        }
    }

    pub async fn deliver_batch(
        &self,
        http: &reqwest::Client,
        base_url: &str,
        bearer: &str,
        shutdown: &CancellationToken,
    ) -> Result<DeliveryReport> {
        let rows = self.claim().await?;
        let mut report = DeliveryReport {
            claimed: rows.len(),
            ..DeliveryReport::default()
        };
        let mut pending = rows.into_iter();
        while let Some(row) = pending.next() {
            if shutdown.is_cancelled() {
                let rest: Vec<Uuid> = std::iter::once(row.id)
                    .chain(pending.map(|later| later.id))
                    .collect();
                report.deferred += rest.len();
                self.defer(&rest, 0).await?;
                break;
            }
            let delivery = self.deliver_row(http, base_url, bearer, &row).await;
            let delay = retry_delay_seconds(row.attempts, &delivery);
            let settled = self.settle(&row, delay, &delivery).await?;
            match delivery {
                Delivery::Delivered => {
                    metrics::AUDIT_DELIVERED.fetch_add(1, Ordering::Relaxed);
                    report.delivered += 1;
                }
                Delivery::Rejected { .. } | Delivery::Unreadable if settled == Settled::Dropped => {
                    metrics::AUDIT_DELIVERY_FAILURES.fetch_add(1, Ordering::Relaxed);
                    Self::report_dropped(&row, &delivery);
                    report.dropped += 1;
                }
                Delivery::Rejected { .. } | Delivery::Unreadable => {
                    metrics::AUDIT_DELIVERY_FAILURES.fetch_add(1, Ordering::Relaxed);
                    Self::report_parked(&row, &delivery);
                    report.parked += 1;
                }
                Delivery::Retry { .. } => {
                    metrics::AUDIT_DELIVERY_FAILURES.fetch_add(1, Ordering::Relaxed);
                    let rest: Vec<Uuid> = pending.map(|later| later.id).collect();
                    report.deferred += rest.len();
                    self.defer(&rest, delay).await?;
                    break;
                }
            }
        }
        Ok(report)
    }

    async fn delivery_loop(
        &self,
        http: &reqwest::Client,
        base_url: &str,
        bearer: &SecretString,
        shutdown: &CancellationToken,
    ) {
        let mut probed_at: Option<Instant> = None;
        loop {
            if shutdown.is_cancelled() {
                break;
            }
            let busy = match self
                .deliver_batch(http, base_url, bearer.expose_secret(), shutdown)
                .await
            {
                Ok(report) => {
                    report.deferred == 0 && i64::try_from(report.claimed) == Ok(BATCH_SIZE)
                }
                Err(error) => {
                    metrics::AUDIT_DELIVERY_FAILURES.fetch_add(1, Ordering::Relaxed);
                    tracing::warn!(error = %error, "audit outbox worker unavailable; events retained");
                    false
                }
            };
            let probe_due = match probed_at {
                None => true,
                Some(at) => at.elapsed() >= BACKLOG_PROBE_EVERY,
            };
            if probe_due {
                if let Err(error) = self.summarise_drops().await {
                    tracing::warn!(error = %error, "audit drop summary could not be queued; counts kept");
                }
                if let Err(error) = self.refresh_backlog_metrics().await {
                    tracing::debug!(error = %error, "audit outbox backlog probe failed");
                }
                probed_at = Some(Instant::now());
            }
            if busy {
                continue;
            }
            tokio::select! {
                _ = shutdown.cancelled() => break,
                _ = self.notified() => {},
                _ = tokio::time::sleep(IDLE_POLL) => {},
            }
        }
    }

    pub fn spawn(
        self: Arc<Self>,
        http: reqwest::Client,
        base_url: String,
        bearer: SecretString,
        shutdown: CancellationToken,
    ) -> tokio::task::JoinHandle<()> {
        tokio::spawn(async move {
            self.delivery_loop(&http, &base_url, &bearer, &shutdown)
                .await;
        })
    }
}
