use anyhow::Context as _;
use std::sync::Arc;

use chrono::{DateTime, Duration, Utc};
use ellmgate_gateway::auth::AuthedUser;
use ellmgate_gateway::crypto::{self, RootKek};
use ellmgate_gateway::db::Db;
use ellmgate_gateway::ids::{TenantId, UserId};
use ellmgate_gateway::session_retention::{PURGE_BATCH_SIZE, purge_expired_sessions};
use ellmgate_gateway::test_support::fake_admin::FakeAdmin;
use gateway_core::session_export::SessionExportDeletion;
use secrecy::SecretString;
use uuid::Uuid;

fn console(deletion: Option<SessionExportDeletion>) -> FakeAdmin {
    FakeAdmin {
        session_export_deletion: deletion,
        ..FakeAdmin::default()
    }
}

fn releasing_console() -> FakeAdmin {
    console(Some(SessionExportDeletion::Deleted))
}

fn database_url() -> Option<String> {
    let url = std::env::var("GATEWAY_TEST_DATABASE_URL").ok()?;
    let trimmed = url.trim().to_string();
    if trimmed.is_empty() {
        return None;
    }
    Some(trimmed)
}

async fn connect() -> anyhow::Result<Db> {
    let url = database_url().context("GATEWAY_TEST_DATABASE_URL")?;
    Db::connect(&url, 8).await.context("connect")
}

fn kek() -> anyhow::Result<Arc<RootKek>> {
    Ok(Arc::new(
        RootKek::from_secret(&SecretString::from("r".repeat(32))).context("root kek")?,
    ))
}

struct Seeded {
    session: Uuid,
    message: Uuid,
}

async fn seed_session(
    db: &Db,
    kek: &Arc<RootKek>,
    tenant: TenantId,
    user: UserId,
    updated_at: DateTime<Utc>,
    with_children: bool,
) -> anyhow::Result<Seeded> {
    let authed = AuthedUser::for_test(tenant, user);
    let mut scoped = db.scope(&authed).await.context("scope")?;
    if with_children {
        sqlx::query("LOCK TABLE chat_sessions IN ACCESS EXCLUSIVE MODE")
            .execute(scoped.tx().as_mut())
            .await
            .context("serialise backdating")?;
    }
    let title =
        crypto::seal(kek, tenant, user, crypto::aad::SESSION_TITLE, b"title").context("seal")?;
    let session: Uuid = sqlx::query_scalar(
        "INSERT INTO chat_sessions (tenant_id, user_id, title_ct, title_nonce, updated_at)
         VALUES ($1, $2, $3, $4, $5) RETURNING id",
    )
    .bind(tenant.as_uuid())
    .bind(user.as_uuid())
    .bind(&title.ciphertext)
    .bind(title.nonce.to_vec())
    .bind(updated_at)
    .fetch_one(scoped.tx().as_mut())
    .await
    .context("insert session")?;
    let mut message = Uuid::nil();
    if with_children {
        let body = crypto::seal(kek, tenant, user, crypto::aad::MESSAGE_CONTENT, b"hello")
            .context("seal")?;
        message = sqlx::query_scalar(
            "INSERT INTO chat_messages (session_id, tenant_id, user_id, role, content_ct, content_nonce)
             VALUES ($1, $2, $3, 'user', $4, $5) RETURNING id",
        )
        .bind(session)
        .bind(tenant.as_uuid())
        .bind(user.as_uuid())
        .bind(&body.ciphertext)
        .bind(body.nonce.to_vec())
        .fetch_one(scoped.tx().as_mut())
        .await
        .context("insert message")?;
        sqlx::query("ALTER TABLE chat_sessions DISABLE TRIGGER chat_sessions_updated_at")
            .execute(scoped.tx().as_mut())
            .await
            .context("hold the touch trigger for backdating")?;
        sqlx::query("UPDATE chat_sessions SET active_leaf_id = $1, updated_at = $2 WHERE id = $3")
            .bind(message)
            .bind(updated_at)
            .bind(session)
            .execute(scoped.tx().as_mut())
            .await
            .context("set leaf")?;
        sqlx::query("ALTER TABLE chat_sessions ENABLE TRIGGER chat_sessions_updated_at")
            .execute(scoped.tx().as_mut())
            .await
            .context("restore the touch trigger")?;
        sqlx::query(
            "INSERT INTO chat_message_attachments
                 (message_id, tenant_id, user_id, filename_ct, filename_nonce, mime, size_bytes, data_ct, data_nonce)
             VALUES ($1, $2, $3, $4, $5, 'text/plain', 5, $4, $5)",
        )
        .bind(message)
        .bind(tenant.as_uuid())
        .bind(user.as_uuid())
        .bind(&body.ciphertext)
        .bind(body.nonce.to_vec())
        .execute(scoped.tx().as_mut())
        .await
        .context("insert attachment")?;
        sqlx::query(
            "INSERT INTO chat_shares (session_id, tenant_id, owner_user_id, export_id, expires_at) VALUES ($1, $2, $3, gen_random_uuid(), now() + interval '30 days')",
        )
        .bind(session)
        .bind(tenant.as_uuid())
        .bind(user.as_uuid())
        .execute(scoped.tx().as_mut())
        .await
        .context("insert share")?;
        sqlx::query(
            "INSERT INTO chat_message_tool_events
                 (session_id, user_message_id, tenant_id, user_id, tool_call_id, tool_name, content_ct, content_nonce, status)
             VALUES ($1, $2, $3, $4, 'call-1', 'search', $5, $6, 'done')",
        )
        .bind(session)
        .bind(message)
        .bind(tenant.as_uuid())
        .bind(user.as_uuid())
        .bind(&body.ciphertext)
        .bind(body.nonce.to_vec())
        .execute(scoped.tx().as_mut())
        .await
        .context("insert tool event")?;
    }
    scoped.commit().await.context("commit")?;
    Ok(Seeded { session, message })
}

async fn leaf_is_set(
    db: &Db,
    tenant: TenantId,
    user: UserId,
    session: Uuid,
) -> anyhow::Result<bool> {
    let authed = AuthedUser::for_test(tenant, user);
    let mut scoped = db.scope(&authed).await.context("scope")?;
    let leaf: Option<Uuid> =
        sqlx::query_scalar("SELECT active_leaf_id FROM chat_sessions WHERE id = $1")
            .bind(session)
            .fetch_one(scoped.tx().as_mut())
            .await
            .context("leaf")?;
    scoped.commit().await.context("commit")?;
    Ok(leaf.is_some())
}

async fn owner_counts(
    db: &Db,
    tenant: TenantId,
    user: UserId,
    seeded: &Seeded,
) -> anyhow::Result<[i64; 5]> {
    let authed = AuthedUser::for_test(tenant, user);
    let mut scoped = db.scope(&authed).await.context("scope")?;
    let mut out = [0i64; 5];
    let queries = [
        (
            "SELECT count(*) FROM chat_sessions WHERE id = $1",
            seeded.session,
        ),
        (
            "SELECT count(*) FROM chat_messages WHERE session_id = $1",
            seeded.session,
        ),
        (
            "SELECT count(*) FROM chat_message_attachments WHERE message_id = $1",
            seeded.message,
        ),
        (
            "SELECT count(*) FROM chat_shares WHERE session_id = $1",
            seeded.session,
        ),
        (
            "SELECT count(*) FROM chat_message_tool_events WHERE session_id = $1",
            seeded.session,
        ),
    ];
    for (index, (sql, id)) in queries.iter().enumerate() {
        out[index] = sqlx::query_scalar(sql)
            .bind(id)
            .fetch_one(scoped.tx().as_mut())
            .await
            .context("count")?;
    }
    scoped.commit().await.context("commit")?;
    Ok(out)
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser, non-BYPASSRLS) and applied migrations"]
async fn the_connection_cannot_bypass_row_level_security() {
    let db = connect().await.expect("connect");
    let (superuser, bypass): (bool, bool) =
        sqlx::query_as("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user")
            .fetch_one(db.pool())
            .await
            .expect("role flags");
    assert!(
        !superuser && !bypass,
        "a superuser or BYPASSRLS role would make every assertion here vacuous"
    );
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser, non-BYPASSRLS) and applied migrations"]
async fn only_stale_sessions_for_the_tenant_are_purged_with_their_children() {
    let db = connect().await.expect("connect");
    let kek = kek().expect("kek");
    let tenant = TenantId::new(Uuid::new_v4());
    let foreign = TenantId::new(Uuid::new_v4());
    let alice = UserId::new(Uuid::new_v4());
    let bob = UserId::new(Uuid::new_v4());
    let now = Utc::now();
    let cutoff = now - Duration::days(30);

    let stale_alice = seed_session(&db, &kek, tenant, alice, now - Duration::days(45), true)
        .await
        .expect("seed_session");
    let stale_bob = seed_session(&db, &kek, tenant, bob, now - Duration::days(31), true)
        .await
        .expect("seed_session");
    let fresh_alice = seed_session(&db, &kek, tenant, alice, now - Duration::days(5), true)
        .await
        .expect("seed_session");
    let at_cutoff = seed_session(&db, &kek, tenant, bob, cutoff, false)
        .await
        .expect("seed_session");
    let foreign_stale = seed_session(&db, &kek, foreign, alice, now - Duration::days(400), true)
        .await
        .expect("seed_session");

    assert_eq!(
        owner_counts(&db, tenant, alice, &stale_alice)
            .await
            .expect("owner counts"),
        [1, 1, 1, 1, 1]
    );
    assert!(
        leaf_is_set(&db, tenant, alice, stale_alice.session)
            .await
            .expect("leaf_is_set"),
        "the stale session points its active leaf at a message, as live sessions do"
    );

    let purged = purge_expired_sessions(&db, &releasing_console(), tenant, cutoff, &[], None)
        .await
        .expect("purge");
    assert_eq!(
        purged.total, 2,
        "both stale sessions in the tenant, across users"
    );
    assert_eq!(purged.per_user.get(&alice.as_uuid()), Some(&1));
    assert_eq!(purged.per_user.get(&bob.as_uuid()), Some(&1));

    assert_eq!(
        owner_counts(&db, tenant, alice, &stale_alice)
            .await
            .expect("owner counts"),
        [0, 0, 0, 0, 0],
        "messages, attachments, shares and tool events cascade with the session"
    );
    assert_eq!(
        owner_counts(&db, tenant, bob, &stale_bob)
            .await
            .expect("owner counts"),
        [0, 0, 0, 0, 0]
    );
    assert_eq!(
        owner_counts(&db, tenant, alice, &fresh_alice)
            .await
            .expect("owner counts"),
        [1, 1, 1, 1, 1]
    );
    assert_eq!(
        owner_counts(&db, tenant, bob, &at_cutoff)
            .await
            .expect("owner counts")[0],
        1,
        "a session last used exactly at the cutoff is kept"
    );
    assert_eq!(
        owner_counts(&db, foreign, alice, &foreign_stale)
            .await
            .expect("owner counts"),
        [1, 1, 1, 1, 1],
        "the foreign-tenant negative control survives"
    );
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser, non-BYPASSRLS) and applied migrations"]
async fn without_the_cutoff_setting_the_purge_scope_sees_and_deletes_nothing() {
    let db = connect().await.expect("connect");
    let kek = kek().expect("kek");
    let tenant = TenantId::new(Uuid::new_v4());
    let user = UserId::new(Uuid::new_v4());
    let stale = seed_session(
        &db,
        &kek,
        tenant,
        user,
        Utc::now() - Duration::days(900),
        true,
    )
    .await
    .expect("seed_session");

    let mut tx = db.pool().begin().await.expect("begin");
    sqlx::query("SELECT set_config('app.tenant_id', $1, true)")
        .bind(tenant.as_uuid().to_string())
        .execute(&mut *tx)
        .await
        .expect("tenant");
    sqlx::query("SELECT set_config('app.user_id', $1, true)")
        .bind(Uuid::nil().to_string())
        .execute(&mut *tx)
        .await
        .expect("user");
    let visible: i64 = sqlx::query_scalar("SELECT count(*) FROM chat_sessions")
        .fetch_one(&mut *tx)
        .await
        .expect("count");
    assert_eq!(visible, 0);
    let deleted = sqlx::query("DELETE FROM chat_sessions WHERE updated_at < now()")
        .execute(&mut *tx)
        .await
        .expect("delete")
        .rows_affected();
    assert_eq!(deleted, 0);
    sqlx::query("SELECT set_config('app.session_retention_cutoff', '', true)")
        .execute(&mut *tx)
        .await
        .expect("blank cutoff");
    let blank_visible: i64 = sqlx::query_scalar("SELECT count(*) FROM chat_sessions")
        .fetch_one(&mut *tx)
        .await
        .expect("count");
    assert_eq!(
        blank_visible, 0,
        "a blank setting is the same as no setting"
    );
    tx.commit().await.expect("commit");

    assert_eq!(
        owner_counts(&db, tenant, user, &stale)
            .await
            .expect("owner counts"),
        [1, 1, 1, 1, 1]
    );
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser, non-BYPASSRLS) and applied migrations"]
async fn large_backlogs_are_purged_in_batches_until_empty() {
    let db = connect().await.expect("connect");
    let kek = kek().expect("kek");
    let tenant = TenantId::new(Uuid::new_v4());
    let user = UserId::new(Uuid::new_v4());
    let now = Utc::now();
    let backlog = (PURGE_BATCH_SIZE as usize) * 2 + 7;
    for index in 0..backlog {
        seed_session(
            &db,
            &kek,
            tenant,
            user,
            now - Duration::days(60) - Duration::minutes(index as i64),
            false,
        )
        .await
        .expect("seed_session");
    }
    let keeper = seed_session(&db, &kek, tenant, user, now, false)
        .await
        .expect("seed_session");

    let purged = purge_expired_sessions(
        &db,
        &releasing_console(),
        tenant,
        now - Duration::days(30),
        &[],
        None,
    )
    .await
    .expect("purge");
    assert_eq!(purged.total, backlog as u64);
    assert_eq!(
        purged.per_user.get(&user.as_uuid()),
        Some(&(backlog as u64))
    );
    assert_eq!(
        owner_counts(&db, tenant, user, &keeper)
            .await
            .expect("owner counts")[0],
        1
    );

    let second = purge_expired_sessions(
        &db,
        &releasing_console(),
        tenant,
        now - Duration::days(30),
        &[],
        None,
    )
    .await
    .expect("second purge");
    assert_eq!(second.total, 0);
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser, non-BYPASSRLS) and applied migrations"]
async fn the_session_being_resumed_is_never_purged() {
    let db = connect().await.expect("connect");
    let kek = kek().expect("kek");
    let tenant = TenantId::new(Uuid::new_v4());
    let user = UserId::new(Uuid::new_v4());
    let now = Utc::now();
    let resumed = seed_session(&db, &kek, tenant, user, now - Duration::days(90), true)
        .await
        .expect("seed_session");
    let abandoned = seed_session(&db, &kek, tenant, user, now - Duration::days(90), true)
        .await
        .expect("seed_session");

    let purged = purge_expired_sessions(
        &db,
        &releasing_console(),
        tenant,
        now - Duration::days(30),
        &[resumed.session],
        None,
    )
    .await
    .expect("purge");

    assert_eq!(purged.total, 1);
    assert_eq!(purged.per_user.get(&user.as_uuid()), Some(&1));
    assert_eq!(
        owner_counts(&db, tenant, user, &resumed)
            .await
            .expect("owner counts"),
        [1, 1, 1, 1, 1],
        "the current turn's session survives even when it was stale before this turn"
    );
    assert_eq!(
        owner_counts(&db, tenant, user, &abandoned)
            .await
            .expect("owner counts"),
        [0, 0, 0, 0, 0]
    );
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser, non-BYPASSRLS) and applied migrations"]
async fn a_stale_chat_whose_shared_copy_is_held_is_kept() {
    let db = connect().await.expect("connect");
    let kek = kek().expect("kek");
    let tenant = TenantId::new(Uuid::new_v4());
    let user = UserId::new(Uuid::new_v4());
    let now = Utc::now();
    let held = seed_session(&db, &kek, tenant, user, now - Duration::days(90), true)
        .await
        .expect("seed_session");
    let unshared = seed_session(&db, &kek, tenant, user, now - Duration::days(90), false)
        .await
        .expect("seed_session");
    let admin = console(Some(SessionExportDeletion::LegalHold));

    let purged = purge_expired_sessions(&db, &admin, tenant, now - Duration::days(30), &[], None)
        .await
        .expect("purge");

    assert_eq!(purged.total, 1, "only the unshared stale chat is purged");
    assert_eq!(purged.kept_on_hold, 1);
    assert_eq!(admin.session_export_deletes().len(), 1);
    assert_eq!(
        owner_counts(&db, tenant, user, &held)
            .await
            .expect("owner counts"),
        [1, 1, 1, 1, 1],
        "the held chat keeps its messages, attachments, share and tool events"
    );
    assert_eq!(
        owner_counts(&db, tenant, user, &unshared)
            .await
            .expect("owner counts")[0],
        0
    );
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser, non-BYPASSRLS) and applied migrations"]
async fn an_unreachable_console_keeps_every_stale_shared_chat() {
    let db = connect().await.expect("connect");
    let kek = kek().expect("kek");
    let tenant = TenantId::new(Uuid::new_v4());
    let user = UserId::new(Uuid::new_v4());
    let now = Utc::now();
    let first = seed_session(&db, &kek, tenant, user, now - Duration::days(90), true)
        .await
        .expect("seed_session");
    let second = seed_session(&db, &kek, tenant, user, now - Duration::days(80), true)
        .await
        .expect("seed_session");
    let unshared = seed_session(&db, &kek, tenant, user, now - Duration::days(90), false)
        .await
        .expect("seed_session");

    let purged = purge_expired_sessions(
        &db,
        &console(None),
        tenant,
        now - Duration::days(30),
        &[],
        None,
    )
    .await
    .expect("purge");

    assert_eq!(purged.total, 1);
    assert_eq!(purged.kept_on_hold, 0);
    for shared in [&first, &second] {
        assert_eq!(
            owner_counts(&db, tenant, user, shared)
                .await
                .expect("owner counts"),
            [1, 1, 1, 1, 1]
        );
    }
    assert_eq!(
        owner_counts(&db, tenant, user, &unshared)
            .await
            .expect("owner counts")[0],
        0
    );
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser, non-BYPASSRLS) and applied migrations"]
async fn a_released_shared_copy_lets_the_stale_chat_go() {
    let db = connect().await.expect("connect");
    let kek = kek().expect("kek");
    let tenant = TenantId::new(Uuid::new_v4());
    let user = UserId::new(Uuid::new_v4());
    let now = Utc::now();
    let gone = seed_session(&db, &kek, tenant, user, now - Duration::days(90), true)
        .await
        .expect("seed_session");
    let admin = console(Some(SessionExportDeletion::NotFound));

    let purged = purge_expired_sessions(&db, &admin, tenant, now - Duration::days(30), &[], None)
        .await
        .expect("purge");

    assert_eq!(purged.total, 1);
    assert_eq!(admin.session_export_deletes().len(), 1);
    assert_eq!(
        owner_counts(&db, tenant, user, &gone)
            .await
            .expect("owner counts"),
        [0, 0, 0, 0, 0]
    );
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser, non-BYPASSRLS) and applied migrations"]
async fn a_console_refusal_for_one_export_keeps_that_chat_and_the_sweep_goes_on() {
    let db = connect().await.expect("connect");
    let kek = kek().expect("kek");
    let tenant = TenantId::new(Uuid::new_v4());
    let user = UserId::new(Uuid::new_v4());
    let now = Utc::now();
    let refused = seed_session(&db, &kek, tenant, user, now - Duration::days(90), true)
        .await
        .expect("seed_session");
    let released = seed_session(&db, &kek, tenant, user, now - Duration::days(80), true)
        .await
        .expect("seed_session");
    let admin = releasing_console();
    *admin
        .session_export_refusals
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner) = 1;

    let purged = purge_expired_sessions(&db, &admin, tenant, now - Duration::days(30), &[], None)
        .await
        .expect("purge");

    assert_eq!(purged.total, 1, "the later shared chat is still purged");
    assert_eq!(purged.kept_refused, 1);
    assert_eq!(admin.session_export_deletes().len(), 2);
    assert_eq!(
        owner_counts(&db, tenant, user, &refused)
            .await
            .expect("owner counts"),
        [1, 1, 1, 1, 1]
    );
    assert_eq!(
        owner_counts(&db, tenant, user, &released)
            .await
            .expect("owner counts"),
        [0, 0, 0, 0, 0]
    );
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser, non-BYPASSRLS) and applied migrations"]
async fn each_purge_batch_stages_its_own_retention_audit_in_the_same_transaction() {
    use ellmgate_gateway::audit_outbox::{AuditKind, AuditOutbox};
    use ellmgate_gateway::session_retention::BatchAudit;

    let db = connect().await.expect("connect");
    let kek = kek().expect("kek");
    let tenant =
        ellmgate_gateway::test_support::deployment::bound_deployment_tenant(&db, kek.clone())
            .await
            .expect("deployment tenant");
    let outbox = AuditOutbox::new(db.clone(), kek.clone(), tenant);
    outbox.clear_for_tests().await.expect("clear");
    let first = UserId::new(Uuid::new_v4());
    let second = UserId::new(Uuid::new_v4());
    let now = Utc::now();
    for user in [first, first, second] {
        seed_session(&db, &kek, tenant, user, now - Duration::days(90), false)
            .await
            .expect("seed_session");
    }
    let shared = seed_session(&db, &kek, tenant, second, now - Duration::days(85), true)
        .await
        .expect("seed_session");
    let sweep = Uuid::now_v7();
    let audit = BatchAudit::new(&outbox, sweep, now - Duration::days(30), 30);

    let purged = purge_expired_sessions(
        &db,
        &releasing_console(),
        tenant,
        now - Duration::days(30),
        &[],
        Some(audit),
    )
    .await
    .expect("purge");

    assert!(purged.total >= 4);
    assert!(purged.audited_in_batches);
    assert_eq!(
        owner_counts(&db, tenant, second, &shared)
            .await
            .expect("owner counts")[0],
        0
    );
    let staged = outbox.pending_for_tests().await.expect("pending");
    assert!(staged.len() >= 2);
    let mut staged_total = 0u64;
    for (index, pending) in staged.iter().enumerate() {
        assert_eq!(pending.record.kind(), AuditKind::SessionRetention);
        let body: serde_json::Value =
            serde_json::from_slice(pending.record.body()).expect("retention body");
        staged_total += body["sessionsPurged"].as_u64().expect("count");
        assert_eq!(body["retentionDays"], 30);
        let index = u64::try_from(index).expect("index");
        assert_eq!(
            pending.record.event_key(),
            audit.event_key(index).to_string()
        );
    }
    assert_eq!(staged_total, purged.total);
    outbox.clear_for_tests().await.expect("clear");
}
