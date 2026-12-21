use super::*;
use crate::admin::UsageMeasurement;
use axum::{Router, http::StatusCode, routing::post};

fn record(tenant: TenantId, user: UserId) -> UsageRecord {
    UsageRecord {
        tenant_id: tenant,
        user_id: user,
        provider_id: "anthropic".into(),
        model_id: "test".into(),
        input_tokens: 10,
        output_tokens: 4,
        reasoning_tokens: 0,
        cache_read_tokens: 0,
        cache_write_tokens: 30,
        agent_id: None,
        session_id: None,
        request_id: None,
        duration_ms: Some(1),
        client_id: None,
        client_type: None,
        usage_source: None,
        persona_name: None,
        occurred_at: chrono::Utc::now(),
        measurement_source: UsageMeasurement::Reported,
        reservation_id: None,
        idempotency_key: UsageRecord::new_idempotency_key(),
    }
}

#[test]
fn encrypted_payload_binds_identity_and_delivery_key() {
    let kek = RootKek::from_secret(&secrecy::SecretString::from("a".repeat(32))).unwrap();
    let record = record(TenantId::new(Uuid::new_v4()), UserId::new(Uuid::new_v4()));
    let key = record.idempotency_key().unwrap();
    let sealed = seal_record(&kek, &record, key).unwrap();
    let restored =
        open_record(&kek, record.tenant_id, record.user_id, key, sealed.clone()).unwrap();
    assert_eq!(restored.idempotency_key(), Some(key));
    assert_eq!(restored.occurred_at, record.occurred_at);
    assert_eq!(restored.measurement_source, UsageMeasurement::Reported);
    assert!(
        open_record(
            &kek,
            record.tenant_id,
            record.user_id,
            "other",
            sealed.clone()
        )
        .is_err()
    );
    assert!(
        open_record(
            &kek,
            TenantId::new(Uuid::new_v4()),
            record.user_id,
            key,
            sealed
        )
        .is_err()
    );
}

#[tokio::test]
#[ignore = "requires a dedicated empty GATEWAY_TEST_DATABASE_URL and non-bypass RLS owner"]
async fn outage_restart_ack_and_foreign_tenant_isolation() {
    let db = Db::connect(&std::env::var("GATEWAY_TEST_DATABASE_URL").unwrap(), 4)
        .await
        .unwrap();
    db.assert_rls_enforceable(false).await.unwrap();
    sqlx::migrate!("./migrations").run(db.pool()).await.unwrap();
    db.assert_rls_forced(false).await.unwrap();
    let tenant = TenantId::new(Uuid::new_v4());
    let user = UserId::new(Uuid::new_v4());
    let kek = Arc::new(RootKek::from_secret(&secrecy::SecretString::from("b".repeat(32))).unwrap());
    let first = UsageOutbox::new(db.clone(), kek.clone(), tenant);
    first.bind_deployment().await.unwrap();
    first.bind_deployment().await.unwrap();
    let item = record(tenant, user);
    first.enqueue(item.clone()).await.unwrap();
    first.enqueue(item.clone()).await.unwrap();
    assert_eq!(first.pending().await.unwrap().0, 1);
    let foreign = UsageOutbox::new(db.clone(), kek.clone(), TenantId::new(Uuid::new_v4()));
    assert!(foreign.bind_deployment().await.is_err());
    let negative = record(foreign.tenant, user);
    let key = negative.idempotency_key().unwrap();
    let sealed = seal_record(&kek, &negative, key).unwrap();
    let mut fixture = db.pool().begin().await.unwrap();
    sqlx::query("ALTER TABLE gateway_usage_outbox NO FORCE ROW LEVEL SECURITY")
        .execute(&mut *fixture)
        .await
        .unwrap();
    sqlx::query("INSERT INTO gateway_usage_outbox (id,tenant_id,user_id,event_key,payload_ct,payload_nonce) VALUES ($1,$2,$3,$4,$5,$6)")
        .bind(Uuid::new_v4()).bind(foreign.tenant.as_uuid()).bind(user.as_uuid()).bind(key)
        .bind(sealed.ciphertext).bind(sealed.nonce.to_vec()).execute(&mut *fixture).await.unwrap();
    sqlx::query("ALTER TABLE gateway_usage_outbox FORCE ROW LEVEL SECURITY")
        .execute(&mut *fixture)
        .await
        .unwrap();
    fixture.commit().await.unwrap();
    assert_eq!(foreign.pending().await.unwrap().0, 0);
    assert!(foreign.admission(foreign.tenant).await.is_err());
    assert!(foreign.enqueue(item.clone()).await.is_err());
    let scoped = db
        .scope_raw(tenant, UserId::new(Uuid::new_v4()))
        .await
        .unwrap();
    let mut tx = scoped;
    let hidden: i64 = sqlx::query_scalar("SELECT count(*) FROM gateway_usage_outbox")
        .fetch_one(tx.tx().as_mut())
        .await
        .unwrap();
    assert_eq!(hidden, 0);
    tx.commit().await.unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let acknowledged = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
    let flag = acknowledged.clone();
    let calls = seen.clone();
    let app = Router::new().route(
        "/internal/v1/gateway/users/{user}/quota/records",
        post(move |headers: axum::http::HeaderMap| {
            let flag = flag.clone();
            let calls = calls.clone();
            async move {
                calls
                    .lock()
                    .unwrap()
                    .push(headers["idempotency-key"].to_str().unwrap().to_string());
                if flag.load(Ordering::SeqCst) {
                    (StatusCode::ACCEPTED, r#"{"data":{"duplicate":false}}"#)
                } else {
                    (StatusCode::SERVICE_UNAVAILABLE, "")
                }
            }
        }),
    );
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let url = format!("http://{addr}");
    let http = reqwest::Client::new();
    first.deliver_one(&http, &url, "Bearer t").await.unwrap();
    assert_eq!(first.pending().await.unwrap().0, 1);
    drop(first);
    let restarted = UsageOutbox::new(db.clone(), kek, tenant);
    acknowledged.store(true, Ordering::SeqCst);
    let mut scoped = restarted.scope().await.unwrap();
    sqlx::query("UPDATE gateway_usage_outbox SET next_attempt_at = now() WHERE tenant_id = $1")
        .bind(tenant.as_uuid())
        .execute(scoped.tx().as_mut())
        .await
        .unwrap();
    scoped.commit().await.unwrap();
    restarted
        .deliver_one(&http, &url, "Bearer t")
        .await
        .unwrap();
    assert_eq!(restarted.pending().await.unwrap().0, 0);
    let seen = seen.lock().unwrap();
    assert_eq!(seen.len(), 2);
    assert_eq!(seen[0], seen[1]);
    server.abort();
}

#[tokio::test]
#[ignore = "requires a dedicated empty GATEWAY_TEST_DATABASE_URL and non-bypass RLS owner"]
async fn upgrade_preserves_existing_rows_and_tracks_outbox_migration_once() {
    let db = Db::connect(&std::env::var("GATEWAY_TEST_DATABASE_URL").unwrap(), 4)
        .await
        .unwrap();
    db.assert_rls_enforceable(false).await.unwrap();
    let full = sqlx::migrate!("./migrations");
    let previous = sqlx::migrate::Migrator {
        migrations: std::borrow::Cow::Owned(
            full.iter()
                .filter(|migration| migration.version < 1005)
                .cloned()
                .collect(),
        ),
        ..sqlx::migrate::Migrator::DEFAULT
    };
    previous.run(db.pool()).await.unwrap();
    let tenant = TenantId::new(Uuid::new_v4());
    let user = UserId::new(Uuid::new_v4());
    let session = Uuid::new_v4();
    let mut scoped = db.scope_raw(tenant, user).await.unwrap();
    sqlx::query("INSERT INTO chat_sessions (id,tenant_id,user_id,title_ct,title_nonce) VALUES ($1,$2,$3,$4,$5)")
        .bind(session).bind(tenant.as_uuid()).bind(user.as_uuid()).bind(vec![1u8,2,3]).bind(vec![0u8;12])
        .execute(scoped.tx().as_mut()).await.unwrap();
    scoped.commit().await.unwrap();
    full.run(db.pool()).await.unwrap();
    full.run(db.pool()).await.unwrap();
    db.assert_rls_forced(false).await.unwrap();
    let tracked: i64 =
        sqlx::query_scalar("SELECT count(*) FROM _sqlx_migrations WHERE version=1005 AND success")
            .fetch_one(db.pool())
            .await
            .unwrap();
    assert_eq!(tracked, 1);
    let mut scoped = db.scope_raw(tenant, user).await.unwrap();
    let title: Vec<u8> = sqlx::query_scalar("SELECT title_ct FROM chat_sessions WHERE id=$1")
        .bind(session)
        .fetch_one(scoped.tx().as_mut())
        .await
        .unwrap();
    assert_eq!(title, vec![1, 2, 3]);
    scoped.commit().await.unwrap();
}

#[test]
fn a_record_the_console_could_not_take_backs_off_exponentially_with_jitter_up_to_five_minutes() {
    let unavailable =
        Some(crate::usage_delivery::DeliveryFailure::Unavailable { retry_after: None });
    for _ in 0..50 {
        assert!((1..=1).contains(&retry_delay_seconds(0, unavailable.as_ref())));
        assert!((6..=9).contains(&retry_delay_seconds(3, unavailable.as_ref())));
        assert!((204..=307).contains(&retry_delay_seconds(20, unavailable.as_ref())));
        assert!((6..=9).contains(&retry_delay_seconds(3, None)));
    }
}

#[test]
fn a_record_the_console_asked_to_wait_for_is_retried_after_that_wait() {
    let throttled = crate::usage_delivery::DeliveryFailure::Unavailable {
        retry_after: Some(std::time::Duration::from_secs(1800)),
    };
    assert_eq!(retry_delay_seconds(0, Some(&throttled)), 1800);
}

#[test]
fn a_record_the_console_rejected_is_parked_for_hours_not_retried_in_a_burst() {
    let rejected = crate::usage_delivery::DeliveryFailure::Rejected {
        status: 400,
        reason: String::from("session_id: Invalid input"),
    };
    assert_eq!(
        retry_delay_seconds(0, Some(&rejected)),
        REJECTED_RECORD_RETRY_SECONDS
    );
}
