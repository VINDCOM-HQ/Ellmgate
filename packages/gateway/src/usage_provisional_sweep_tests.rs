use super::*;

#[tokio::test]
#[ignore = "requires a dedicated GATEWAY_TEST_DATABASE_URL and non-bypass RLS owner"]
async fn a_live_owner_keeps_its_rows_until_it_stops_heartbeating() -> TestResult {
    let _serial = SERIAL.lock().await;
    let fixture = fixture().await?;
    let console = console().await?;
    let user = UserId::new(Uuid::new_v4());
    let usage = ProvisionalUsage::new(template(fixture.tenant, user), None);
    let owner = fixture.outbox();
    owner.register_instance().await?;
    owner.open_provisional(&usage).await?;
    let windows = SweepWindows {
        row_stale_after: Duration::from_secs(3600),
        owner_dead_after: Duration::from_secs(120),
    };

    sweep(&fixture.outbox(), &console, windows).await?;
    assert_eq!(fixture.states(user).await?, vec!["open"]);

    let age = format!(
        "UPDATE gateway_usage_instances SET heartbeat_at = now() - interval '1 hour' WHERE tenant_id=$1 AND instance_id='{}'",
        owner.instance()
    );
    fixture.worker_exec(&age, None).await?;
    sweep(&fixture.outbox(), &console, windows).await?;
    assert_eq!(fixture.states(user).await?, vec!["swept"]);
    Ok(())
}

#[tokio::test]
#[ignore = "requires a dedicated GATEWAY_TEST_DATABASE_URL and non-bypass RLS owner"]
async fn a_patient_sweep_leaves_live_rows_alone() -> TestResult {
    let _serial = SERIAL.lock().await;
    let fixture = fixture().await?;
    let console = console().await?;
    let user = UserId::new(Uuid::new_v4());
    let usage = ProvisionalUsage::new(template(fixture.tenant, user), None);
    let owner = fixture.outbox();
    owner.register_instance().await?;
    owner.open_provisional(&usage).await?;

    sweep(&fixture.outbox(), &console, PATIENT).await?;

    assert_eq!(fixture.states(user).await?, vec!["open"]);
    Ok(())
}

#[tokio::test]
#[ignore = "requires a dedicated GATEWAY_TEST_DATABASE_URL and non-bypass RLS owner"]
async fn a_late_finalise_after_a_sweep_adds_a_true_up_for_the_difference() -> TestResult {
    let _serial = SERIAL.lock().await;
    let fixture = fixture().await?;
    let console = console().await?;
    let user = UserId::new(Uuid::new_v4());
    let usage = ProvisionalUsage::new(template(fixture.tenant, user), None);
    let outbox = fixture.outbox();
    outbox.open_provisional(&usage).await?;
    sweep_abandoned(&fixture, &outbox, &console, user).await?;

    outbox.finalize(real(&usage, 130, 44)).await?;

    let records = fixture.queued(user).await?;
    assert_eq!(records.len(), 2);
    assert_eq!(totals(&records), (130, 44));
    assert_eq!(
        records[1].idempotency_key(),
        Some(format!("{}-true-up", usage.key).as_str())
    );
    assert!(fixture.states(user).await?.is_empty());
    Ok(())
}

#[tokio::test]
#[ignore = "requires a dedicated GATEWAY_TEST_DATABASE_URL and non-bypass RLS owner"]
async fn a_true_up_is_queued_even_after_the_swept_record_was_delivered() -> TestResult {
    let _serial = SERIAL.lock().await;
    let fixture = fixture().await?;
    let console = console().await?;
    let user = UserId::new(Uuid::new_v4());
    let usage = ProvisionalUsage::new(template(fixture.tenant, user), None);
    let outbox = fixture.outbox();
    outbox.open_provisional(&usage).await?;
    sweep_abandoned(&fixture, &outbox, &console, user).await?;
    fixture
        .worker_exec(
            "DELETE FROM gateway_usage_outbox WHERE tenant_id=$1 AND user_id=$2",
            Some(user),
        )
        .await?;

    outbox.finalize(real(&usage, 130, 44)).await?;

    let records = fixture.queued(user).await?;
    assert_eq!(records.len(), 1);
    assert_eq!(totals(&records), (10, 44));
    assert_eq!(records[0].measurement_source, UsageMeasurement::Reported);
    Ok(())
}

#[tokio::test]
#[ignore = "requires a dedicated GATEWAY_TEST_DATABASE_URL and non-bypass RLS owner"]
async fn a_late_finalise_below_the_estimate_adds_nothing() -> TestResult {
    let _serial = SERIAL.lock().await;
    let fixture = fixture().await?;
    let console = console().await?;
    let user = UserId::new(Uuid::new_v4());
    let usage = ProvisionalUsage::new(template(fixture.tenant, user), None);
    let outbox = fixture.outbox();
    outbox.open_provisional(&usage).await?;
    sweep_abandoned(&fixture, &outbox, &console, user).await?;

    outbox.finalize(real(&usage, 90, 0)).await?;

    let records = fixture.queued(user).await?;
    assert_eq!(records.len(), 1);
    assert_eq!(totals(&records), (120, 0));
    Ok(())
}

#[tokio::test]
#[ignore = "requires a dedicated GATEWAY_TEST_DATABASE_URL and non-bypass RLS owner"]
async fn a_zero_settlement_is_retried_by_the_sweep_without_charging() -> TestResult {
    let _serial = SERIAL.lock().await;
    let fixture = fixture().await?;
    let console = console().await?;
    let user = UserId::new(Uuid::new_v4());
    let usage = ProvisionalUsage::new(template(fixture.tenant, user), reserved(Some("key-z")));
    let outbox = fixture.outbox();
    outbox.open_provisional(&usage).await?;
    outbox
        .finalize_provisional_settlement(user, &usage.key, 0, 0)
        .await?;

    sweep_abandoned(&fixture, &outbox, &console, user).await?;

    let settlements = console.settlements();
    assert_eq!(settlements.len(), 1);
    assert_eq!(settlements[0].1["inputTokens"], 0);
    assert!(fixture.queued(user).await?.is_empty());
    assert!(fixture.states(user).await?.is_empty());
    Ok(())
}

#[tokio::test]
#[ignore = "requires a dedicated GATEWAY_TEST_DATABASE_URL and non-bypass RLS owner"]
async fn concurrent_sweep_and_finalise_never_deadlock_and_never_lose_usage() -> TestResult {
    let _serial = SERIAL.lock().await;
    let fixture = fixture().await?;
    let console = console().await?;
    for _ in 0..20 {
        let user = UserId::new(Uuid::new_v4());
        let usage = ProvisionalUsage::new(template(fixture.tenant, user), reserved(Some("key-c")));
        let finaliser = fixture.outbox();
        let sweeper = fixture.outbox();
        finaliser.open_provisional(&usage).await?;
        let record = real(&usage, 150, 30);

        let (finalised, swept) = tokio::time::timeout(Duration::from_secs(30), async {
            tokio::join!(
                finaliser.finalize(record),
                sweep_abandoned(&fixture, &sweeper, &console, user)
            )
        })
        .await?;

        finalised?;
        swept?;
        let (input, output) = totals(&fixture.queued(user).await?);
        assert!(input >= 150 && output >= 30, "{input} {output}");
    }
    Ok(())
}

#[tokio::test]
#[ignore = "requires a dedicated GATEWAY_TEST_DATABASE_URL and non-bypass RLS owner"]
async fn a_discarded_entry_leaves_nothing_behind() -> TestResult {
    let _serial = SERIAL.lock().await;
    let fixture = fixture().await?;
    let user = UserId::new(Uuid::new_v4());
    let usage = ProvisionalUsage::new(template(fixture.tenant, user), None);
    let outbox = fixture.outbox();
    outbox.open_provisional(&usage).await?;

    outbox.discard_provisional(user, &usage.key).await?;
    outbox.discard_provisional(user, &usage.key).await?;

    assert!(fixture.states(user).await?.is_empty());
    assert!(fixture.queued(user).await?.is_empty());
    Ok(())
}

#[tokio::test]
#[ignore = "requires a dedicated GATEWAY_TEST_DATABASE_URL and non-bypass RLS owner"]
async fn another_tenant_cannot_open_an_entry() -> TestResult {
    let _serial = SERIAL.lock().await;
    let fixture = fixture().await?;
    let foreign = TenantId::new(Uuid::new_v4());
    let usage = ProvisionalUsage::new(template(foreign, UserId::new(Uuid::new_v4())), None);
    assert!(fixture.outbox().open_provisional(&usage).await.is_err());
    Ok(())
}

#[tokio::test]
#[ignore = "requires a dedicated GATEWAY_TEST_DATABASE_URL and non-bypass RLS owner"]
async fn row_level_security_hides_and_refuses_rows_under_a_foreign_tenant_scope() -> TestResult {
    let _serial = SERIAL.lock().await;
    let fixture = fixture().await?;
    let user = UserId::new(Uuid::new_v4());
    let usage = ProvisionalUsage::new(template(fixture.tenant, user), None);
    fixture.outbox().open_provisional(&usage).await?;
    let foreign = TenantId::new(Uuid::new_v4());

    let mut scoped = fixture.db.scope_raw(foreign, user).await?;
    sqlx::query("SELECT set_config('app.usage_outbox_worker', 'on', true)")
        .execute(scoped.tx().as_mut())
        .await?;
    let visible: i64 = sqlx::query_scalar("SELECT count(*) FROM gateway_usage_provisional")
        .fetch_one(scoped.tx().as_mut())
        .await?;
    let instances: i64 = sqlx::query_scalar("SELECT count(*) FROM gateway_usage_instances")
        .fetch_one(scoped.tx().as_mut())
        .await?;
    let insert = sqlx::query("INSERT INTO gateway_usage_provisional (id, tenant_id, user_id, event_key, payload_ct, payload_nonce, owner_instance) VALUES ($1, $2, $3, 'forged', '\\x00', '\\x000000000000000000000000', $1)")
        .bind(Uuid::new_v4())
        .bind(fixture.tenant.as_uuid())
        .bind(user.as_uuid())
        .execute(scoped.tx().as_mut())
        .await;
    drop(scoped);

    assert_eq!(visible, 0);
    assert_eq!(instances, 0);
    assert!(insert.is_err());
    Ok(())
}

fn auxiliary_admin(fixture: &Fixture) -> Arc<crate::web::test_admin::CountingAdmin> {
    let counting = Arc::new(crate::web::test_admin::CountingAdmin::serving(None));
    counting.budget_active.store(true, Ordering::SeqCst);
    if let Ok(mut slot) = counting.provisional_outbox.lock() {
        *slot = Some(Arc::new(fixture.outbox()));
    }
    counting
}

fn auxiliary_request() -> crate::providers::ChatRequest {
    crate::providers::ChatRequest {
        model: "gpt-test".into(),
        messages: vec![crate::providers::ChatMessage::text(
            crate::providers::MessageRole::User,
            "x".repeat(400),
        )],
        max_tokens: Some(64),
        ..crate::providers::ChatRequest::default()
    }
}

fn auxiliary_model() -> crate::admin::ModelInfo {
    crate::admin::ModelInfo {
        provider_id: "openai".into(),
        model_id: "gpt-test".into(),
    }
}

#[tokio::test]
#[ignore = "requires a dedicated GATEWAY_TEST_DATABASE_URL and non-bypass RLS owner"]
async fn an_auxiliary_call_killed_before_finalising_is_charged_once_by_the_sweep() -> TestResult {
    let _serial = SERIAL.lock().await;
    let fixture = fixture().await?;
    let console = console().await?;
    let user = UserId::new(Uuid::new_v4());
    let authed = crate::auth_context::AuthContext::for_test(fixture.tenant, user);
    let admin = auxiliary_admin(&fixture);
    let reservation = gateway_core::usage_meter::reserve_auxiliary_usage(
        admin.as_ref(),
        &authed,
        &auxiliary_model(),
        Some(Uuid::new_v4()),
        &auxiliary_request(),
    )
    .await?;
    assert_eq!(fixture.states(user).await?, vec!["open"]);
    drop(admin);

    let restarted = fixture.outbox();
    sweep_abandoned(&fixture, &restarted, &console, user).await?;
    sweep_abandoned(&fixture, &restarted, &console, user).await?;

    let records = fixture.queued(user).await?;
    assert_eq!(records.len(), 1);
    assert_eq!(totals(&records), (100, 0));
    assert_eq!(
        records[0].idempotency_key(),
        Some(reservation.provisional.key.as_str())
    );
    let settlements = console.settlements();
    assert_eq!(settlements.len(), 1);
    assert!(settlements[0].0.starts_with("user:"));
    Ok(())
}

#[tokio::test]
#[ignore = "requires a dedicated GATEWAY_TEST_DATABASE_URL and non-bypass RLS owner"]
async fn an_auxiliary_call_finalises_once_even_when_recorded_twice() -> TestResult {
    let _serial = SERIAL.lock().await;
    let fixture = fixture().await?;
    let user = UserId::new(Uuid::new_v4());
    let authed = crate::auth_context::AuthContext::for_test(fixture.tenant, user);
    let admin = auxiliary_admin(&fixture);
    let model = auxiliary_model();
    let request = auxiliary_request();
    let reservation = gateway_core::usage_meter::reserve_auxiliary_usage(
        admin.as_ref(),
        &authed,
        &model,
        None,
        &request,
    )
    .await?;
    let call = gateway_core::usage_meter::AuxiliaryCall {
        authed: &authed,
        model: &model,
        session_id: None,
        request: &request,
        completion_chars: 40,
        failed: false,
        duration_ms: 3,
    };
    let mut usage = gateway_core::usage_meter::MeteredUsage::default();
    usage.observe(&crate::providers::ChatEvent::Usage {
        prompt_tokens: 90,
        completion_tokens: 11,
        reasoning_tokens: None,
        cache_read_tokens: None,
        cache_write_tokens: None,
    });

    for _ in 0..2 {
        gateway_core::usage_meter::record_reserved_auxiliary_usage(
            admin.as_ref(),
            &call,
            &usage,
            &reservation,
        )
        .await?;
    }

    let records = fixture.queued(user).await?;
    assert_eq!(records.len(), 1);
    assert_eq!(totals(&records), (90, 11));
    assert_eq!(records[0].measurement_source, UsageMeasurement::Reported);
    assert!(fixture.states(user).await?.is_empty());
    Ok(())
}

#[tokio::test]
#[ignore = "requires a dedicated GATEWAY_TEST_DATABASE_URL and non-bypass RLS owner"]
async fn an_auxiliary_provider_refusal_leaves_nothing_to_sweep() -> TestResult {
    let _serial = SERIAL.lock().await;
    let fixture = fixture().await?;
    let user = UserId::new(Uuid::new_v4());
    let authed = crate::auth_context::AuthContext::for_test(fixture.tenant, user);
    let admin = auxiliary_admin(&fixture);
    let reservation = gateway_core::usage_meter::reserve_auxiliary_usage(
        admin.as_ref(),
        &authed,
        &auxiliary_model(),
        None,
        &auxiliary_request(),
    )
    .await?;

    gateway_core::usage_meter::release_unopened_auxiliary_usage(
        admin.as_ref(),
        &authed,
        &reservation,
        &crate::providers::ProviderError::Unavailable,
    )
    .await;

    assert!(fixture.states(user).await?.is_empty());
    assert!(fixture.queued(user).await?.is_empty());
    Ok(())
}

const AUDIT_SCHEMA: &str =
    include_str!("../../platform-core/src/schemas/usage-provisional-audit.ts");

#[test]
fn the_dead_letter_audit_matches_the_console_schema_field_for_field() -> TestResult {
    let event = dead_letter_audit_event(
        Uuid::new_v4(),
        UserId::new(Uuid::new_v4()),
        MAX_SWEEP_ATTEMPTS,
        "finalized",
        Utc::now(),
    );
    let json = serde_json::to_value(&event)?;
    let mut keys: Vec<&str> = json
        .as_object()
        .ok_or("audit event is not an object")?
        .keys()
        .map(String::as_str)
        .collect();
    keys.sort_unstable();
    assert_eq!(
        keys,
        [
            "action",
            "attempts",
            "createdAt",
            "entryId",
            "entryState",
            "initiatedBy",
            "userId"
        ]
    );
    for key in &keys {
        assert!(AUDIT_SCHEMA.contains(&format!("{key}:")), "{key}");
    }
    assert!(AUDIT_SCHEMA.contains(&format!(
        "\"{}\"",
        json["action"].as_str().unwrap_or_default()
    )));
    assert_eq!(json["initiatedBy"], "system");
    assert_eq!(json["entryState"], "finalized");
    Ok(())
}

#[test]
fn a_payload_only_opens_at_the_version_it_was_sealed_for() -> TestResult {
    let kek = RootKek::from_secret(&secrecy::SecretString::from("v".repeat(32)))?;
    let tenant = TenantId::new(Uuid::new_v4());
    let user = UserId::new(Uuid::new_v4());
    let usage = ProvisionalUsage {
        version: 2,
        ..ProvisionalUsage::new(template(tenant, user), None)
    };
    let sealed = super::super::seal_usage(&kek, &usage)?;

    let current = super::super::open_usage(
        &kek,
        tenant,
        user,
        &usage.key,
        2,
        sealed.ciphertext.clone(),
        sealed.nonce.to_vec(),
    )?;
    assert_eq!(current.version, 2);
    let replayed_under_newer_column = super::super::open_usage(
        &kek,
        tenant,
        user,
        &usage.key,
        3,
        sealed.ciphertext.clone(),
        sealed.nonce.to_vec(),
    );
    assert!(replayed_under_newer_column.is_err());
    let older_column = super::super::open_usage(
        &kek,
        tenant,
        user,
        &usage.key,
        1,
        sealed.ciphertext,
        sealed.nonce.to_vec(),
    );
    assert!(older_column.is_err());
    Ok(())
}

#[tokio::test]
#[ignore = "requires a dedicated GATEWAY_TEST_DATABASE_URL and non-bypass RLS owner"]
async fn an_older_sealed_payload_put_back_into_a_row_is_rejected() -> TestResult {
    let _serial = SERIAL.lock().await;
    let fixture = fixture().await?;
    let user = UserId::new(Uuid::new_v4());
    let usage = ProvisionalUsage::new(template(fixture.tenant, user), reserved(Some("key-v")));
    let outbox = fixture.outbox();
    outbox.open_provisional(&usage).await?;
    let original: (Vec<u8>, Vec<u8>, i64) = {
        let mut scoped = outbox.scope().await?;
        let row = sqlx::query_as(
            "SELECT payload_ct, payload_nonce, payload_version FROM gateway_usage_provisional WHERE tenant_id=$1 AND user_id=$2",
        )
        .bind(fixture.tenant.as_uuid())
        .bind(user.as_uuid())
        .fetch_one(scoped.tx().as_mut())
        .await?;
        scoped.commit().await?;
        row
    };
    assert_eq!(original.2, 1);
    outbox.checkpoint_provisional(user, &usage.key, 400).await?;

    let mut scoped = outbox.scope().await?;
    let version: i64 = sqlx::query_scalar(
        "UPDATE gateway_usage_provisional SET payload_ct=$3, payload_nonce=$4 WHERE tenant_id=$1 AND user_id=$2 RETURNING payload_version",
    )
    .bind(fixture.tenant.as_uuid())
    .bind(user.as_uuid())
    .bind(original.0)
    .bind(original.1)
    .fetch_one(scoped.tx().as_mut())
    .await?;
    scoped.commit().await?;

    assert_eq!(version, 2);
    assert!(
        outbox
            .checkpoint_provisional(user, &usage.key, 800)
            .await
            .is_err()
    );
    assert!(outbox.finalize(real(&usage, 10, 1)).await.is_err());
    fixture
        .worker_exec(
            "DELETE FROM gateway_usage_provisional WHERE tenant_id=$1 AND user_id=$2",
            Some(user),
        )
        .await?;
    Ok(())
}
