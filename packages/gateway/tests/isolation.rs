use anyhow::Context as _;
use ellmgate_gateway::auth::AuthedUser;
use ellmgate_gateway::crypto::{self, RootKek};
use ellmgate_gateway::db::Db;
use ellmgate_gateway::ids::{TenantId, UserId};
use secrecy::SecretString;
use uuid::Uuid;

fn root_kek() -> anyhow::Result<std::sync::Arc<RootKek>> {
    Ok(std::sync::Arc::new(
        RootKek::from_secret(&SecretString::from("x".repeat(32))).context("root kek")?,
    ))
}

async fn connect() -> anyhow::Result<Db> {
    let url = std::env::var("GATEWAY_TEST_DATABASE_URL").context("GATEWAY_TEST_DATABASE_URL")?;
    Db::connect(&url, 4).await.context("connect")
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn cross_user_cannot_read_another_users_session() {
    let db = connect().await.expect("db");
    let kek = root_kek().expect("root_kek");
    let tenant = TenantId::new(Uuid::new_v4());
    let alice = UserId::new(Uuid::new_v4());
    let bob = UserId::new(Uuid::new_v4());

    let alice_authed = AuthedUser::for_test(tenant, alice);
    let mut scoped = db.scope(&alice_authed).await.expect("scope alice");
    let sealed = crypto::seal(
        &kek,
        tenant,
        alice,
        crypto::aad::SESSION_TITLE,
        b"alice secret",
    )
    .expect("seal");
    let session_id: Uuid = sqlx::query_scalar(
        "INSERT INTO chat_sessions (tenant_id, user_id, title_ct, title_nonce)
         VALUES ($1, $2, $3, $4)
         RETURNING id",
    )
    .bind(tenant.as_uuid())
    .bind(alice.as_uuid())
    .bind(&sealed.ciphertext)
    .bind(sealed.nonce.to_vec())
    .fetch_one(scoped.tx().as_mut())
    .await
    .expect("insert");
    scoped.commit().await.expect("commit");

    let bob_authed = AuthedUser::for_test(tenant, bob);
    let mut scoped = db.scope(&bob_authed).await.expect("scope bob");
    let found: Option<(Uuid,)> = sqlx::query_as("SELECT id FROM chat_sessions WHERE id = $1")
        .bind(session_id)
        .fetch_optional(scoped.tx().as_mut())
        .await
        .expect("select");
    scoped.rollback().await.expect("rollback");
    assert!(
        found.is_none(),
        "RLS allowed user B to read user A's session"
    );

    let mut scoped = db.scope(&alice_authed).await.expect("scope alice cleanup");
    sqlx::query("DELETE FROM chat_sessions WHERE id = $1")
        .bind(session_id)
        .execute(scoped.tx().as_mut())
        .await
        .expect("cleanup");
    scoped.commit().await.expect("cleanup commit");
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn cross_tenant_cannot_read() {
    let db = connect().await.expect("db");
    let kek = root_kek().expect("root_kek");
    let tenant_a = TenantId::new(Uuid::new_v4());
    let tenant_b = TenantId::new(Uuid::new_v4());
    let user = UserId::new(Uuid::new_v4());

    let alice = AuthedUser::for_test(tenant_a, user);
    let mut scoped = db.scope(&alice).await.expect("scope a");
    let sealed = crypto::seal(
        &kek,
        tenant_a,
        user,
        crypto::aad::SESSION_TITLE,
        b"tenant a secret",
    )
    .expect("seal");
    let session_id: Uuid = sqlx::query_scalar(
        "INSERT INTO chat_sessions (tenant_id, user_id, title_ct, title_nonce)
         VALUES ($1, $2, $3, $4)
         RETURNING id",
    )
    .bind(tenant_a.as_uuid())
    .bind(user.as_uuid())
    .bind(&sealed.ciphertext)
    .bind(sealed.nonce.to_vec())
    .fetch_one(scoped.tx().as_mut())
    .await
    .expect("insert");
    scoped.commit().await.expect("commit");

    let bob = AuthedUser::for_test(tenant_b, user);
    let mut scoped = db.scope(&bob).await.expect("scope b");
    let found: Option<(Uuid,)> = sqlx::query_as("SELECT id FROM chat_sessions WHERE id = $1")
        .bind(session_id)
        .fetch_optional(scoped.tx().as_mut())
        .await
        .expect("select");
    scoped.rollback().await.expect("rollback");
    assert!(found.is_none(), "RLS allowed cross-tenant read");

    let mut scoped = db.scope(&alice).await.expect("scope a cleanup");
    sqlx::query("DELETE FROM chat_sessions WHERE id = $1")
        .bind(session_id)
        .execute(scoped.tx().as_mut())
        .await
        .expect("cleanup");
    scoped.commit().await.expect("cleanup commit");
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn user_cannot_decrypt_other_users_content_even_if_rls_were_broken() {
    let kek = root_kek().expect("root_kek");
    let tenant = TenantId::new(Uuid::new_v4());
    let alice = UserId::new(Uuid::new_v4());
    let bob = UserId::new(Uuid::new_v4());

    let sealed = crypto::seal(
        &kek,
        tenant,
        alice,
        crypto::aad::MESSAGE_CONTENT,
        b"alice private",
    )
    .expect("seal");
    let result = crypto::open(&kek, tenant, bob, crypto::aad::MESSAGE_CONTENT, &sealed);
    assert!(result.is_err(), "user B decrypted user A's ciphertext");
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn set_local_does_not_leak_across_pool_checkouts() {
    let db = connect().await.expect("db");
    let tenant = TenantId::new(Uuid::new_v4());
    let alice = UserId::new(Uuid::new_v4());
    let bob = UserId::new(Uuid::new_v4());

    {
        let mut scoped = db
            .scope(&AuthedUser::for_test(tenant, alice))
            .await
            .unwrap();
        let who: (String,) = sqlx::query_as("SELECT current_setting('app.user_id', true)")
            .fetch_one(scoped.tx().as_mut())
            .await
            .unwrap();
        assert_eq!(who.0, alice.as_uuid().to_string());
        scoped.commit().await.unwrap();
    }
    {
        let mut scoped = db.scope(&AuthedUser::for_test(tenant, bob)).await.unwrap();
        let who: (String,) = sqlx::query_as("SELECT current_setting('app.user_id', true)")
            .fetch_one(scoped.tx().as_mut())
            .await
            .unwrap();
        assert_eq!(who.0, bob.as_uuid().to_string());
        scoped.commit().await.unwrap();
    }
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn cross_user_cannot_read_another_users_attachment() {
    let db = connect().await.expect("db");
    let kek = root_kek().expect("root_kek");
    let tenant = TenantId::new(Uuid::new_v4());
    let alice = UserId::new(Uuid::new_v4());
    let bob = UserId::new(Uuid::new_v4());

    let alice_authed = AuthedUser::for_test(tenant, alice);
    let mut scoped = db.scope(&alice_authed).await.expect("scope alice");
    let title = crypto::seal(&kek, tenant, alice, crypto::aad::SESSION_TITLE, b"s").expect("seal");
    let session_id: Uuid = sqlx::query_scalar(
        "INSERT INTO chat_sessions (tenant_id, user_id, title_ct, title_nonce)
         VALUES ($1, $2, $3, $4) RETURNING id",
    )
    .bind(tenant.as_uuid())
    .bind(alice.as_uuid())
    .bind(&title.ciphertext)
    .bind(title.nonce.to_vec())
    .fetch_one(scoped.tx().as_mut())
    .await
    .expect("session");
    let content =
        crypto::seal(&kek, tenant, alice, crypto::aad::MESSAGE_CONTENT, b"hi").expect("seal");
    let message_id: Uuid = sqlx::query_scalar(
        "INSERT INTO chat_messages (session_id, tenant_id, user_id, role, content_ct, content_nonce)
         VALUES ($1, $2, $3, 'user', $4, $5) RETURNING id",
    )
    .bind(session_id)
    .bind(tenant.as_uuid())
    .bind(alice.as_uuid())
    .bind(&content.ciphertext)
    .bind(content.nonce.to_vec())
    .fetch_one(scoped.tx().as_mut())
    .await
    .expect("message");
    let data = crypto::seal(
        &kek,
        tenant,
        alice,
        crypto::aad::ATTACHMENT,
        b"secret-png-bytes",
    )
    .expect("seal");
    let name =
        crypto::seal(&kek, tenant, alice, crypto::aad::ATTACHMENT, b"secret.png").expect("seal");
    let attachment_id: Uuid = sqlx::query_scalar(
        "INSERT INTO chat_message_attachments
             (message_id, tenant_id, user_id, filename_ct, filename_nonce, mime, size_bytes, data_ct, data_nonce)
         VALUES ($1, $2, $3, $4, $5, 'image/png', $6, $7, $8) RETURNING id",
    )
    .bind(message_id)
    .bind(tenant.as_uuid())
    .bind(alice.as_uuid())
    .bind(&name.ciphertext)
    .bind(name.nonce.to_vec())
    .bind(16_i64)
    .bind(&data.ciphertext)
    .bind(data.nonce.to_vec())
    .fetch_one(scoped.tx().as_mut())
    .await
    .expect("attachment");
    scoped.commit().await.expect("commit");

    let bob_authed = AuthedUser::for_test(tenant, bob);
    let mut scoped = db.scope(&bob_authed).await.expect("scope bob");
    let found: Option<(Uuid,)> =
        sqlx::query_as("SELECT id FROM chat_message_attachments WHERE id = $1")
            .bind(attachment_id)
            .fetch_optional(scoped.tx().as_mut())
            .await
            .expect("select");
    scoped.rollback().await.expect("rollback");
    assert!(
        found.is_none(),
        "RLS allowed user B to read user A's attachment"
    );

    let bob_attempt = crypto::open(
        &kek,
        tenant,
        bob,
        crypto::aad::ATTACHMENT,
        &crypto::Sealed {
            ciphertext: data.ciphertext.clone(),
            nonce: data.nonce,
        },
    );
    assert!(
        bob_attempt.is_err(),
        "user B decrypted user A's attachment bytes"
    );

    let mut scoped = db.scope(&alice_authed).await.expect("scope alice cleanup");
    sqlx::query("DELETE FROM chat_sessions WHERE id = $1")
        .bind(session_id)
        .execute(scoped.tx().as_mut())
        .await
        .expect("cleanup");
    scoped.commit().await.expect("cleanup commit");
}
