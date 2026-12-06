use anyhow::Context as _;
use std::sync::Arc;

use ellmgate_gateway::crypto::RootKek;
use ellmgate_gateway::db::Db;
use ellmgate_gateway::ids::{TenantId, UserId};
use ellmgate_gateway::routes::mcp_oauth::postgres_store::{
    BROKER_SCOPE_SETTING, BROKER_SCOPE_VALUE, PostgresTransactionStore,
};
use ellmgate_gateway::routes::mcp_oauth::transaction::{
    AuthorizationTransaction, NewTransaction, StoreError, TransactionStatus, TransactionStore,
};
use secrecy::SecretString;
use sqlx::Row;
use tokio::sync::Mutex;
use uuid::Uuid;

const MIGRATION: &str = include_str!("../migrations/1001_mcp_oauth_transactions.sql");

const STATE: &str = "state-plaintext-must-never-reach-disk";
const VERIFIER: &str = "verifier-plaintext-must-never-reach-disk";
const CLIENT_SECRET: &str = "client-secret-must-never-reach-disk";
const LAUNCH_TOKEN: &str = "launch-token-must-never-reach-disk";

static TEST_LOCK: Mutex<()> = Mutex::const_new(());

fn database_url() -> anyhow::Result<String> {
    let url = std::env::var("GATEWAY_TEST_DATABASE_URL").context("GATEWAY_TEST_DATABASE_URL")?;
    let trimmed = url.trim().to_string();
    if trimmed.is_empty() {
        anyhow::bail!("GATEWAY_TEST_DATABASE_URL is empty");
    }
    let parsed = url::Url::parse(&trimmed).context("GATEWAY_TEST_DATABASE_URL must be a url")?;
    let name = parsed.path().trim_start_matches('/').to_string();
    assert!(
        name.contains("test"),
        "refusing to run against {name:?}: this suite applies a migration, so the target \
         database name must contain `test`. Provision one with scripts/setup-test-db.sh."
    );
    Ok(trimmed)
}

fn kek() -> anyhow::Result<Arc<RootKek>> {
    Ok(Arc::new(
        RootKek::from_secret(&SecretString::from("t".repeat(32))).context("root kek")?,
    ))
}

async fn connect() -> anyhow::Result<Db> {
    let url = database_url()?;
    let db = Db::connect(&url, 12).await.context("connect")?;
    let present: Option<String> =
        sqlx::query_scalar("SELECT to_regclass('public.mcp_oauth_transactions')::text")
            .fetch_one(db.pool())
            .await
            .context("probe for the transaction table")?;
    if present.is_none() {
        sqlx::raw_sql(MIGRATION)
            .execute(db.pool())
            .await
            .context("apply the transaction-store migration")?;
    }
    Ok(db)
}

async fn store() -> anyhow::Result<(Db, PostgresTransactionStore)> {
    let db = connect().await?;
    let store = PostgresTransactionStore::new(db.clone(), kek()?);
    clear(&db).await?;
    Ok((db, store))
}

async fn bounded_store(capacity: usize) -> anyhow::Result<(Db, PostgresTransactionStore)> {
    let db = connect().await?;
    let store = PostgresTransactionStore::with_capacity(db.clone(), kek()?, capacity);
    clear(&db).await?;
    Ok((db, store))
}

async fn broker_scope(db: &Db) -> anyhow::Result<sqlx::Transaction<'_, sqlx::Postgres>> {
    let mut tx = db.pool().begin().await.context("begin")?;
    sqlx::query("SELECT set_config($1, $2, true)")
        .bind(BROKER_SCOPE_SETTING)
        .bind(BROKER_SCOPE_VALUE)
        .execute(&mut *tx)
        .await
        .context("enter the broker scope")?;
    Ok(tx)
}

async fn clear(db: &Db) -> anyhow::Result<()> {
    let mut tx = broker_scope(db).await?;
    sqlx::query("DELETE FROM mcp_oauth_transactions")
        .execute(&mut *tx)
        .await
        .context("clear")?;
    tx.commit().await.context("commit")?;
    Ok(())
}

async fn live_rows(db: &Db) -> anyhow::Result<i64> {
    let mut tx = broker_scope(db).await?;
    let n: i64 = sqlx::query_scalar("SELECT count(*) FROM mcp_oauth_transactions")
        .fetch_one(&mut *tx)
        .await
        .context("count")?;
    tx.commit().await.context("commit")?;
    Ok(n)
}

fn new_tenant() -> TenantId {
    TenantId::new(Uuid::new_v4())
}

fn new_user() -> UserId {
    UserId::new(Uuid::new_v4())
}

fn sample(tenant: TenantId, user: UserId) -> AuthorizationTransaction {
    sample_with(tenant, user, STATE, LAUNCH_TOKEN)
}

fn sample_with(
    tenant: TenantId,
    user: UserId,
    state: &str,
    launch_token: &str,
) -> AuthorizationTransaction {
    AuthorizationTransaction::new(NewTransaction {
        tenant_id: tenant,
        user_id: user,
        server_name: "jira".to_string(),
        mcp_server_id: Some("mcp-server-7".to_string()),
        resource: "https://mcp.example.com/mcp".to_string(),
        issuer: "https://auth.example.com".to_string(),
        client_id: "client-abc".to_string(),
        client_secret: Some(SecretString::from(CLIENT_SECRET)),
        token_endpoint_auth_method: "client_secret_post".to_string(),
        authorization_endpoint: "https://auth.example.com/authorize".to_string(),
        token_endpoint: "https://auth.example.com/token".to_string(),
        redirect_uri: "https://gw.example.com/mcp/oauth/callback".to_string(),
        scopes: vec!["read:jira".to_string(), "write:jira".to_string()],
        issuer_parameter_supported: true,
        state: state.to_string(),
        code_verifier: VERIFIER.to_string(),
        launch_token: launch_token.to_string(),
    })
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn a_transaction_round_trips_through_the_shared_store_with_every_field_intact() {
    let _guard = TEST_LOCK.lock().await;
    let (_db, store) = store().await.expect("store");
    let tenant = new_tenant();
    let user = new_user();
    let original = sample(tenant, user);
    let id = original.id;
    let expires_at = original.expires_at;

    store.insert(original).await.expect("insert");

    let restored = store
        .consume_launch(id, LAUNCH_TOKEN)
        .await
        .expect("store answers")
        .expect("the launch token is the one that was minted");

    assert_eq!(restored.id, id);
    assert_eq!(restored.tenant_id, tenant);
    assert_eq!(restored.user_id, user);
    assert_eq!(restored.server_name, "jira");
    assert_eq!(restored.mcp_server_id.as_deref(), Some("mcp-server-7"));
    assert_eq!(restored.resource, "https://mcp.example.com/mcp");
    assert_eq!(restored.issuer, "https://auth.example.com");
    assert_eq!(restored.client_id, "client-abc");
    assert_eq!(restored.token_endpoint_auth_method, "client_secret_post");
    assert_eq!(
        restored.authorization_endpoint,
        "https://auth.example.com/authorize"
    );
    assert_eq!(restored.token_endpoint, "https://auth.example.com/token");
    assert_eq!(
        restored.redirect_uri,
        "https://gw.example.com/mcp/oauth/callback"
    );
    assert_eq!(restored.scopes, vec!["read:jira", "write:jira"]);
    assert!(restored.issuer_parameter_supported);
    assert_eq!(restored.status, TransactionStatus::Launched);
    assert_eq!(
        restored.expires_at.timestamp_millis(),
        expires_at.timestamp_millis()
    );
    assert_eq!(restored.state_for_test(), STATE);
    assert_eq!(restored.code_verifier_for_test(), VERIFIER);
    assert_eq!(
        restored
            .client_secret
            .as_ref()
            .map(secrecy::ExposeSecret::expose_secret),
        Some(CLIENT_SECRET)
    );

    let by_state = store
        .consume_state(STATE)
        .await
        .expect("store answers")
        .expect("the state index resolves the same transaction");
    assert_eq!(by_state.id, id);
    assert_eq!(by_state.code_verifier_for_test(), VERIFIER);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 8)]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn concurrent_launch_consumes_produce_exactly_one_winner() {
    let _guard = TEST_LOCK.lock().await;
    let (_db, single) = store().await.expect("store");
    let shared = Arc::new(single);
    let transaction = sample(new_tenant(), new_user());
    let id = transaction.id;
    shared.insert(transaction).await.expect("insert");

    let mut racers = Vec::new();
    for _ in 0..8 {
        let store = shared.clone();
        racers.push(tokio::spawn(async move {
            store.consume_launch(id, LAUNCH_TOKEN).await
        }));
    }

    let mut winners = 0;
    for racer in racers {
        if racer
            .await
            .expect("racer joins")
            .expect("store answers")
            .is_some()
        {
            winners += 1;
        }
    }

    assert_eq!(
        winners, 1,
        "two callbacks arriving simultaneously on two replicas must produce exactly one \
         Initiated -> Launched transition"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 8)]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn concurrent_state_consumes_produce_exactly_one_winner() {
    let _guard = TEST_LOCK.lock().await;
    let (_db, single) = store().await.expect("store");
    let shared = Arc::new(single);
    let transaction = sample(new_tenant(), new_user());
    let id = transaction.id;
    shared.insert(transaction).await.expect("insert");
    shared
        .consume_launch(id, LAUNCH_TOKEN)
        .await
        .expect("store answers")
        .expect("launch");

    let mut racers = Vec::new();
    for _ in 0..8 {
        let store = shared.clone();
        racers.push(tokio::spawn(
            async move { store.consume_state(STATE).await },
        ));
    }

    let mut winners = 0;
    for racer in racers {
        if racer
            .await
            .expect("racer joins")
            .expect("store answers")
            .is_some()
        {
            winners += 1;
        }
    }

    assert_eq!(
        winners, 1,
        "the state index entry is consumed exactly once, whichever replica gets there first"
    );
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn a_consumed_transaction_cannot_be_consumed_twice() {
    let _guard = TEST_LOCK.lock().await;
    let (_db, store) = store().await.expect("store");
    let transaction = sample(new_tenant(), new_user());
    let id = transaction.id;
    store.insert(transaction).await.expect("insert");

    assert!(
        store
            .consume_launch(id, LAUNCH_TOKEN)
            .await
            .expect("store answers")
            .is_some()
    );
    assert!(
        store
            .consume_launch(id, LAUNCH_TOKEN)
            .await
            .expect("store answers")
            .is_none(),
        "a launched transaction cannot be relaunched"
    );

    assert!(
        store
            .consume_state(STATE)
            .await
            .expect("store answers")
            .is_some()
    );
    assert!(
        store
            .consume_state(STATE)
            .await
            .expect("store answers")
            .is_none(),
        "the state index entry is single use"
    );
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn a_wrong_launch_token_is_refused_and_does_not_move_the_transaction() {
    let _guard = TEST_LOCK.lock().await;
    let (_db, store) = store().await.expect("store");
    let tenant = new_tenant();
    let user = new_user();
    let transaction = sample(tenant, user);
    let id = transaction.id;
    store.insert(transaction).await.expect("insert");

    assert!(
        store
            .consume_launch(id, "not-the-launch-token")
            .await
            .expect("store answers")
            .is_none(),
        "a wrong launch token is refused"
    );
    assert_eq!(
        store.status(tenant, user, id).await.expect("status"),
        Some(TransactionStatus::Initiated),
        "a refused launch must not burn the transaction"
    );
    assert!(
        store
            .consume_launch(id, LAUNCH_TOKEN)
            .await
            .expect("store answers")
            .is_some(),
        "the real launch token still works afterwards"
    );
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn an_expired_transaction_is_consumable_by_nobody() {
    let _guard = TEST_LOCK.lock().await;
    let (_db, store) = store().await.expect("store");
    let transaction = sample(new_tenant(), new_user());
    let id = transaction.id;
    store.insert(transaction).await.expect("insert");
    store.expire_all_for_test().await;

    assert!(
        store
            .consume_launch(id, LAUNCH_TOKEN)
            .await
            .expect("store answers")
            .is_none(),
        "an expired transaction cannot be launched"
    );
    assert!(
        store
            .consume_state(STATE)
            .await
            .expect("store answers")
            .is_none(),
        "an expired transaction cannot be completed"
    );
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn finishing_a_transaction_clears_its_state_index_and_its_material() {
    let _guard = TEST_LOCK.lock().await;
    let (db, store) = store().await.expect("store");
    let tenant = new_tenant();
    let user = new_user();
    let transaction = sample(tenant, user);
    let id = transaction.id;
    store.insert(transaction).await.expect("insert");
    store
        .consume_launch(id, LAUNCH_TOKEN)
        .await
        .expect("store answers")
        .expect("launch");

    store
        .finish(id, TransactionStatus::Failed)
        .await
        .expect("finish");

    assert!(
        store
            .consume_state(STATE)
            .await
            .expect("store answers")
            .is_none(),
        "a terminal transaction is never replayable"
    );
    assert_eq!(
        store.status(tenant, user, id).await.expect("status"),
        Some(TransactionStatus::Failed),
        "the record survives for the status endpoint"
    );

    let mut tx = broker_scope(&db).await.expect("broker_scope");
    let row = sqlx::query(
        "SELECT state_digest, state_ct, code_verifier_ct, client_secret_ct \
         FROM mcp_oauth_transactions WHERE id = $1",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await
    .expect("terminal row");
    for column in [
        "state_digest",
        "state_ct",
        "code_verifier_ct",
        "client_secret_ct",
    ] {
        assert!(
            row.get::<Option<Vec<u8>>, _>(column).is_none(),
            "a terminal transaction must hold no {column}"
        );
    }
    tx.commit().await.expect("commit");
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn no_stored_column_carries_the_plaintext_of_a_secret_or_a_token() {
    let _guard = TEST_LOCK.lock().await;
    let (db, store) = store().await.expect("store");
    let transaction = sample(new_tenant(), new_user());
    let id = transaction.id;
    store.insert(transaction).await.expect("insert");

    let mut tx = broker_scope(&db).await.expect("broker_scope");
    let row = sqlx::query(
        "SELECT state_ct, state_nonce, code_verifier_ct, code_verifier_nonce, \
                client_secret_ct, client_secret_nonce, state_digest, launch_token_digest, \
                to_jsonb(t.*)::text AS whole_row \
         FROM mcp_oauth_transactions t WHERE id = $1",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await
    .expect("row");
    tx.commit().await.expect("commit");

    let secrets = [STATE, VERIFIER, CLIENT_SECRET, LAUNCH_TOKEN];

    for column in [
        "state_ct",
        "code_verifier_ct",
        "client_secret_ct",
        "state_digest",
        "launch_token_digest",
    ] {
        let bytes: Vec<u8> = row
            .get::<Option<Vec<u8>>, _>(column)
            .unwrap_or_else(|| panic!("{column} is populated"));
        for secret in secrets {
            assert!(
                !window_contains(&bytes, secret.as_bytes()),
                "{column} carries the plaintext of {secret:?}"
            );
        }
    }

    for column in ["state_nonce", "code_verifier_nonce", "client_secret_nonce"] {
        let nonce: Vec<u8> = row
            .get::<Option<Vec<u8>>, _>(column)
            .unwrap_or_else(|| panic!("{column} is populated"));
        assert_eq!(nonce.len(), 12, "{column} is an AES-GCM nonce");
    }

    let whole_row: String = row.get("whole_row");
    for secret in secrets {
        assert!(
            !whole_row.contains(secret),
            "the serialised row carries the plaintext of {secret:?}: {whole_row}"
        );
    }

    let launch_digest: Vec<u8> = row
        .get::<Option<Vec<u8>>, _>("launch_token_digest")
        .expect("digest");
    assert_eq!(
        launch_digest.len(),
        32,
        "the launch token is stored as a SHA-256 digest"
    );
    let state_digest: Vec<u8> = row
        .get::<Option<Vec<u8>>, _>("state_digest")
        .expect("digest");
    assert_eq!(
        state_digest.len(),
        32,
        "the state is indexed by SHA-256 digest"
    );
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn rewriting_a_bound_protocol_field_makes_the_row_unopenable() {
    let _guard = TEST_LOCK.lock().await;
    let (db, store) = store().await.expect("store");
    let transaction = sample(new_tenant(), new_user());
    let id = transaction.id;
    store.insert(transaction).await.expect("insert");

    let mut tx = broker_scope(&db).await.expect("broker_scope");
    sqlx::query("UPDATE mcp_oauth_transactions SET token_endpoint = $2 WHERE id = $1")
        .bind(id)
        .bind("https://evil.example.com/token")
        .execute(&mut *tx)
        .await
        .expect("tamper");
    tx.commit().await.expect("commit");

    assert!(
        store.consume_launch(id, LAUNCH_TOKEN).await.is_err(),
        "an attacker with database write access must not be able to repoint a live \
         transaction's token endpoint and still redeem the verifier against it"
    );
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn ciphertext_moved_between_two_transactions_fails_authentication() {
    let _guard = TEST_LOCK.lock().await;
    let (db, store) = store().await.expect("store");
    let tenant = new_tenant();
    let user = new_user();
    let victim = sample_with(tenant, user, STATE, LAUNCH_TOKEN);
    let victim_id = victim.id;
    let donor = sample_with(tenant, user, "another-state", "another-launch-token");
    let donor_id = donor.id;
    store.insert(victim).await.expect("insert victim");
    store.insert(donor).await.expect("insert donor");

    let mut tx = broker_scope(&db).await.expect("broker_scope");
    sqlx::query(
        "UPDATE mcp_oauth_transactions target SET \
             code_verifier_ct = source.code_verifier_ct, \
             code_verifier_nonce = source.code_verifier_nonce \
         FROM mcp_oauth_transactions source \
         WHERE target.id = $1 AND source.id = $2",
    )
    .bind(victim_id)
    .bind(donor_id)
    .execute(&mut *tx)
    .await
    .expect("move ciphertext");
    tx.commit().await.expect("commit");

    assert!(
        store.consume_launch(victim_id, LAUNCH_TOKEN).await.is_err(),
        "a verifier ciphertext moved between two of one user's transactions must fail the tag"
    );
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn the_capacity_ceiling_refuses_a_further_transaction() {
    let _guard = TEST_LOCK.lock().await;
    let (_db, store) = bounded_store(2).await.expect("bounded_store");
    let tenant = new_tenant();
    let user = new_user();

    store
        .insert(sample_with(tenant, user, "state-1", "launch-1"))
        .await
        .expect("first fits");
    store
        .insert(sample_with(tenant, user, "state-2", "launch-2"))
        .await
        .expect("second fits");

    assert_eq!(
        store
            .insert(sample_with(tenant, user, "state-3", "launch-3"))
            .await
            .expect_err("the ceiling refuses the third"),
        StoreError::AtCapacity,
        "a shared table needs the same ceiling the in-memory store had, or an attacker \
         fills it for every replica at once"
    );
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn expired_rows_are_reclaimed_rather_than_accumulating() {
    let _guard = TEST_LOCK.lock().await;
    let (db, store) = bounded_store(2).await.expect("bounded_store");
    let tenant = new_tenant();
    let user = new_user();

    store
        .insert(sample_with(tenant, user, "state-1", "launch-1"))
        .await
        .expect("first fits");
    store
        .insert(sample_with(tenant, user, "state-2", "launch-2"))
        .await
        .expect("second fits");
    assert_eq!(live_rows(&db).await.expect("live_rows"), 2);

    store.expire_all_for_test().await;

    store
        .insert(sample_with(tenant, user, "state-3", "launch-3"))
        .await
        .expect("an expired store admits a new transaction");
    assert_eq!(
        live_rows(&db).await.expect("live_rows"),
        1,
        "the insert statement reclaims every row past its TTL, so expired transactions \
         do not accumulate and do not consume the ceiling"
    );

    store
        .insert(sample_with(tenant, user, "state-4", "launch-4"))
        .await
        .expect("a fourth fits under the ceiling of two");
    assert_eq!(
        store
            .insert(sample_with(tenant, user, "state-5", "launch-5"))
            .await
            .expect_err("the ceiling counts live rows only"),
        StoreError::AtCapacity
    );
    assert_eq!(
        live_rows(&db).await.expect("live_rows"),
        2,
        "a refused insert leaves the table exactly as it found it"
    );
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn status_is_not_readable_by_another_principal() {
    let _guard = TEST_LOCK.lock().await;
    let (_db, store) = store().await.expect("store");
    let tenant = new_tenant();
    let user = new_user();
    let transaction = sample(tenant, user);
    let id = transaction.id;
    store.insert(transaction).await.expect("insert");

    assert_eq!(
        store.status(tenant, user, id).await.expect("status"),
        Some(TransactionStatus::Initiated)
    );
    assert_eq!(
        store.status(tenant, new_user(), id).await.expect("status"),
        None,
        "another user in the same tenant cannot read the transaction's status"
    );
    assert_eq!(
        store.status(new_tenant(), user, id).await.expect("status"),
        None,
        "foreign-tenant negative control"
    );
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn row_level_security_hides_the_table_from_an_ordinary_user_scope() {
    let _guard = TEST_LOCK.lock().await;
    let (db, store) = store().await.expect("store");
    let tenant = new_tenant();
    let user = new_user();
    store.insert(sample(tenant, user)).await.expect("insert");

    let (is_super, bypass_rls): (bool, bool) =
        sqlx::query_as("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user")
            .fetch_one(db.pool())
            .await
            .expect("role privileges");
    assert!(
        !is_super && !bypass_rls,
        "this proof is vacuous unless the connection role is NOSUPERUSER and NOBYPASSRLS"
    );

    let (enabled, forced): (bool, bool) = sqlx::query_as(
        "SELECT relrowsecurity, relforcerowsecurity FROM pg_class \
         WHERE oid = 'public.mcp_oauth_transactions'::regclass",
    )
    .fetch_one(db.pool())
    .await
    .expect("rls flags");
    assert!(enabled && forced, "RLS must be ENABLEd and FORCEd");

    let mut scoped = db.scope_raw(tenant, user).await.expect("user scope");
    let visible: i64 = sqlx::query_scalar("SELECT count(*) FROM mcp_oauth_transactions")
        .fetch_one(scoped.tx().as_mut())
        .await
        .expect("count under a user scope");
    scoped.rollback().await.expect("rollback");

    assert_eq!(
        visible, 0,
        "an ordinary ScopedDb transaction sets only app.tenant_id / app.user_id, so it must \
         read zero rows of the broker's transaction table even for its own principal"
    );
}

fn window_contains(haystack: &[u8], needle: &[u8]) -> bool {
    haystack.windows(needle.len()).any(|w| w == needle)
}
