use anyhow::Context as _;
use ellmgate_gateway::admin::ValidatedIntegrationKey;
use ellmgate_gateway::auth::AuthedUser;
use ellmgate_gateway::auth_context::AuthContext;
use ellmgate_gateway::crypto::{self, RootKek};
use ellmgate_gateway::db::Db;
use ellmgate_gateway::ids::{TenantId, UserId};
use secrecy::SecretString;
use std::sync::Arc;
use uuid::Uuid;

fn integration_ctx(tenant: TenantId, user: UserId) -> AuthContext {
    let label = format!("live-sim:{}:user:0", Uuid::new_v4());
    let validated = ValidatedIntegrationKey {
        key_id: Uuid::new_v4(),
        tenant_id: tenant.as_uuid().to_string(),
        acting_user_id: user.as_uuid().to_string(),
        agent_registration_id: None,
        role_ids: Arc::from([]),
        label: label.clone(),
        allowed_model_ids: Arc::from([]),
        rate_limit_rpm: None,
        ip_allowlist: Arc::from([]),
        mcp_server_names: Arc::from([]),
        allow_client_declared_tools: false,
        client_execution_rules: Default::default(),
        plant_canary_tokens: true,
    };
    AuthContext::integration(AuthedUser::from_integration(tenant, user, label), validated)
}

fn root_kek() -> anyhow::Result<Arc<RootKek>> {
    Ok(Arc::new(
        RootKek::from_secret(&SecretString::from("x".repeat(32))).context("root kek")?,
    ))
}

async fn connect() -> anyhow::Result<Db> {
    let url = std::env::var("GATEWAY_TEST_DATABASE_URL").context("GATEWAY_TEST_DATABASE_URL")?;
    Db::connect(&url, 4).await.context("connect")
}

async fn make_session(
    db: &Db,
    kek: &Arc<RootKek>,
    tenant: TenantId,
    user: UserId,
) -> anyhow::Result<Uuid> {
    let authed = AuthedUser::for_test(tenant, user);
    let mut scoped = db.scope(&authed).await.context("scope")?;
    let sealed = crypto::seal(
        kek,
        tenant,
        user,
        crypto::aad::SESSION_TITLE,
        b"secret title",
    )
    .context("seal")?;
    let id: Uuid = sqlx::query_scalar(
        "INSERT INTO chat_sessions (tenant_id, user_id, title_ct, title_nonce)
         VALUES ($1,$2,$3,$4) RETURNING id",
    )
    .bind(tenant.as_uuid())
    .bind(user.as_uuid())
    .bind(&sealed.ciphertext)
    .bind(sealed.nonce.to_vec())
    .fetch_one(scoped.tx().as_mut())
    .await
    .context("insert session")?;
    scoped.commit().await.context("commit")?;
    Ok(id)
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + migrations"]
async fn share_resolution_is_tenant_scoped_not_user_scoped() {
    let db = connect().await.expect("connect");
    let kek = root_kek().expect("root_kek");
    let tenant = TenantId::new(Uuid::new_v4());
    let owner = UserId::new(Uuid::new_v4());
    let peer = UserId::new(Uuid::new_v4());
    let outsider_tenant = TenantId::new(Uuid::new_v4());
    let outsider = UserId::new(Uuid::new_v4());

    let session_id = make_session(&db, &kek, tenant, owner)
        .await
        .expect("make_session");

    let mut scoped = db
        .scope(&AuthedUser::for_test(tenant, owner))
        .await
        .unwrap();
    let share_id: Uuid = sqlx::query_scalar(
        "INSERT INTO chat_shares (session_id, tenant_id, owner_user_id, export_id, expires_at)
         VALUES ($1,$2,$3,gen_random_uuid(),now() + interval '30 days') RETURNING id",
    )
    .bind(session_id)
    .bind(tenant.as_uuid())
    .bind(owner.as_uuid())
    .fetch_one(scoped.tx().as_mut())
    .await
    .expect("insert share");
    scoped.commit().await.unwrap();

    let mut scoped = db.scope(&AuthedUser::for_test(tenant, peer)).await.unwrap();
    let found: Option<(Uuid, Uuid)> =
        sqlx::query_as("SELECT session_id, owner_user_id FROM chat_shares WHERE id = $1")
            .bind(share_id)
            .fetch_optional(scoped.tx().as_mut())
            .await
            .unwrap();
    scoped.rollback().await.unwrap();
    assert!(found.is_some(), "same-tenant peer could not resolve share");
    assert_eq!(found.unwrap().1, owner.as_uuid(), "resolved wrong owner");

    let mut scoped = db
        .scope(&AuthedUser::for_test(outsider_tenant, outsider))
        .await
        .unwrap();
    let leaked: Option<(Uuid,)> =
        sqlx::query_as("SELECT session_id FROM chat_shares WHERE id = $1")
            .bind(share_id)
            .fetch_optional(scoped.tx().as_mut())
            .await
            .unwrap();
    scoped.rollback().await.unwrap();
    assert!(leaked.is_none(), "cross-tenant user resolved a share");
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + migrations"]
async fn share_revoke_is_owner_scoped() {
    let db = connect().await.expect("connect");
    let kek = root_kek().expect("root_kek");
    let tenant = TenantId::new(Uuid::new_v4());
    let owner = UserId::new(Uuid::new_v4());
    let peer = UserId::new(Uuid::new_v4());

    let session_id = make_session(&db, &kek, tenant, owner)
        .await
        .expect("make_session");
    let mut scoped = db
        .scope(&AuthedUser::for_test(tenant, owner))
        .await
        .unwrap();
    let share_id: Uuid = sqlx::query_scalar(
        "INSERT INTO chat_shares (session_id, tenant_id, owner_user_id, export_id, expires_at)
         VALUES ($1,$2,$3,gen_random_uuid(),now() + interval '30 days') RETURNING id",
    )
    .bind(session_id)
    .bind(tenant.as_uuid())
    .bind(owner.as_uuid())
    .fetch_one(scoped.tx().as_mut())
    .await
    .unwrap();
    scoped.commit().await.unwrap();

    let mut scoped = db.scope(&AuthedUser::for_test(tenant, peer)).await.unwrap();
    let deleted = sqlx::query("DELETE FROM chat_shares WHERE id = $1")
        .bind(share_id)
        .execute(scoped.tx().as_mut())
        .await
        .unwrap();
    scoped.commit().await.unwrap();
    assert_eq!(deleted.rows_affected(), 0, "non-owner revoked a share");

    let mut scoped = db
        .scope(&AuthedUser::for_test(tenant, owner))
        .await
        .unwrap();
    let deleted = sqlx::query("DELETE FROM chat_shares WHERE id = $1")
        .bind(share_id)
        .execute(scoped.tx().as_mut())
        .await
        .unwrap();
    scoped.commit().await.unwrap();
    assert_eq!(
        deleted.rows_affected(),
        1,
        "owner could not revoke own share"
    );
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + migrations"]
async fn shared_read_uses_owner_identity_to_decrypt() {
    let db = connect().await.expect("connect");
    let kek = root_kek().expect("root_kek");
    let tenant = TenantId::new(Uuid::new_v4());
    let owner = UserId::new(Uuid::new_v4());

    let authed = AuthedUser::for_test(tenant, owner);
    let mut scoped = db.scope(&authed).await.unwrap();
    let sealed = crypto::seal(
        &kek,
        tenant,
        owner,
        crypto::aad::SESSION_TITLE,
        b"owner title",
    )
    .unwrap();
    let session_id: Uuid = sqlx::query_scalar(
        "INSERT INTO chat_sessions (tenant_id,user_id,title_ct,title_nonce)
         VALUES ($1,$2,$3,$4) RETURNING id",
    )
    .bind(tenant.as_uuid())
    .bind(owner.as_uuid())
    .bind(&sealed.ciphertext)
    .bind(sealed.nonce.to_vec())
    .fetch_one(scoped.tx().as_mut())
    .await
    .unwrap();
    scoped.commit().await.unwrap();

    let mut owner_scoped = db.scope_raw(tenant, owner).await.unwrap();
    let row: (Vec<u8>, Vec<u8>) =
        sqlx::query_as("SELECT title_ct, title_nonce FROM chat_sessions WHERE id = $1")
            .bind(session_id)
            .fetch_one(owner_scoped.tx().as_mut())
            .await
            .unwrap();
    owner_scoped.commit().await.unwrap();
    let nonce: [u8; 12] = row.1.as_slice().try_into().unwrap();
    let plaintext = crypto::open(
        &kek,
        tenant,
        owner,
        crypto::aad::SESSION_TITLE,
        &crypto::Sealed {
            ciphertext: row.0,
            nonce,
        },
    )
    .expect("owner-identity decrypt");
    assert_eq!(plaintext, b"owner title");
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + migrations"]
async fn folder_is_not_visible_to_other_users() {
    let db = connect().await.expect("connect");
    let kek = root_kek().expect("root_kek");
    let tenant = TenantId::new(Uuid::new_v4());
    let owner = UserId::new(Uuid::new_v4());
    let peer = UserId::new(Uuid::new_v4());

    let mut scoped = db
        .scope(&AuthedUser::for_test(tenant, owner))
        .await
        .unwrap();
    let sealed = crypto::seal(&kek, tenant, owner, crypto::aad::FOLDER_NAME, b"Private").unwrap();
    let folder_id: Uuid = sqlx::query_scalar(
        "INSERT INTO chat_folders (tenant_id,user_id,name_ct,name_nonce)
         VALUES ($1,$2,$3,$4) RETURNING id",
    )
    .bind(tenant.as_uuid())
    .bind(owner.as_uuid())
    .bind(&sealed.ciphertext)
    .bind(sealed.nonce.to_vec())
    .fetch_one(scoped.tx().as_mut())
    .await
    .unwrap();
    scoped.commit().await.unwrap();

    let mut scoped = db.scope(&AuthedUser::for_test(tenant, peer)).await.unwrap();
    let found: Option<(Uuid,)> = sqlx::query_as("SELECT id FROM chat_folders WHERE id = $1")
        .bind(folder_id)
        .fetch_optional(scoped.tx().as_mut())
        .await
        .unwrap();
    scoped.rollback().await.unwrap();
    assert!(found.is_none(), "another user saw a private folder");
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + migrations"]
async fn chat_menu_changes_persist_for_the_owner_and_reject_peer_access() -> anyhow::Result<()> {
    use axum::{
        Json,
        body::to_bytes,
        extract::{Path, State},
    };
    use ellmgate_gateway::admin::{AdminClient, UserStatus};
    use ellmgate_gateway::routes::{folders, sessions};
    use ellmgate_gateway::test_support::fake_admin::FakeAdmin;
    use ellmgate_gateway_api::{
        common::Data,
        folders::{FolderRequest, FolderView},
        sessions::UpdateSessionRequest,
    };

    let db = connect().await?;
    let kek = root_kek()?;
    let admin: Arc<dyn AdminClient> = Arc::new(FakeAdmin {
        user_status: Some(UserStatus {
            enabled: true,
            tenant_enabled: true,
            suspended: false,
        }),
        ..FakeAdmin::default()
    });
    let tenant = TenantId::new(Uuid::new_v4());
    let owner = UserId::new(Uuid::new_v4());
    let peer = UserId::new(Uuid::new_v4());
    let session_id = make_session(&db, &kek, tenant, owner).await?;
    let create = async |user, name: &str| -> anyhow::Result<Uuid> {
        let res = folders::create(
            AuthedUser::for_test(tenant, user),
            State(db.clone()),
            State(kek.clone()),
            State(admin.clone()),
            Json(FolderRequest {
                name: name.to_string(),
            }),
        )
        .await?;
        assert_eq!(res.status(), axum::http::StatusCode::CREATED);
        let row: Data<FolderView> =
            serde_json::from_slice(&to_bytes(res.into_body(), 4096).await?)?;
        assert_eq!(row.data.name, name);
        Ok(row.data.id)
    };
    let update = async |user, body| {
        sessions::update(
            AuthedUser::for_test(tenant, user),
            State(db.clone()),
            State(kek.clone()),
            State(admin.clone()),
            Path(session_id),
            Json(body),
        )
        .await
    };
    let move_to = |folder| {
        update(
            owner,
            UpdateSessionRequest {
                folder_id: Some(folder),
                ..Default::default()
            },
        )
    };
    let reload = async |user| {
        sessions::get(
            AuthedUser::for_test(tenant, user),
            State(db.clone()),
            State(kek.clone()),
            Path(session_id),
        )
        .await
    };
    let delete = async |user| {
        sessions::delete_one(
            AuthContext::oidc(AuthedUser::for_test(tenant, user)),
            State(db.clone()),
            State(admin.clone()),
            State(ellmgate_gateway::audit_outbox::AuditOutboxHandle::default()),
            Path(session_id),
        )
        .await
    };
    let first = create(owner, "First folder").await?;
    let second = create(owner, "Second folder").await?;
    let foreign = create(peer, "Private folder").await?;
    for id in [first, second] {
        assert_eq!(move_to(Some(id)).await?.0.data.folder_id, Some(id));
        assert_eq!(reload(owner).await?.0.data.folder_id, Some(id));
    }
    use ellmgate_gateway::error::GatewayError;
    assert!(matches!(
        move_to(Some(foreign)).await,
        Err(GatewayError::NotFound)
    ));
    assert_eq!(reload(owner).await?.0.data.folder_id, Some(second));
    assert_eq!(move_to(None).await?.0.data.folder_id, None);
    assert_eq!(reload(owner).await?.0.data.folder_id, None);
    let rename = |title: &str| UpdateSessionRequest {
        title: Some(title.to_string()),
        ..Default::default()
    };
    assert!(matches!(reload(peer).await, Err(GatewayError::NotFound)));
    assert!(matches!(
        update(peer, rename("Peer title")).await,
        Err(GatewayError::NotFound)
    ));
    assert!(matches!(delete(peer).await, Err(GatewayError::NotFound)));
    assert_eq!(
        update(owner, rename("Renamed")).await?.0.data.title,
        "Renamed"
    );
    assert_eq!(reload(owner).await?.0.data.title, "Renamed");
    for archived in [true, false] {
        let body = UpdateSessionRequest {
            archived: Some(archived),
            ..Default::default()
        };
        assert_eq!(
            update(owner, body).await?.0.data.archived_at.is_some(),
            archived
        );
        let session = reload(owner).await?.0.data;
        assert_eq!(session.archived_at.is_some(), archived);
        assert_eq!(session.title, "Renamed");
    }
    assert_eq!(delete(owner).await?, axum::http::StatusCode::NO_CONTENT);
    assert!(matches!(reload(owner).await, Err(GatewayError::NotFound)));
    Ok(())
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + migrations"]
async fn deleting_folder_unfiles_sessions_but_keeps_them() {
    let db = connect().await.expect("connect");
    let kek = root_kek().expect("root_kek");
    let tenant = TenantId::new(Uuid::new_v4());
    let owner = UserId::new(Uuid::new_v4());
    let authed = AuthedUser::for_test(tenant, owner);

    let mut scoped = db.scope(&authed).await.unwrap();
    let sealed = crypto::seal(&kek, tenant, owner, crypto::aad::FOLDER_NAME, b"F").unwrap();
    let folder_id: Uuid = sqlx::query_scalar(
        "INSERT INTO chat_folders (tenant_id,user_id,name_ct,name_nonce)
         VALUES ($1,$2,$3,$4) RETURNING id",
    )
    .bind(tenant.as_uuid())
    .bind(owner.as_uuid())
    .bind(&sealed.ciphertext)
    .bind(sealed.nonce.to_vec())
    .fetch_one(scoped.tx().as_mut())
    .await
    .unwrap();
    let title = crypto::seal(&kek, tenant, owner, crypto::aad::SESSION_TITLE, b"t").unwrap();
    let session_id: Uuid = sqlx::query_scalar(
        "INSERT INTO chat_sessions (tenant_id,user_id,title_ct,title_nonce,folder_id)
         VALUES ($1,$2,$3,$4,$5) RETURNING id",
    )
    .bind(tenant.as_uuid())
    .bind(owner.as_uuid())
    .bind(&title.ciphertext)
    .bind(title.nonce.to_vec())
    .bind(folder_id)
    .fetch_one(scoped.tx().as_mut())
    .await
    .unwrap();
    scoped.commit().await.unwrap();

    let mut scoped = db.scope(&authed).await.unwrap();
    sqlx::query("DELETE FROM chat_folders WHERE id = $1")
        .bind(folder_id)
        .execute(scoped.tx().as_mut())
        .await
        .unwrap();
    let folder_of: Option<Uuid> =
        sqlx::query_scalar("SELECT folder_id FROM chat_sessions WHERE id = $1")
            .bind(session_id)
            .fetch_one(scoped.tx().as_mut())
            .await
            .unwrap();
    scoped.commit().await.unwrap();
    assert!(folder_of.is_none(), "session kept a dangling folder_id");
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + migrations"]
async fn retry_and_edit_create_siblings_and_delete_cascades_subtree() {
    let db = connect().await.expect("connect");
    let kek = root_kek().expect("root_kek");
    let tenant = TenantId::new(Uuid::new_v4());
    let user = UserId::new(Uuid::new_v4());
    let authed = AuthedUser::for_test(tenant, user);
    let session_id = make_session(&db, &kek, tenant, user)
        .await
        .expect("make_session");

    async fn add_msg(
        db: &Db,
        kek: &Arc<RootKek>,
        tenant: TenantId,
        user: UserId,
        session_id: Uuid,
        role: &str,
        parent: Option<Uuid>,
    ) -> Uuid {
        let authed = AuthedUser::for_test(tenant, user);
        let mut scoped = db.scope(&authed).await.unwrap();
        let sealed = crypto::seal(kek, tenant, user, crypto::aad::MESSAGE_CONTENT, b"x").unwrap();
        let id: Uuid = sqlx::query_scalar(
            "INSERT INTO chat_messages (session_id,tenant_id,user_id,role,parent_id,content_ct,content_nonce)
             VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id",
        )
        .bind(session_id).bind(tenant.as_uuid()).bind(user.as_uuid())
        .bind(role).bind(parent).bind(&sealed.ciphertext).bind(sealed.nonce.to_vec())
        .fetch_one(scoped.tx().as_mut()).await.unwrap();
        scoped.commit().await.unwrap();
        id
    }

    let u = add_msg(&db, &kek, tenant, user, session_id, "user", None).await;
    let _a = add_msg(&db, &kek, tenant, user, session_id, "assistant", Some(u)).await;
    let _a2 = add_msg(&db, &kek, tenant, user, session_id, "assistant", Some(u)).await;

    let mut scoped = db.scope(&authed).await.unwrap();
    let assistant_children: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM chat_messages WHERE parent_id = $1 AND role='assistant'",
    )
    .bind(u)
    .fetch_one(scoped.tx().as_mut())
    .await
    .unwrap();
    scoped.commit().await.unwrap();
    assert_eq!(
        assistant_children, 2,
        "retry did not create an assistant sibling"
    );

    let mut scoped = db.scope(&authed).await.unwrap();
    sqlx::query("DELETE FROM chat_messages WHERE id = $1 AND session_id = $2")
        .bind(u)
        .bind(session_id)
        .execute(scoped.tx().as_mut())
        .await
        .unwrap();
    let remaining: i64 =
        sqlx::query_scalar("SELECT count(*) FROM chat_messages WHERE session_id = $1")
            .bind(session_id)
            .fetch_one(scoped.tx().as_mut())
            .await
            .unwrap();
    scoped.commit().await.unwrap();
    assert_eq!(
        remaining, 0,
        "deleting the root user turn did not cascade the subtree"
    );
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + migrations"]
async fn integration_key_closes_own_session_but_not_another_users() {
    let db = connect().await.expect("connect");
    let kek = root_kek().expect("root_kek");
    let tenant = TenantId::new(Uuid::new_v4());
    let owner = UserId::new(Uuid::new_v4());
    let other = UserId::new(Uuid::new_v4());

    let session_id = make_session(&db, &kek, tenant, owner)
        .await
        .expect("make_session");

    let other_ctx = integration_ctx(tenant, other);
    let mut scoped = db.scope(&other_ctx).await.expect("scope other");
    let denied = sqlx::query("DELETE FROM chat_sessions WHERE id = $1")
        .bind(session_id)
        .execute(scoped.tx().as_mut())
        .await
        .expect("delete other");
    scoped.commit().await.expect("commit other");
    assert_eq!(
        denied.rows_affected(),
        0,
        "an integration key deleted another user's session"
    );

    let owner_ctx = integration_ctx(tenant, owner);
    let mut scoped = db.scope(&owner_ctx).await.expect("scope owner");
    let closed = sqlx::query("DELETE FROM chat_sessions WHERE id = $1")
        .bind(session_id)
        .execute(scoped.tx().as_mut())
        .await
        .expect("delete owner");
    scoped.commit().await.expect("commit owner");
    assert_eq!(
        closed.rows_affected(),
        1,
        "an integration key could not close its own session"
    );
}
