use std::collections::BTreeSet;
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use anyhow::Context as _;
use axum::Router;
use axum::http::{HeaderMap, StatusCode};
use axum::routing::post;
use ellmgate_gateway::admin::{
    AuditEvent, AuditOutcome, SessionDeleteAuditEvent, SessionDeleteScope,
};
use ellmgate_gateway::audit_outbox::{
    AuditKind, AuditOutbox, AuditRecord, DropCount, DropReason, MAX_PARKED_SECONDS,
    PARKED_RETRY_SECONDS,
};
use ellmgate_gateway::crypto::RootKek;
use ellmgate_gateway::db::Db;
use ellmgate_gateway::ids::{TenantId, UserId};
use ellmgate_gateway::test_support::deployment::bound_deployment_tenant;
use secrecy::SecretString;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

static SERIAL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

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
        RootKek::from_secret(&SecretString::from("a".repeat(32))).context("root kek")?,
    ))
}

struct Fixture {
    db: Db,
    kek: Arc<RootKek>,
    tenant: TenantId,
    outbox: Arc<AuditOutbox>,
}

async fn fixture() -> anyhow::Result<Fixture> {
    let url = database_url().context("GATEWAY_TEST_DATABASE_URL")?;
    let db = Db::connect(&url, 8).await.context("connect")?;
    db.assert_rls_enforceable(false).await?;
    db.assert_rls_forced(false).await?;
    let kek = kek()?;
    let tenant = bound_deployment_tenant(&db, kek.clone()).await?;
    let outbox = Arc::new(AuditOutbox::new(db.clone(), kek.clone(), tenant));
    outbox.clear_for_tests().await?;
    Ok(Fixture {
        db,
        kek,
        tenant,
        outbox,
    })
}

fn chat_event(user: UserId) -> AuditEvent {
    AuditEvent {
        user_id: user,
        request_id: Uuid::now_v7(),
        model_id: "gpt-test".into(),
        provider_id: "openai".into(),
        prompt_tokens: 3,
        completion_tokens: 2,
        outcome: AuditOutcome::Success,
        duration_ms: 5,
        actor_email: None,
        ip_address: None,
        user_agent: None,
        integration_key_id: None,
        auth_method: Some("oidc".into()),
        wire_user_hash: None,
        session_id: None,
        llm_tool_call_count: 0,
        attachment_count: 0,
        attachment_bytes: 0,
        record_metrics: false,
    }
}

type Seen = Arc<Mutex<Vec<(String, Vec<u8>)>>>;

struct Console {
    base: String,
    seen: Seen,
    status: Arc<AtomicU16>,
    server: tokio::task::JoinHandle<()>,
}

impl Console {
    fn calls(&self) -> Vec<(String, Vec<u8>)> {
        self.seen
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    fn answer(&self, status: StatusCode) {
        self.status.store(status.as_u16(), Ordering::SeqCst);
    }
}

impl Drop for Console {
    fn drop(&mut self) {
        self.server.abort();
    }
}

async fn console(status: StatusCode, delay: Duration) -> anyhow::Result<Console> {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let addr = listener.local_addr()?;
    let seen: Seen = Arc::new(Mutex::new(Vec::new()));
    let answer = Arc::new(AtomicU16::new(status.as_u16()));
    let calls = seen.clone();
    let current = answer.clone();
    let handler = move |headers: HeaderMap, body: axum::body::Bytes| {
        let calls = calls.clone();
        let current = current.clone();
        async move {
            tokio::time::sleep(delay).await;
            let key = headers
                .get("idempotency-key")
                .and_then(|value| value.to_str().ok())
                .unwrap_or_default()
                .to_string();
            calls
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .push((key, body.to_vec()));
            let status = StatusCode::from_u16(current.load(Ordering::SeqCst))
                .unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
            (status, r#"{"data":{"accepted":1}}"#)
        }
    };
    let mut app = Router::new();
    for kind in AuditKind::ALL {
        app = app.route(kind.console_path(), post(handler.clone()));
    }
    let server = tokio::spawn(async move {
        if let Err(error) = axum::serve(listener, app).await {
            tracing::warn!(error = %error, "the fake console stopped serving");
        }
    });
    Ok(Console {
        base: format!("http://{addr}"),
        seen,
        status: answer,
        server,
    })
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser, non-BYPASSRLS) and applied migrations"]
async fn the_audit_outbox_forces_row_level_security() -> anyhow::Result<()> {
    let _serial = SERIAL.lock().await;
    let f = fixture().await?;
    let forced: (bool, bool) = sqlx::query_as(
        "SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = 'gateway_audit_outbox'",
    )
    .fetch_one(f.db.pool())
    .await?;
    assert_eq!(forced, (true, true));
    Ok(())
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser, non-BYPASSRLS) and applied migrations"]
async fn an_event_survives_an_outage_and_a_restart_and_is_deleted_only_after_a_2xx()
-> anyhow::Result<()> {
    let _serial = SERIAL.lock().await;
    let f = fixture().await?;
    let event = chat_event(UserId::new(Uuid::now_v7()));
    let record = AuditRecord::chat_outcome(&event)?;
    f.outbox.enqueue(record.clone()).await?;
    f.outbox.enqueue(record.clone()).await?;
    assert_eq!(f.outbox.pending_for_tests().await?.len(), 1);

    let down = console(StatusCode::SERVICE_UNAVAILABLE, Duration::ZERO).await?;
    let http = reqwest::Client::new();
    let never = CancellationToken::new();
    let report = f
        .outbox
        .deliver_batch(&http, &down.base, "Bearer t", &never)
        .await?;
    assert_eq!((report.claimed, report.delivered), (1, 0));
    let kept = f.outbox.pending_for_tests().await?;
    assert_eq!(kept.len(), 1);
    assert_eq!(kept[0].attempts, 1);
    assert!(kept[0].due_in_seconds >= 0);
    assert_eq!(kept[0].record, record);

    let restarted = AuditOutbox::new(f.db.clone(), f.kek.clone(), f.tenant);
    restarted.make_due_for_tests().await?;
    down.answer(StatusCode::ACCEPTED);
    let report = restarted
        .deliver_batch(&http, &down.base, "Bearer t", &never)
        .await?;
    assert_eq!((report.claimed, report.delivered), (1, 1));
    assert!(restarted.pending_for_tests().await?.is_empty());
    let calls = down.calls();
    assert_eq!(calls.len(), 2);
    for (key, body) in &calls {
        assert_eq!(key, &event.request_id.to_string());
        assert_eq!(body.as_slice(), record.body());
    }
    Ok(())
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser, non-BYPASSRLS) and applied migrations"]
async fn a_rejected_event_is_parked_and_never_deleted() -> anyhow::Result<()> {
    let _serial = SERIAL.lock().await;
    let f = fixture().await?;
    let deletion =
        SessionDeleteAuditEvent::new(UserId::new(Uuid::now_v7()), SessionDeleteScope::All, 3, 1);
    f.outbox
        .enqueue(AuditRecord::session_delete(&deletion)?)
        .await?;
    let refusing = console(StatusCode::BAD_REQUEST, Duration::ZERO).await?;
    let report = f
        .outbox
        .deliver_batch(
            &reqwest::Client::new(),
            &refusing.base,
            "Bearer t",
            &CancellationToken::new(),
        )
        .await?;
    assert_eq!((report.delivered, report.parked), (0, 1));
    let kept = f.outbox.pending_for_tests().await?;
    assert_eq!(kept.len(), 1);
    assert!(kept[0].due_in_seconds > PARKED_RETRY_SECONDS - 60);
    Ok(())
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser, non-BYPASSRLS) and applied migrations"]
async fn two_replicas_never_send_the_same_event() -> anyhow::Result<()> {
    let _serial = SERIAL.lock().await;
    let f = fixture().await?;
    let mut expected = BTreeSet::new();
    for _ in 0..40 {
        let event = chat_event(UserId::new(Uuid::now_v7()));
        expected.insert(event.request_id.to_string());
        f.outbox.enqueue(AuditRecord::chat_outcome(&event)?).await?;
    }
    let slow = console(StatusCode::ACCEPTED, Duration::from_millis(20)).await?;
    let first = AuditOutbox::new(f.db.clone(), f.kek.clone(), f.tenant);
    let second = AuditOutbox::new(f.db.clone(), f.kek.clone(), f.tenant);
    let http = reqwest::Client::new();
    let never = CancellationToken::new();
    for _ in 0..4 {
        let (a, b) = tokio::join!(
            first.deliver_batch(&http, &slow.base, "Bearer t", &never),
            second.deliver_batch(&http, &slow.base, "Bearer t", &never),
        );
        a?;
        b?;
    }
    assert!(f.outbox.pending_for_tests().await?.is_empty());
    let keys: Vec<String> = slow.calls().into_iter().map(|(key, _)| key).collect();
    let unique: BTreeSet<String> = keys.iter().cloned().collect();
    assert_eq!(keys.len(), unique.len(), "an event was sent twice");
    assert_eq!(unique, expected);
    Ok(())
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser, non-BYPASSRLS) and applied migrations"]
async fn a_cancelled_worker_releases_what_it_claimed() -> anyhow::Result<()> {
    let _serial = SERIAL.lock().await;
    let f = fixture().await?;
    for _ in 0..3 {
        let event = chat_event(UserId::new(Uuid::now_v7()));
        f.outbox.enqueue(AuditRecord::chat_outcome(&event)?).await?;
    }
    let up = console(StatusCode::ACCEPTED, Duration::ZERO).await?;
    let cancelled = CancellationToken::new();
    cancelled.cancel();
    let report = f
        .outbox
        .deliver_batch(&reqwest::Client::new(), &up.base, "Bearer t", &cancelled)
        .await?;
    assert_eq!((report.claimed, report.deferred), (3, 3));
    assert!(up.calls().is_empty());
    let kept = f.outbox.pending_for_tests().await?;
    assert_eq!(kept.len(), 3);
    assert!(kept.iter().all(|row| row.due_in_seconds <= 0));
    Ok(())
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser, non-BYPASSRLS) and applied migrations"]
async fn user_scopes_and_foreign_tenants_cannot_read_or_write_audit_rows() -> anyhow::Result<()> {
    let _serial = SERIAL.lock().await;
    let f = fixture().await?;
    let user = UserId::new(Uuid::now_v7());
    f.outbox
        .enqueue(AuditRecord::chat_outcome(&chat_event(user))?)
        .await?;

    let mut scoped = f.db.scope_raw(f.tenant, user).await?;
    let visible: i64 = sqlx::query_scalar("SELECT count(*) FROM gateway_audit_outbox")
        .fetch_one(scoped.tx().as_mut())
        .await?;
    assert_eq!(visible, 0);
    let forged = sqlx::query(
        "INSERT INTO gateway_audit_outbox (id, tenant_id, user_id, kind, event_key, payload_ct, payload_nonce) VALUES ($1, $2, $3, 'chat_outcome', 'forged', '\\x00', $4)",
    )
    .bind(Uuid::now_v7())
    .bind(f.tenant.as_uuid())
    .bind(user.as_uuid())
    .bind(vec![0u8; 12])
    .execute(scoped.tx().as_mut())
    .await;
    assert!(forged.is_err());
    scoped.rollback().await?;

    let foreign_tenant = TenantId::new(Uuid::now_v7());
    let foreign = AuditOutbox::new(f.db.clone(), f.kek.clone(), foreign_tenant);
    assert!(
        foreign
            .enqueue(AuditRecord::chat_outcome(&chat_event(user))?)
            .await
            .is_err()
    );
    assert!(foreign.pending_for_tests().await?.is_empty());

    let mut owner = f.db.pool().begin().await?;
    sqlx::query("ALTER TABLE gateway_audit_outbox NO FORCE ROW LEVEL SECURITY")
        .execute(&mut *owner)
        .await?;
    sqlx::query(
        "INSERT INTO gateway_audit_outbox (id, tenant_id, user_id, kind, event_key, payload_ct, payload_nonce) VALUES ($1, $2, $3, 'chat_outcome', $4, '\\x00', $5)",
    )
    .bind(Uuid::now_v7())
    .bind(foreign_tenant.as_uuid())
    .bind(user.as_uuid())
    .bind(Uuid::now_v7().to_string())
    .bind(vec![0u8; 12])
    .execute(&mut *owner)
    .await?;
    sqlx::query("ALTER TABLE gateway_audit_outbox FORCE ROW LEVEL SECURITY")
        .execute(&mut *owner)
        .await?;
    owner.commit().await?;

    assert!(foreign.pending_for_tests().await?.is_empty());
    let (pending, _) = f.outbox.backlog().await?;
    assert_eq!(pending, 1);

    let mut cleanup = f.db.pool().begin().await?;
    sqlx::query("ALTER TABLE gateway_audit_outbox NO FORCE ROW LEVEL SECURITY")
        .execute(&mut *cleanup)
        .await?;
    sqlx::query("DELETE FROM gateway_audit_outbox WHERE tenant_id = $1")
        .bind(foreign_tenant.as_uuid())
        .execute(&mut *cleanup)
        .await?;
    sqlx::query("ALTER TABLE gateway_audit_outbox FORCE ROW LEVEL SECURITY")
        .execute(&mut *cleanup)
        .await?;
    cleanup.commit().await?;
    Ok(())
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser, non-BYPASSRLS) and applied migrations"]
async fn the_running_worker_delivers_without_being_asked() -> anyhow::Result<()> {
    let _serial = SERIAL.lock().await;
    let f = fixture().await?;
    let up = console(StatusCode::ACCEPTED, Duration::ZERO).await?;
    let shutdown = CancellationToken::new();
    let worker = f.outbox.clone().spawn(
        reqwest::Client::new(),
        up.base.clone(),
        SecretString::from("Bearer t"),
        shutdown.clone(),
    );
    let event = chat_event(UserId::new(Uuid::now_v7()));
    f.outbox.enqueue(AuditRecord::chat_outcome(&event)?).await?;
    let mut delivered = false;
    for _ in 0..50 {
        if f.outbox.pending_for_tests().await?.is_empty() {
            delivered = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    shutdown.cancel();
    worker.await?;
    assert!(delivered);
    assert_eq!(up.calls().len(), 1);
    Ok(())
}

async fn fill_to_the_cap(db: &Db, tenant: TenantId) -> anyhow::Result<()> {
    let mut owner = db.pool().begin().await?;
    sqlx::query("ALTER TABLE gateway_audit_outbox NO FORCE ROW LEVEL SECURITY")
        .execute(&mut *owner)
        .await?;
    sqlx::query(
        "INSERT INTO gateway_audit_outbox (id, tenant_id, user_id, kind, event_key, payload_ct, payload_nonce, next_attempt_at) SELECT gen_random_uuid(), $1, $2, 'chat_outcome', 'cap-' || g, '\\x00', $3, now() + interval '1 day' FROM generate_series(1, $4::bigint) AS g",
    )
    .bind(tenant.as_uuid())
    .bind(Uuid::nil())
    .bind(vec![0u8; 12])
    .bind(ellmgate_gateway::audit_outbox::MAX_PENDING)
    .execute(&mut *owner)
    .await?;
    sqlx::query("ALTER TABLE gateway_audit_outbox FORCE ROW LEVEL SECURITY")
        .execute(&mut *owner)
        .await?;
    owner.commit().await?;
    Ok(())
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser, non-BYPASSRLS) and applied migrations"]
async fn a_full_outbox_refuses_new_events_with_a_counted_signal() -> anyhow::Result<()> {
    let _serial = SERIAL.lock().await;
    let f = fixture().await?;
    fill_to_the_cap(&f.db, f.tenant).await?;
    let refused_before =
        ellmgate_gateway::operational_metrics::AUDIT_REFUSED_FULL.load(Ordering::SeqCst);
    let event = chat_event(UserId::new(Uuid::now_v7()));
    let outcome = f.outbox.enqueue(AuditRecord::chat_outcome(&event)?).await;
    assert!(outcome.is_err());
    assert_eq!(
        ellmgate_gateway::operational_metrics::AUDIT_REFUSED_FULL.load(Ordering::SeqCst),
        refused_before + 1
    );
    let (pending, _) = f.outbox.backlog().await?;
    assert_eq!(pending, ellmgate_gateway::audit_outbox::MAX_PENDING);
    f.outbox.clear_for_tests().await?;
    f.outbox.enqueue(AuditRecord::chat_outcome(&event)?).await?;
    f.outbox.clear_for_tests().await?;
    Ok(())
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser, non-BYPASSRLS) and applied migrations"]
async fn a_console_wide_refusal_stops_the_batch_and_parks_nothing() -> anyhow::Result<()> {
    let _serial = SERIAL.lock().await;
    let f = fixture().await?;
    for _ in 0..3 {
        let event = chat_event(UserId::new(Uuid::now_v7()));
        f.outbox.enqueue(AuditRecord::chat_outcome(&event)?).await?;
    }
    let http = reqwest::Client::new();
    let never = CancellationToken::new();
    for status in [
        StatusCode::UNAUTHORIZED,
        StatusCode::FORBIDDEN,
        StatusCode::NOT_FOUND,
    ] {
        f.outbox.make_due_for_tests().await?;
        let refusing = console(status, Duration::ZERO).await?;
        let report = f
            .outbox
            .deliver_batch(&http, &refusing.base, "Bearer t", &never)
            .await?;
        assert_eq!(
            (
                report.claimed,
                report.parked,
                report.deferred,
                report.dropped
            ),
            (3, 0, 2, 0),
            "{status}"
        );
        assert_eq!(refusing.calls().len(), 1, "{status}");
        let kept = f.outbox.pending_for_tests().await?;
        assert_eq!(kept.len(), 3);
        assert!(
            kept.iter()
                .all(|row| row.due_in_seconds < PARKED_RETRY_SECONDS - 60)
        );
    }
    assert_eq!(f.outbox.backlog_snapshot().await?.parked, 0);
    f.outbox.clear_for_tests().await?;
    Ok(())
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser, non-BYPASSRLS) and applied migrations"]
async fn a_row_refused_past_the_parking_ceiling_is_dropped_and_counted() -> anyhow::Result<()> {
    let _serial = SERIAL.lock().await;
    let f = fixture().await?;
    let deletion =
        SessionDeleteAuditEvent::new(UserId::new(Uuid::now_v7()), SessionDeleteScope::One, 1, 0);
    f.outbox
        .enqueue(AuditRecord::session_delete(&deletion)?)
        .await?;
    let refusing = console(StatusCode::UNPROCESSABLE_ENTITY, Duration::ZERO).await?;
    let http = reqwest::Client::new();
    let never = CancellationToken::new();
    let first = f
        .outbox
        .deliver_batch(&http, &refusing.base, "Bearer t", &never)
        .await?;
    assert_eq!((first.parked, first.dropped), (1, 0));
    assert_eq!(f.outbox.backlog_snapshot().await?.parked, 1);

    f.outbox
        .park_since_for_tests(MAX_PARKED_SECONDS - 3600)
        .await?;
    let early = f
        .outbox
        .deliver_batch(&http, &refusing.base, "Bearer t", &never)
        .await?;
    assert_eq!((early.parked, early.dropped), (1, 0));

    let before =
        ellmgate_gateway::operational_metrics::AUDIT_DROPPED_UNDELIVERABLE.load(Ordering::SeqCst);
    f.outbox
        .park_since_for_tests(MAX_PARKED_SECONDS + 60)
        .await?;
    let late = f
        .outbox
        .deliver_batch(&http, &refusing.base, "Bearer t", &never)
        .await?;
    assert_eq!((late.parked, late.dropped), (0, 1));
    assert!(f.outbox.pending_for_tests().await?.is_empty());
    assert_eq!(
        ellmgate_gateway::operational_metrics::AUDIT_DROPPED_UNDELIVERABLE.load(Ordering::SeqCst),
        before + 1
    );
    let drops = f.outbox.drops_for_tests().await?;
    assert_eq!(
        drops,
        vec![DropCount {
            kind: "session_delete".into(),
            reason: "undeliverable".into(),
            dropped: 1,
        }]
    );
    f.outbox.clear_for_tests().await?;
    Ok(())
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser, non-BYPASSRLS) and applied migrations"]
async fn refusals_at_the_cap_reach_the_console_as_one_summary_through_the_reserved_path()
-> anyhow::Result<()> {
    let _serial = SERIAL.lock().await;
    let f = fixture().await?;
    fill_to_the_cap(&f.db, f.tenant).await?;
    for _ in 0..2 {
        let event = chat_event(UserId::new(Uuid::now_v7()));
        assert!(
            f.outbox
                .enqueue(AuditRecord::chat_outcome(&event)?)
                .await
                .is_err()
        );
    }
    let retention = ellmgate_gateway::session_retention::retention_audit_event(
        chrono::Utc::now(),
        30,
        &ellmgate_gateway::session_retention::PurgeReport::default(),
    );
    assert!(
        f.outbox
            .enqueue(AuditRecord::session_retention(&retention)?)
            .await
            .is_err()
    );
    assert_eq!(
        f.outbox.drops_for_tests().await?,
        vec![
            DropCount {
                kind: "chat_outcome".into(),
                reason: "outbox_full".into(),
                dropped: 2,
            },
            DropCount {
                kind: "session_retention".into(),
                reason: "outbox_full".into(),
                dropped: 1,
            },
        ]
    );

    let mut user_scope =
        f.db.scope_raw(f.tenant, UserId::new(Uuid::now_v7()))
            .await?;
    let visible: i64 = sqlx::query_scalar("SELECT count(*) FROM gateway_audit_drops")
        .fetch_one(user_scope.tx().as_mut())
        .await?;
    assert_eq!(visible, 0, "a user scope cannot read the drop counts");
    user_scope.rollback().await?;

    let summary = f.outbox.summarise_drops().await?;
    assert!(summary.is_some());
    assert!(
        f.outbox.summarise_drops().await?.is_none(),
        "one summary at a time"
    );
    assert!(f.outbox.drops_for_tests().await?.is_empty());
    let (pending, _) = f.outbox.backlog().await?;
    assert_eq!(pending, ellmgate_gateway::audit_outbox::MAX_PENDING + 1);

    let up = console(StatusCode::ACCEPTED, Duration::ZERO).await?;
    let report = f
        .outbox
        .deliver_batch(
            &reqwest::Client::new(),
            &up.base,
            "Bearer t",
            &CancellationToken::new(),
        )
        .await?;
    assert_eq!((report.claimed, report.delivered), (1, 1));
    let calls = up.calls();
    assert_eq!(calls.len(), 1);
    let summary_id = summary.map(|id| id.to_string()).unwrap_or_default();
    assert_eq!(calls[0].0, summary_id);
    let body: serde_json::Value = serde_json::from_slice(&calls[0].1)?;
    assert_eq!(body["action"], "gateway.audit.dropped");
    assert_eq!(body["dropped"], 3);
    assert_eq!(body["entries"].as_array().map(Vec::len), Some(2));
    let text = String::from_utf8_lossy(&calls[0].1).to_string();
    assert!(!text.contains("userId"));
    assert!(!text.contains("eventKey"));
    f.outbox.clear_for_tests().await?;
    Ok(())
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser, non-BYPASSRLS) and applied migrations"]
async fn a_summary_refused_by_an_older_console_without_the_route_is_parked_not_dropped()
-> anyhow::Result<()> {
    let _serial = SERIAL.lock().await;
    let f = fixture().await?;
    f.outbox
        .record_drop(AuditKind::ChatOutcome, DropReason::OutboxFull)
        .await?;
    assert!(f.outbox.summarise_drops().await?.is_some());
    let older = console(StatusCode::NOT_FOUND, Duration::ZERO).await?;
    let http = reqwest::Client::new();
    let never = CancellationToken::new();
    let report = f
        .outbox
        .deliver_batch(&http, &older.base, "Bearer t", &never)
        .await?;
    assert_eq!((report.parked, report.dropped), (1, 0));
    f.outbox
        .park_since_for_tests(MAX_PARKED_SECONDS * 2)
        .await?;
    let again = f
        .outbox
        .deliver_batch(&http, &older.base, "Bearer t", &never)
        .await?;
    assert_eq!((again.parked, again.dropped), (1, 0));
    assert_eq!(f.outbox.pending_for_tests().await?.len(), 1);
    assert!(f.outbox.drops_for_tests().await?.is_empty());
    f.outbox.clear_for_tests().await?;
    Ok(())
}
