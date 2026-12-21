use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;

use axum::extract::Path;
use axum::http::StatusCode;
use axum::routing::post;
use axum::{Json, Router};
use chrono::Utc;
use uuid::Uuid;

use super::{MAX_SWEEP_ATTEMPTS, SweepWindows, dead_letter_audit_event};
use crate::admin::{UsageMeasurement, UsageRecord};
use crate::crypto::{RootKek, Sealed};
use crate::db::Db;
use crate::ids::{TenantId, UserId};
use crate::provisional_usage::{ProvisionalSettlement, ProvisionalUsage};
use crate::usage_outbox::{UsageOutbox, open_record};

type TestResult = Result<(), Box<dyn std::error::Error>>;
type AnyResult<T> = Result<T, Box<dyn std::error::Error>>;

const DB_ENV: &str = "GATEWAY_TEST_DATABASE_URL";

const PATIENT: SweepWindows = SweepWindows {
    row_stale_after: Duration::from_secs(3600),
    owner_dead_after: Duration::from_secs(3600),
};

static SERIAL: LazyLock<tokio::sync::Mutex<()>> = LazyLock::new(|| tokio::sync::Mutex::new(()));

struct Fixture {
    db: Db,
    kek: Arc<RootKek>,
    tenant: TenantId,
}

async fn fixture() -> AnyResult<Fixture> {
    let url = std::env::var(DB_ENV)?;
    let db = Db::connect(&url, 4).await?;
    db.assert_rls_enforceable(false).await?;
    let mut migrator = sqlx::migrate!("./migrations");
    migrator.set_ignore_missing(true);
    migrator.run(db.pool()).await?;
    let bound: Option<Uuid> =
        sqlx::query_scalar("SELECT tenant_id FROM gateway_deployment_binding WHERE singleton")
            .fetch_optional(db.pool())
            .await?;
    let tenant = TenantId::new(bound.unwrap_or_else(Uuid::new_v4));
    let kek = Arc::new(RootKek::from_secret(&secrecy::SecretString::from(
        "p".repeat(32),
    ))?);
    let outbox = UsageOutbox::new(db.clone(), kek.clone(), tenant);
    outbox.bind_deployment().await?;
    let fixture = Fixture { db, kek, tenant };
    fixture
        .worker_exec(
            "UPDATE gateway_usage_provisional SET next_attempt_at = now() + interval '1 day' WHERE tenant_id=$1 AND state IN ('open', 'finalized')",
            None,
        )
        .await?;
    Ok(fixture)
}

impl Fixture {
    fn outbox(&self) -> UsageOutbox {
        UsageOutbox::new(self.db.clone(), self.kek.clone(), self.tenant)
    }

    async fn worker_exec(&self, sql: &str, user: Option<UserId>) -> AnyResult<()> {
        let outbox = self.outbox();
        let mut scoped = outbox.scope().await?;
        let query = sqlx::query(sql).bind(self.tenant.as_uuid());
        let query = match user {
            Some(user) => query.bind(user.as_uuid()),
            None => query,
        };
        query.execute(scoped.tx().as_mut()).await?;
        scoped.commit().await?;
        Ok(())
    }

    async fn make_due(&self, user: UserId) -> AnyResult<()> {
        self.worker_exec(
            "UPDATE gateway_usage_provisional SET next_attempt_at = now() - interval '1 second', lease_until = NULL WHERE tenant_id=$1 AND user_id=$2",
            Some(user),
        )
        .await
    }

    async fn abandon(&self, user: UserId) -> AnyResult<()> {
        self.worker_exec(
            "UPDATE gateway_usage_provisional SET heartbeat_at = now() - interval '2 hours' WHERE tenant_id=$1 AND user_id=$2 AND state IN ('open', 'finalized')",
            Some(user),
        )
        .await
    }

    async fn states(&self, user: UserId) -> AnyResult<Vec<String>> {
        let outbox = self.outbox();
        let mut scoped = outbox.scope().await?;
        let states = sqlx::query_scalar(
            "SELECT state FROM gateway_usage_provisional WHERE tenant_id=$1 AND user_id=$2 ORDER BY created_at",
        )
        .bind(self.tenant.as_uuid())
        .bind(user.as_uuid())
        .fetch_all(scoped.tx().as_mut())
        .await?;
        scoped.commit().await?;
        Ok(states)
    }

    async fn queued(&self, user: UserId) -> AnyResult<Vec<UsageRecord>> {
        let outbox = self.outbox();
        let mut scoped = outbox.scope().await?;
        let rows: Vec<(String, Vec<u8>, Vec<u8>)> = sqlx::query_as(
            "SELECT event_key, payload_ct, payload_nonce FROM gateway_usage_outbox WHERE tenant_id=$1 AND user_id=$2 ORDER BY created_at",
        )
        .bind(self.tenant.as_uuid())
        .bind(user.as_uuid())
        .fetch_all(scoped.tx().as_mut())
        .await?;
        scoped.commit().await?;
        let mut records = Vec::new();
        for (key, ciphertext, nonce) in rows {
            let nonce = nonce.try_into().map_err(|_| "nonce length")?;
            records.push(open_record(
                &self.kek,
                self.tenant,
                user,
                &key,
                Sealed { ciphertext, nonce },
            )?);
        }
        Ok(records)
    }
}

fn template(tenant: TenantId, user: UserId) -> UsageRecord {
    UsageRecord {
        tenant_id: tenant,
        user_id: user,
        model_id: "gpt-test".into(),
        provider_id: "openai".into(),
        input_tokens: 120,
        output_tokens: 0,
        reasoning_tokens: 0,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
        agent_id: None,
        session_id: None,
        request_id: Some(Uuid::now_v7().to_string()),
        duration_ms: None,
        client_id: None,
        client_type: None,
        usage_source: None,
        persona_name: None,
        occurred_at: Utc::now(),
        measurement_source: UsageMeasurement::Estimated,
        reservation_id: None,
        idempotency_key: None,
    }
}

fn reserved(integration_key_id: Option<&str>) -> Option<ProvisionalSettlement> {
    Some(ProvisionalSettlement {
        reservation_id: Uuid::new_v4(),
        integration_key_id: integration_key_id.map(str::to_string),
    })
}

fn real(usage: &ProvisionalUsage, input: u32, output: u32) -> UsageRecord {
    UsageRecord {
        input_tokens: input,
        output_tokens: output,
        measurement_source: UsageMeasurement::Reported,
        ..usage.record.clone()
    }
}

fn totals(records: &[UsageRecord]) -> (u32, u32) {
    records.iter().fold((0, 0), |(input, output), record| {
        (input + record.input_tokens, output + record.output_tokens)
    })
}

type Calls = Arc<Mutex<Vec<(String, serde_json::Value)>>>;

#[derive(Clone)]
struct Console {
    url: String,
    settlements: Calls,
    status: Arc<AtomicU16>,
    audits: Arc<Mutex<Vec<serde_json::Value>>>,
    audit_status: Arc<AtomicU16>,
}

impl Console {
    fn settlements_for(&self, integration_key: &str) -> usize {
        let route = format!("integration:{integration_key}");
        self.settlements()
            .iter()
            .filter(|(recorded, _)| *recorded == route)
            .count()
    }

    fn audits(&self) -> Vec<serde_json::Value> {
        self.audits
            .lock()
            .map(|audits| audits.clone())
            .unwrap_or_default()
    }

    fn settlements(&self) -> Vec<(String, serde_json::Value)> {
        self.settlements
            .lock()
            .map(|calls| calls.clone())
            .unwrap_or_default()
    }
}

async fn console() -> AnyResult<Console> {
    let settlements: Calls = Arc::default();
    let status = Arc::new(AtomicU16::new(200));
    let record = |route: &'static str, settlements: Calls, status: Arc<AtomicU16>| {
        post(
            move |Path(segments): Path<Vec<(String, String)>>,
                  Json(body): Json<serde_json::Value>| {
                let settlements = settlements.clone();
                let status = status.clone();
                async move {
                    let scope = segments
                        .iter()
                        .map(|(_, value)| value.clone())
                        .collect::<Vec<_>>()
                        .join("/");
                    if let Ok(mut calls) = settlements.lock() {
                        calls.push((format!("{route}:{scope}"), body));
                    }
                    let code = StatusCode::from_u16(status.load(Ordering::SeqCst))
                        .unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
                    (
                        code,
                        Json(serde_json::json!({ "data": { "idempotent": false } })),
                    )
                }
            },
        )
    };
    let audits: Arc<Mutex<Vec<serde_json::Value>>> = Arc::default();
    let audit_status = Arc::new(AtomicU16::new(202));
    let audit_sink = audits.clone();
    let audit_code = audit_status.clone();
    let app = Router::new()
        .route(
            "/internal/v1/gateway/usage-provisional-audit-events",
            post(move |Json(body): Json<serde_json::Value>| {
                let audit_sink = audit_sink.clone();
                let audit_code = audit_code.clone();
                async move {
                    if let Ok(mut calls) = audit_sink.lock() {
                        calls.push(body);
                    }
                    (
                        StatusCode::from_u16(audit_code.load(Ordering::SeqCst))
                            .unwrap_or(StatusCode::INTERNAL_SERVER_ERROR),
                        Json(serde_json::json!({ "data": { "accepted": 1 } })),
                    )
                }
            }),
        )
        .route(
            "/internal/v1/gateway/integration-access-keys/{key}/budget-settlements",
            record("integration", settlements.clone(), status.clone()),
        )
        .route(
            "/internal/v1/gateway/users/{user}/quota/settlements",
            record("user", settlements.clone(), status.clone()),
        );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let url = format!("http://{}", listener.local_addr()?);
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    Ok(Console {
        url,
        settlements,
        status,
        audits,
        audit_status,
    })
}

async fn sweep(
    outbox: &UsageOutbox,
    console: &Console,
    windows: SweepWindows,
) -> AnyResult<super::SweepReport> {
    Ok(outbox
        .sweep_provisional(&reqwest::Client::new(), &console.url, "Bearer t", windows)
        .await?)
}

async fn sweep_abandoned(
    fixture: &Fixture,
    outbox: &UsageOutbox,
    console: &Console,
    user: UserId,
) -> AnyResult<super::SweepReport> {
    fixture.abandon(user).await?;
    sweep(outbox, console, PATIENT).await
}

#[tokio::test]
#[ignore = "requires a dedicated GATEWAY_TEST_DATABASE_URL and non-bypass RLS owner"]
async fn the_normal_path_leaves_one_final_record_and_no_provisional_entry() -> TestResult {
    let _serial = SERIAL.lock().await;
    let fixture = fixture().await?;
    let user = UserId::new(Uuid::new_v4());
    let outbox = fixture.outbox();
    let usage = ProvisionalUsage::new(template(fixture.tenant, user), None);
    outbox.open_provisional(&usage).await?;
    outbox.open_provisional(&usage).await?;
    assert_eq!(fixture.states(user).await?, vec!["open"]);

    outbox.finalize(real(&usage, 130, 44)).await?;
    outbox.finalize(real(&usage, 130, 44)).await?;

    assert!(fixture.states(user).await?.is_empty());
    let records = fixture.queued(user).await?;
    assert_eq!(records.len(), 1);
    assert_eq!(records[0].idempotency_key(), Some(usage.key.as_str()));
    assert_eq!(totals(&records), (130, 44));
    Ok(())
}

#[tokio::test]
#[ignore = "requires a dedicated GATEWAY_TEST_DATABASE_URL and non-bypass RLS owner"]
async fn real_usage_is_recorded_before_settlement_and_the_row_waits_for_it() -> TestResult {
    let _serial = SERIAL.lock().await;
    let fixture = fixture().await?;
    let user = UserId::new(Uuid::new_v4());
    let outbox = fixture.outbox();
    let usage = ProvisionalUsage::new(template(fixture.tenant, user), reserved(Some("key-0")));
    outbox.open_provisional(&usage).await?;

    outbox.finalize(real(&usage, 130, 44)).await?;
    assert_eq!(fixture.states(user).await?, vec!["finalized"]);
    assert_eq!(totals(&fixture.queued(user).await?), (130, 44));

    outbox.mark_provisional_settled(user, &usage.key).await?;
    assert!(fixture.states(user).await?.is_empty());
    Ok(())
}

#[tokio::test]
#[ignore = "requires a dedicated GATEWAY_TEST_DATABASE_URL and non-bypass RLS owner"]
async fn a_finalised_row_is_settled_with_the_real_tokens_never_replaced_by_an_estimate()
-> TestResult {
    let _serial = SERIAL.lock().await;
    let fixture = fixture().await?;
    let console = console().await?;
    let user = UserId::new(Uuid::new_v4());
    let usage = ProvisionalUsage::new(template(fixture.tenant, user), reserved(Some("key-r")));
    let outbox = fixture.outbox();
    outbox.open_provisional(&usage).await?;
    outbox.finalize(real(&usage, 130, 44)).await?;

    let report = sweep_abandoned(&fixture, &fixture.outbox(), &console, user).await?;

    assert!(report.settled >= 1);
    let settlements = console.settlements();
    assert_eq!(settlements.len(), 1);
    assert_eq!(settlements[0].1["inputTokens"], 130);
    assert_eq!(settlements[0].1["outputTokens"], 44);
    let records = fixture.queued(user).await?;
    assert_eq!(records.len(), 1);
    assert_eq!(records[0].measurement_source, UsageMeasurement::Reported);
    assert!(fixture.states(user).await?.is_empty());
    Ok(())
}

#[tokio::test]
#[ignore = "requires a dedicated GATEWAY_TEST_DATABASE_URL and non-bypass RLS owner"]
async fn a_stream_killed_before_finalising_is_charged_once_and_its_reservation_settled()
-> TestResult {
    let _serial = SERIAL.lock().await;
    let fixture = fixture().await?;
    let console = console().await?;
    let user = UserId::new(Uuid::new_v4());
    let usage = ProvisionalUsage::new(template(fixture.tenant, user), reserved(Some("key-1")));
    let killed = fixture.outbox();
    killed.open_provisional(&usage).await?;
    killed.checkpoint_provisional(user, &usage.key, 400).await?;
    killed.checkpoint_provisional(user, &usage.key, 40).await?;
    drop(killed);

    let restarted = fixture.outbox();
    let report = sweep_abandoned(&fixture, &restarted, &console, user).await?;

    assert!(report.converted >= 1);
    assert_eq!(fixture.states(user).await?, vec!["swept"]);
    let records = fixture.queued(user).await?;
    assert_eq!(records.len(), 1);
    assert_eq!(records[0].idempotency_key(), Some(usage.key.as_str()));
    assert_eq!(totals(&records), (120, 100));
    assert_eq!(records[0].measurement_source, UsageMeasurement::Estimated);
    let settlements = console.settlements();
    assert_eq!(settlements.len(), 1);
    assert_eq!(settlements[0].0, "integration:key-1");
    assert_eq!(settlements[0].1["inputTokens"], 120);
    assert_eq!(settlements[0].1["outputTokens"], 100);

    sweep_abandoned(&fixture, &restarted, &console, user).await?;
    assert_eq!(console.settlements().len(), 1);
    assert_eq!(fixture.queued(user).await?.len(), 1);
    Ok(())
}

#[tokio::test]
#[ignore = "requires a dedicated GATEWAY_TEST_DATABASE_URL and non-bypass RLS owner"]
async fn a_user_quota_reservation_is_settled_on_the_user_route() -> TestResult {
    let _serial = SERIAL.lock().await;
    let fixture = fixture().await?;
    let console = console().await?;
    let user = UserId::new(Uuid::new_v4());
    let usage = ProvisionalUsage::new(template(fixture.tenant, user), reserved(None));
    fixture.outbox().open_provisional(&usage).await?;

    sweep_abandoned(&fixture, &fixture.outbox(), &console, user).await?;

    let settlements = console.settlements();
    assert_eq!(settlements.len(), 1);
    assert_eq!(settlements[0].0, format!("user:{user}"));
    assert_eq!(settlements[0].1["outputTokens"], 0);
    Ok(())
}

#[tokio::test]
#[ignore = "requires a dedicated GATEWAY_TEST_DATABASE_URL and non-bypass RLS owner"]
async fn a_failed_settlement_backs_off_and_is_retried_later() -> TestResult {
    let _serial = SERIAL.lock().await;
    let fixture = fixture().await?;
    let console = console().await?;
    console.status.store(503, Ordering::SeqCst);
    let user = UserId::new(Uuid::new_v4());
    let usage = ProvisionalUsage::new(template(fixture.tenant, user), reserved(Some("key-2")));
    let outbox = fixture.outbox();
    outbox.open_provisional(&usage).await?;

    sweep_abandoned(&fixture, &outbox, &console, user).await?;
    sweep_abandoned(&fixture, &outbox, &console, user).await?;

    assert_eq!(console.settlements().len(), 1);
    assert_eq!(fixture.states(user).await?, vec!["open"]);
    assert!(fixture.queued(user).await?.is_empty());

    console.status.store(200, Ordering::SeqCst);
    fixture.make_due(user).await?;
    let report = sweep_abandoned(&fixture, &outbox, &console, user).await?;

    assert!(report.converted >= 1);
    assert_eq!(fixture.states(user).await?, vec!["swept"]);
    assert_eq!(fixture.queued(user).await?.len(), 1);
    assert_eq!(console.settlements().len(), 2);
    Ok(())
}

#[tokio::test]
#[ignore = "requires a dedicated GATEWAY_TEST_DATABASE_URL and non-bypass RLS owner"]
async fn a_row_that_keeps_failing_is_dead_lettered_and_left_alone() -> TestResult {
    let _serial = SERIAL.lock().await;
    let fixture = fixture().await?;
    let console = console().await?;
    let user = UserId::new(Uuid::new_v4());
    let usage = ProvisionalUsage::new(template(fixture.tenant, user), reserved(Some("key-d")));
    fixture.outbox().open_provisional(&usage).await?;
    let raise = format!(
        "UPDATE gateway_usage_provisional SET attempts = {MAX_SWEEP_ATTEMPTS} WHERE tenant_id=$1 AND user_id=$2"
    );
    fixture.worker_exec(&raise, Some(user)).await?;

    let report = sweep_abandoned(&fixture, &fixture.outbox(), &console, user).await?;
    sweep_abandoned(&fixture, &fixture.outbox(), &console, user).await?;

    assert!(report.dead_lettered >= 1);
    assert_eq!(fixture.states(user).await?, vec!["dead"]);
    assert_eq!(console.settlements_for("key-d"), 0);
    assert!(fixture.queued(user).await?.is_empty());
    let audits: Vec<serde_json::Value> = console
        .audits()
        .into_iter()
        .filter(|audit| audit["userId"] == user.to_string())
        .collect();
    assert_eq!(audits.len(), 1);
    assert_eq!(
        audits[0]["action"],
        "gateway.usage_provisional.dead_lettered"
    );
    assert_eq!(audits[0]["initiatedBy"], "system");
    assert!(audits[0].get("tenantId").is_none());
    assert_eq!(audits[0]["attempts"], MAX_SWEEP_ATTEMPTS);
    assert_eq!(audits[0]["entryState"], "open");
    Ok(())
}

#[tokio::test]
#[ignore = "requires a dedicated GATEWAY_TEST_DATABASE_URL and non-bypass RLS owner"]
async fn a_row_is_only_dead_lettered_once_the_console_has_its_audit_event() -> TestResult {
    let _serial = SERIAL.lock().await;
    let fixture = fixture().await?;
    let console = console().await?;
    console.audit_status.store(503, Ordering::SeqCst);
    let user = UserId::new(Uuid::new_v4());
    let usage = ProvisionalUsage::new(template(fixture.tenant, user), reserved(Some("key-a")));
    fixture.outbox().open_provisional(&usage).await?;
    let raise = format!(
        "UPDATE gateway_usage_provisional SET attempts = {MAX_SWEEP_ATTEMPTS} WHERE tenant_id=$1 AND user_id=$2"
    );
    fixture.worker_exec(&raise, Some(user)).await?;

    sweep_abandoned(&fixture, &fixture.outbox(), &console, user).await?;
    assert_eq!(fixture.states(user).await?, vec!["open"]);

    console.audit_status.store(202, Ordering::SeqCst);
    fixture.make_due(user).await?;
    sweep_abandoned(&fixture, &fixture.outbox(), &console, user).await?;

    assert_eq!(fixture.states(user).await?, vec!["dead"]);
    assert_eq!(console.settlements_for("key-a"), 0);
    let attempts = console
        .audits()
        .into_iter()
        .filter(|audit| audit["userId"] == user.to_string())
        .count();
    assert_eq!(attempts, 2);
    Ok(())
}

#[tokio::test]
#[ignore = "requires a dedicated GATEWAY_TEST_DATABASE_URL and non-bypass RLS owner"]
async fn a_user_cannot_hold_more_than_the_live_entry_bound() -> TestResult {
    let _serial = SERIAL.lock().await;
    let fixture = fixture().await?;
    let user = UserId::new(Uuid::new_v4());
    let other = UserId::new(Uuid::new_v4());
    let preload = format!(
        "INSERT INTO gateway_usage_provisional (id, tenant_id, user_id, event_key, payload_ct, payload_nonce, owner_instance, next_attempt_at) SELECT gen_random_uuid(), $1, $2, 'bulk-' || g, '\\x00', '\\x000000000000000000000000', gen_random_uuid(), now() + interval '1 day' FROM generate_series(1, {}) g",
        super::MAX_PROVISIONAL_PER_USER - 1
    );
    fixture.worker_exec(&preload, Some(user)).await?;
    let outbox = fixture.outbox();

    let last = ProvisionalUsage::new(template(fixture.tenant, user), None);
    outbox.open_provisional(&last).await?;
    let over = ProvisionalUsage::new(template(fixture.tenant, user), None);
    let refused = outbox.open_provisional(&over).await;
    let unrelated = ProvisionalUsage::new(template(fixture.tenant, other), None);
    let other_user = outbox.open_provisional(&unrelated).await;
    outbox.finalize(real(&last, 10, 1)).await?;
    let after_release = outbox.open_provisional(&over).await;

    fixture
        .worker_exec(
            "DELETE FROM gateway_usage_provisional WHERE tenant_id=$1 AND user_id=$2",
            Some(user),
        )
        .await?;
    outbox.discard_provisional(other, &unrelated.key).await?;

    assert!(refused.is_err());
    assert!(other_user.is_ok());
    assert!(after_release.is_ok());
    Ok(())
}

#[tokio::test]
#[ignore = "requires a dedicated GATEWAY_TEST_DATABASE_URL and non-bypass RLS owner"]
async fn an_already_settled_entry_is_not_settled_twice() -> TestResult {
    let _serial = SERIAL.lock().await;
    let fixture = fixture().await?;
    let console = console().await?;
    let user = UserId::new(Uuid::new_v4());
    let usage = ProvisionalUsage::new(template(fixture.tenant, user), reserved(Some("key-3")));
    let outbox = fixture.outbox();
    outbox.open_provisional(&usage).await?;
    outbox.mark_provisional_settled(user, &usage.key).await?;

    sweep_abandoned(&fixture, &outbox, &console, user).await?;

    assert!(console.settlements().is_empty());
    assert_eq!(fixture.queued(user).await?.len(), 1);
    assert_eq!(fixture.states(user).await?, vec!["swept"]);
    Ok(())
}

#[path = "usage_provisional_sweep_tests.rs"]
mod sweep;

#[test]
fn a_dead_letter_audit_keeps_one_idempotency_key_per_entry_across_retries() {
    let entry = Uuid::new_v4();
    let key = super::dead_letter_idempotency_key(entry);
    assert_eq!(key, super::dead_letter_idempotency_key(entry));
    assert_ne!(key, super::dead_letter_idempotency_key(Uuid::new_v4()));
    assert!((16..=128).contains(&key.len()));
    assert!(
        key.chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    );
}
