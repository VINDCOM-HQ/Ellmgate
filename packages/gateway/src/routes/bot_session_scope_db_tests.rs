use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, Query, State};
use secrecy::SecretString;
use uuid::Uuid;

use super::chat::persist::ensure_session_provisioned;
use super::sessions;
use crate::admin::AdminClient;
use crate::auth::AuthedUser;
use crate::auth_context::AuthContext;
use crate::crypto::{self, RootKek};
use crate::db::Db;
use crate::error::GatewayError;
use crate::ids::{TenantId, UserId};
use crate::test_support::fake_admin::FakeAdmin;

async fn db() -> Option<Db> {
    let url = std::env::var("GATEWAY_TEST_DATABASE_URL").ok()?;
    Db::connect(url.trim(), 4).await.ok()
}

fn kek() -> Arc<RootKek> {
    Arc::new(
        RootKek::from_secret(&SecretString::from("b".repeat(32)))
            .unwrap_or_else(|error| panic!("{error}")),
    )
}

fn bot(tenant: TenantId, user: UserId, host: Uuid) -> AuthedUser {
    let delegation = gateway_core::bot_delegation::Delegation::new(
        gateway_core::bot_delegation::DelegationGrant {
            bot_host_id: host,
            replica_id: Uuid::new_v4(),
            ..crate::test_support::delegation::grant(&[], &[])
        },
    );
    crate::test_support::delegation::delegated_user(
        tenant,
        user,
        Some(delegation.unwrap_or_else(|| panic!("delegation fixture"))),
    )
    .unwrap_or_else(|| panic!("delegated user fixture"))
}

struct World {
    db: Db,
    kek: Arc<RootKek>,
    owner: AuthedUser,
    host: Uuid,
    bot: AuthedUser,
    own_session: Uuid,
    user_session: Uuid,
    other_host_session: Uuid,
    user_message: Uuid,
}

async fn session(db: &Db, kek: &Arc<RootKek>, caller: &AuthedUser) -> Uuid {
    let id = Uuid::new_v4();
    ensure_session_provisioned(db, kek, caller, id)
        .await
        .unwrap_or_else(|error| panic!("{error:?}"));
    id
}

async fn message(db: &Db, kek: &Arc<RootKek>, owner: &AuthedUser, session: Uuid) -> Uuid {
    let body = crypto::seal(
        kek,
        owner.tenant(),
        owner.user(),
        crypto::aad::MESSAGE_CONTENT,
        b"hello",
    )
    .unwrap_or_else(|error| panic!("{error}"));
    let mut scoped = db
        .scope(owner)
        .await
        .unwrap_or_else(|error| panic!("{error:?}"));
    let id: Uuid = sqlx::query_scalar(
        "INSERT INTO chat_messages (session_id, tenant_id, user_id, role, content_ct, content_nonce)
         VALUES ($1, $2, $3, 'user', $4, $5) RETURNING id",
    )
    .bind(session)
    .bind(owner.tenant().as_uuid())
    .bind(owner.user().as_uuid())
    .bind(&body.ciphertext)
    .bind(body.nonce.to_vec())
    .fetch_one(scoped.tx().as_mut())
    .await
    .unwrap_or_else(|error| panic!("{error}"));
    scoped
        .commit()
        .await
        .unwrap_or_else(|error| panic!("{error:?}"));
    id
}

async fn world() -> Option<World> {
    let db = db().await?;
    let kek = kek();
    let tenant = TenantId::new(Uuid::new_v4());
    let user = UserId::new(Uuid::new_v4());
    let owner = AuthedUser::for_test(tenant, user);
    let host = Uuid::new_v4();
    let bot = bot(tenant, user, host);
    let other_bot = self::bot(tenant, user, Uuid::new_v4());
    let own_session = session(&db, &kek, &bot).await;
    let user_session = session(&db, &kek, &owner).await;
    let other_host_session = session(&db, &kek, &other_bot).await;
    let user_message = message(&db, &kek, &owner, user_session).await;
    Some(World {
        db,
        kek,
        owner,
        host,
        bot,
        own_session,
        user_session,
        other_host_session,
        user_message,
    })
}

fn not_found<T>(outcome: crate::error::Result<T>) -> bool {
    matches!(outcome, Err(GatewayError::NotFound))
}

fn fake_admin() -> Arc<dyn AdminClient> {
    Arc::new(FakeAdmin {
        user_status: Some(crate::admin::UserStatus {
            enabled: true,
            tenant_enabled: true,
            suspended: false,
        }),
        ..FakeAdmin::default()
    })
}

async fn origin(world: &World, session: Uuid) -> Option<Uuid> {
    let mut scoped = world
        .db
        .scope(&world.owner)
        .await
        .unwrap_or_else(|error| panic!("{error:?}"));
    sqlx::query_scalar("SELECT bot_host_id FROM chat_sessions WHERE id = $1")
        .bind(session)
        .fetch_one(scoped.tx().as_mut())
        .await
        .unwrap_or_else(|error| panic!("{error}"))
}

async fn listed(world: &World, caller: &AuthedUser) -> Vec<Uuid> {
    sessions::list(
        caller.clone(),
        State(world.db.clone()),
        State(world.kek.clone()),
        State(fake_admin()),
        Query(ellmgate_gateway_api::sessions::SessionListQuery::default()),
    )
    .await
    .unwrap_or_else(|error| panic!("{error:?}"))
    .0
    .data
    .iter()
    .map(|summary| summary.id)
    .collect()
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) and applied migrations"]
async fn sessions_record_their_bot_origin_and_the_owner_still_sees_them() {
    let Some(world) = world().await else {
        return;
    };
    assert_eq!(origin(&world, world.own_session).await, Some(world.host));
    assert_eq!(origin(&world, world.user_session).await, None);
    let ids = listed(&world, &world.owner).await;
    for session in [
        world.own_session,
        world.user_session,
        world.other_host_session,
    ] {
        assert!(ids.contains(&session));
    }
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) and applied migrations"]
async fn a_bot_lists_and_reads_only_its_own_hosts_sessions() {
    let Some(world) = world().await else {
        return;
    };
    assert_eq!(listed(&world, &world.bot).await, vec![world.own_session]);
    for foreign in [world.user_session, world.other_host_session] {
        let read = sessions::get(
            world.bot.clone(),
            State(world.db.clone()),
            State(world.kek.clone()),
            Path(foreign),
        )
        .await;
        assert!(not_found(read));
        let messages = sessions::list_messages(
            world.bot.clone(),
            State(world.db.clone()),
            State(world.kek.clone()),
            Path(foreign),
            Query(ellmgate_gateway_api::sessions::MessageListQuery::default()),
        )
        .await;
        assert!(not_found(messages));
    }
    let own = sessions::get(
        world.bot.clone(),
        State(world.db.clone()),
        State(world.kek.clone()),
        Path(world.own_session),
    )
    .await;
    assert!(own.is_ok());
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) and applied migrations"]
async fn a_bot_cannot_modify_a_session_it_did_not_start() {
    let Some(world) = world().await else {
        return;
    };
    for foreign in [world.user_session, world.other_host_session] {
        let renamed = sessions::update(
            world.bot.clone(),
            State(world.db.clone()),
            State(world.kek.clone()),
            State(fake_admin()),
            Path(foreign),
            Json(ellmgate_gateway_api::sessions::UpdateSessionRequest {
                title: Some("taken".to_string()),
                ..Default::default()
            }),
        )
        .await;
        assert!(not_found(renamed));
        let mut scoped = world
            .db
            .scope(&world.bot)
            .await
            .unwrap_or_else(|error| panic!("{error:?}"));
        let archived = sqlx::query("UPDATE chat_sessions SET archived_at = now() WHERE id = $1")
            .bind(foreign)
            .execute(scoped.tx().as_mut())
            .await
            .unwrap_or_else(|error| panic!("{error}"));
        assert_eq!(archived.rows_affected(), 0);
        scoped
            .commit()
            .await
            .unwrap_or_else(|error| panic!("{error:?}"));
        let deleted = sessions::delete_one(
            AuthContext::oidc(world.bot.clone()),
            State(world.db.clone()),
            State(fake_admin()),
            State(crate::audit_outbox::AuditOutboxHandle::default()),
            Path(foreign),
        )
        .await;
        assert!(not_found(deleted));
    }
    assert_eq!(origin(&world, world.user_session).await, None);
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) and applied migrations"]
async fn a_bot_turn_cannot_reuse_retry_or_write_into_another_session() {
    let Some(world) = world().await else {
        return;
    };
    for foreign in [world.user_session, world.other_host_session] {
        assert!(not_found(
            ensure_session_provisioned(&world.db, &world.kek, &world.bot, foreign).await
        ));
    }
    let mut scoped = world
        .db
        .scope(&world.bot)
        .await
        .unwrap_or_else(|error| panic!("{error:?}"));
    let visible: Option<(Uuid,)> = sqlx::query_as("SELECT id FROM chat_sessions WHERE id = $1")
        .bind(world.user_session)
        .fetch_optional(scoped.tx().as_mut())
        .await
        .unwrap_or_else(|error| panic!("{error}"));
    assert!(visible.is_none());
    let message: Option<(Uuid,)> = sqlx::query_as("SELECT id FROM chat_messages WHERE id = $1")
        .bind(world.user_message)
        .fetch_optional(scoped.tx().as_mut())
        .await
        .unwrap_or_else(|error| panic!("{error}"));
    assert!(message.is_none());
    let write = sqlx::query(
        "INSERT INTO chat_messages (session_id, tenant_id, user_id, role, content_ct, content_nonce)
         VALUES ($1, $2, $3, 'user', $4, $5)",
    )
    .bind(world.user_session)
    .bind(world.bot.tenant().as_uuid())
    .bind(world.bot.user().as_uuid())
    .bind(vec![0_u8; 1])
    .bind(vec![0_u8; 12])
    .execute(scoped.tx().as_mut())
    .await;
    assert!(write.is_err());
}

#[test]
fn retry_edit_and_attachment_reads_gate_on_the_bot_aware_scope() {
    let handlers = include_str!("chat/handlers.rs");
    for marker in [
        "pub(crate) async fn post_retry(",
        "pub(crate) async fn post_edit(",
    ] {
        let body = handlers
            .split(marker)
            .nth(1)
            .unwrap_or_else(|| panic!("{marker}"));
        let scope = body
            .find("db.scope(&authed)")
            .unwrap_or_else(|| panic!("{marker} scope"));
        let gate = body
            .find("SELECT id FROM chat_sessions WHERE id = $1")
            .unwrap_or_else(|| panic!("{marker} gate"));
        assert!(scope < gate, "{marker}");
    }
    let sessions = concat!(
        include_str!("sessions.rs"),
        include_str!("session_messages.rs")
    );
    for marker in [
        "pub async fn get_attachment(",
        "pub async fn list_messages(",
    ] {
        let body = sessions
            .split(marker)
            .nth(1)
            .and_then(|rest| rest.split("\npub async fn ").next())
            .unwrap_or_else(|| panic!("{marker}"));
        assert!(body.contains("db.scope(&authed)"), "{marker}");
        assert!(!body.contains("scope_raw("), "{marker}");
    }
}
