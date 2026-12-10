use std::sync::Arc;

use axum::extract::{Path, State};
use axum::http::StatusCode;
use gateway_core::session_export::SessionExportDeletion;
use secrecy::SecretString;
use uuid::Uuid;

use super::*;
use crate::admin::{LicenseState, LicenseStatus, LicenseTier, UserStatus};
use crate::crypto::{self, RootKek};
use crate::error_family::ErrorFamily;
use crate::ids::{TenantId, UserId};
use crate::test_support::fake_admin::FakeAdmin;

fn active() -> UserStatus {
    UserStatus {
        enabled: true,
        tenant_enabled: true,
        suspended: false,
    }
}

fn admin_with(deletion: Option<SessionExportDeletion>) -> Arc<FakeAdmin> {
    Arc::new(FakeAdmin {
        user_status: Some(active()),
        session_export_deletion: deletion,
        session_export_holds: deletion.map(|_| Vec::new()),
        ..FakeAdmin::default()
    })
}

fn admin_holding(held: Vec<Uuid>) -> Arc<FakeAdmin> {
    Arc::new(FakeAdmin {
        user_status: Some(active()),
        session_export_deletion: Some(SessionExportDeletion::Deleted),
        session_export_holds: Some(held),
        ..FakeAdmin::default()
    })
}

fn as_client(admin: &Arc<FakeAdmin>) -> Arc<dyn AdminClient> {
    admin.clone()
}

fn person() -> AuthedUser {
    AuthedUser::for_test(TenantId::new(Uuid::new_v4()), UserId::new(Uuid::new_v4()))
}

fn lazy_db() -> Db {
    Db::connect_lazy_for_tests("postgres://unused@127.0.0.1:1/unused_test")
        .unwrap_or_else(|error| panic!("{error:?}"))
}

fn expired_licence() -> LicenseStatus {
    LicenseStatus {
        enforced: true,
        status: LicenseState::Expired,
        licensed: false,
        tier: LicenseTier::Community,
        expires_at: None,
        entitlement_token: None,
        audit_trail: None,
    }
}

async fn delete_one_as(
    admin: Arc<dyn AdminClient>,
    db: &Db,
    caller: &AuthedUser,
    session_id: Uuid,
) -> Result<StatusCode> {
    delete_one(
        AuthContext::oidc(caller.clone()),
        State(db.clone()),
        State(admin),
        State(AuditOutboxHandle::default()),
        Path(session_id),
    )
    .await
}

async fn delete_all_as(
    admin: Arc<dyn AdminClient>,
    db: &Db,
    caller: &AuthedUser,
) -> Result<StatusCode> {
    delete_all(
        caller.clone(),
        State(db.clone()),
        State(admin),
        State(AuditOutboxHandle::default()),
    )
    .await
}

fn status_of(outcome: Result<StatusCode>) -> StatusCode {
    match outcome {
        Ok(status) => status,
        Err(error) => error.status(),
    }
}

#[tokio::test]
async fn an_inactive_person_cannot_delete_one_chat_or_every_chat() {
    let admin = Arc::new(FakeAdmin {
        user_status: Some(UserStatus {
            suspended: true,
            ..active()
        }),
        ..FakeAdmin::default()
    });
    let db = lazy_db();
    let caller = person();
    let one = delete_one_as(as_client(&admin), &db, &caller, Uuid::new_v4()).await;
    let all = delete_all_as(as_client(&admin), &db, &caller).await;
    for outcome in [one, all] {
        assert!(matches!(
            outcome,
            Err(GatewayError::Forbidden(ForbiddenReason::AccountSuspended))
        ));
    }
    assert!(admin.session_delete_audits().is_empty());
    assert!(admin.session_export_deletes().is_empty());
}

#[tokio::test]
async fn a_deployment_without_a_usable_licence_refuses_chat_deletes() {
    let admin = Arc::new(FakeAdmin {
        user_status: Some(active()),
        license: Some(expired_licence()),
        ..FakeAdmin::default()
    });
    let db = lazy_db();
    let caller = person();
    let one = delete_one_as(as_client(&admin), &db, &caller, Uuid::new_v4()).await;
    let all = delete_all_as(as_client(&admin), &db, &caller).await;
    for outcome in [one, all] {
        assert!(matches!(
            outcome,
            Err(GatewayError::Forbidden(ForbiddenReason::License))
        ));
    }
    assert!(admin.session_delete_audits().is_empty());
}

#[tokio::test]
async fn a_bot_cannot_delete_every_chat() {
    let bot = crate::test_support::delegation::delegated_user(
        TenantId::new(Uuid::new_v4()),
        UserId::new(Uuid::new_v4()),
        crate::test_support::delegation::delegation(&["recall"], &[]),
    )
    .unwrap_or_else(|| panic!("delegated user fixture"));
    let admin = admin_with(Some(SessionExportDeletion::Deleted));
    let outcome = delete_all_as(as_client(&admin), &lazy_db(), &bot).await;
    assert!(matches!(
        outcome,
        Err(GatewayError::Forbidden(ForbiddenReason::BotScope))
    ));
}

#[test]
fn a_held_shared_copy_answers_a_stable_conflict() {
    let error = GatewayError::Refused(SHARED_COPY_ON_LEGAL_HOLD);
    assert_eq!(error.status(), StatusCode::CONFLICT);
    assert_eq!(error.house_code(), "legal_hold");
    assert!(error.client_message().contains("Archive"));
    assert_eq!(error.retry_after_seconds(), None);
    let response = error.into_response_for(ErrorFamily::House);
    assert_eq!(response.status(), StatusCode::CONFLICT);
    assert_eq!(
        response
            .headers()
            .get("x-ellmgate-error-code")
            .map(|value| value.as_bytes()),
        Some(b"legal_hold".as_slice())
    );
}

#[test]
fn only_a_held_share_stops_the_delete() {
    assert_eq!(copies_removed(ShareRelease::NotShared).ok(), Some(0));
    assert_eq!(copies_removed(ShareRelease::Released).ok(), Some(1));
    assert!(matches!(
        copies_removed(ShareRelease::Held),
        Err(GatewayError::Refused(refusal)) if refusal.code() == "legal_hold"
    ));
}

#[test]
fn the_delete_audit_carries_counts_and_never_a_title() {
    let caller = person();
    let tally = DeleteTally {
        sessions_deleted: 3,
        shared_copies_removed: 1,
    };
    let event = delete_audit_event(&caller, SessionDeleteScope::All, tally);
    let json = serde_json::to_value(&event).unwrap_or_else(|error| panic!("{error}"));
    let mut keys: Vec<&str> = json
        .as_object()
        .map(|object| object.keys().map(String::as_str).collect())
        .unwrap_or_default();
    keys.sort_unstable();
    assert_eq!(
        keys,
        vec![
            "action",
            "requestId",
            "scope",
            "sessionsDeleted",
            "sharedCopiesRemoved",
            "userId"
        ]
    );
    assert_eq!(json["action"], "gateway.session.delete");
    assert_eq!(json["scope"], "all");
    assert_eq!(json["userId"], caller.user().as_uuid().to_string());
    assert_eq!(json["sessionsDeleted"], 3);
    assert_eq!(json["sharedCopiesRemoved"], 1);
    let one = delete_audit_event(&caller, SessionDeleteScope::One, tally);
    assert_eq!(
        serde_json::to_value(&one).unwrap_or_default()["scope"],
        "one"
    );
}

#[tokio::test]
async fn a_failed_audit_post_does_not_fail_the_delete() {
    let admin = Arc::new(FakeAdmin {
        session_delete_audit_refused: true,
        ..FakeAdmin::default()
    });
    let event = delete_audit_event(
        &person(),
        SessionDeleteScope::One,
        DeleteTally {
            sessions_deleted: 1,
            shared_copies_removed: 0,
        },
    );
    record_delete(admin.as_ref(), event).await;
    assert!(admin.session_delete_audits().is_empty());
}

async fn connect() -> Option<Db> {
    let url = std::env::var("GATEWAY_TEST_DATABASE_URL").ok()?;
    Db::connect(url.trim(), 4).await.ok()
}

fn kek() -> Arc<RootKek> {
    Arc::new(
        RootKek::from_secret(&SecretString::from("d".repeat(32)))
            .unwrap_or_else(|error| panic!("{error}")),
    )
}

async fn seed_chat(db: &Db, kek: &RootKek, owner: &AuthedUser) -> Uuid {
    let sealed = crypto::seal(
        kek,
        owner.tenant(),
        owner.user(),
        crypto::aad::SESSION_TITLE,
        b"Merger plan",
    )
    .unwrap_or_else(|error| panic!("{error}"));
    let mut scoped = db
        .scope(owner)
        .await
        .unwrap_or_else(|error| panic!("{error:?}"));
    let id: Uuid = sqlx::query_scalar(
        "INSERT INTO chat_sessions (tenant_id, user_id, title_ct, title_nonce)
         VALUES ($1, $2, $3, $4) RETURNING id",
    )
    .bind(owner.tenant().as_uuid())
    .bind(owner.user().as_uuid())
    .bind(&sealed.ciphertext)
    .bind(sealed.nonce.to_vec())
    .fetch_one(scoped.tx().as_mut())
    .await
    .unwrap_or_else(|error| panic!("{error}"));
    scoped
        .commit()
        .await
        .unwrap_or_else(|error| panic!("{error:?}"));
    id
}

async fn seed_share(db: &Db, owner: &AuthedUser, session_id: Uuid) -> Uuid {
    let export_id = Uuid::new_v4();
    let mut scoped = db
        .scope(owner)
        .await
        .unwrap_or_else(|error| panic!("{error:?}"));
    sqlx::query(
        "INSERT INTO chat_shares (session_id, tenant_id, owner_user_id, export_id, expires_at)
         VALUES ($1, $2, $3, $4, now() + interval '7 days')",
    )
    .bind(session_id)
    .bind(owner.tenant().as_uuid())
    .bind(owner.user().as_uuid())
    .bind(export_id)
    .execute(scoped.tx().as_mut())
    .await
    .unwrap_or_else(|error| panic!("{error}"));
    scoped
        .commit()
        .await
        .unwrap_or_else(|error| panic!("{error:?}"));
    export_id
}

async fn count(db: &Db, owner: &AuthedUser, sql: &str) -> i64 {
    let mut scoped = db
        .scope_raw(owner.tenant(), owner.user())
        .await
        .unwrap_or_else(|error| panic!("{error:?}"));
    let total: i64 = sqlx::query_scalar(sql)
        .bind(owner.user().as_uuid())
        .fetch_one(scoped.tx().as_mut())
        .await
        .unwrap_or_else(|error| panic!("{error}"));
    scoped
        .commit()
        .await
        .unwrap_or_else(|error| panic!("{error:?}"));
    total
}

async fn chats(db: &Db, owner: &AuthedUser) -> i64 {
    count(
        db,
        owner,
        "SELECT count(*) FROM chat_sessions WHERE user_id = $1",
    )
    .await
}

async fn shares(db: &Db, owner: &AuthedUser) -> i64 {
    count(
        db,
        owner,
        "SELECT count(*) FROM chat_shares WHERE owner_user_id = $1",
    )
    .await
}

struct World {
    db: Db,
    kek: Arc<RootKek>,
    owner: AuthedUser,
}

async fn world() -> Option<World> {
    Some(World {
        db: connect().await?,
        kek: kek(),
        owner: person(),
    })
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) and applied migrations"]
async fn an_unshared_chat_is_deleted_and_audited_without_a_console_export_call() {
    let Some(w) = world().await else { return };
    let chat = seed_chat(&w.db, &w.kek, &w.owner).await;
    let admin = admin_with(None);
    let outcome = delete_one_as(as_client(&admin), &w.db, &w.owner, chat).await;
    assert_eq!(status_of(outcome), StatusCode::NO_CONTENT);
    assert_eq!(chats(&w.db, &w.owner).await, 0);
    assert!(admin.session_export_deletes().is_empty());
    let audits = admin.session_delete_audits();
    assert_eq!(audits.len(), 1);
    assert_eq!(audits[0].user_id, w.owner.user());
    assert_eq!(audits[0].scope, SessionDeleteScope::One);
    assert_eq!(audits[0].sessions_deleted, 1);
    assert_eq!(audits[0].shared_copies_removed, 0);
    let json = serde_json::to_string(&audits[0]).unwrap_or_default();
    assert!(!json.contains("Merger plan"));
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) and applied migrations"]
async fn a_shared_chat_releases_its_export_before_the_chat_is_deleted() {
    let Some(w) = world().await else { return };
    for deletion in [
        SessionExportDeletion::Deleted,
        SessionExportDeletion::NotFound,
    ] {
        let chat = seed_chat(&w.db, &w.kek, &w.owner).await;
        let export = seed_share(&w.db, &w.owner, chat).await;
        let admin = admin_with(Some(deletion));
        let outcome = delete_one_as(as_client(&admin), &w.db, &w.owner, chat).await;
        assert_eq!(status_of(outcome), StatusCode::NO_CONTENT);
        assert_eq!(admin.session_export_deletes(), vec![export]);
        assert_eq!(chats(&w.db, &w.owner).await, 0);
        assert_eq!(shares(&w.db, &w.owner).await, 0);
        let audits = admin.session_delete_audits();
        assert_eq!(audits.len(), 1);
        assert_eq!(audits[0].sessions_deleted, 1);
        assert_eq!(audits[0].shared_copies_removed, 1);
    }
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) and applied migrations"]
async fn a_chat_whose_shared_copy_is_on_legal_hold_is_kept_with_its_share() {
    let Some(w) = world().await else { return };
    let chat = seed_chat(&w.db, &w.kek, &w.owner).await;
    let export = seed_share(&w.db, &w.owner, chat).await;
    let admin = admin_with(Some(SessionExportDeletion::LegalHold));
    let outcome = delete_one_as(as_client(&admin), &w.db, &w.owner, chat).await;
    assert!(matches!(
        &outcome,
        Err(GatewayError::Refused(refusal)) if refusal.code() == "legal_hold"
    ));
    assert_eq!(status_of(outcome), StatusCode::CONFLICT);
    assert_eq!(admin.session_export_deletes(), vec![export]);
    assert_eq!(chats(&w.db, &w.owner).await, 1);
    assert_eq!(shares(&w.db, &w.owner).await, 1);
    assert!(admin.session_delete_audits().is_empty());
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) and applied migrations"]
async fn an_unreachable_console_refuses_the_delete_and_keeps_the_chat() {
    let Some(w) = world().await else { return };
    let chat = seed_chat(&w.db, &w.kek, &w.owner).await;
    seed_share(&w.db, &w.owner, chat).await;
    let admin = admin_with(None);
    let outcome = delete_one_as(as_client(&admin), &w.db, &w.owner, chat).await;
    assert!(matches!(
        outcome,
        Err(GatewayError::AdminConsoleUnavailable)
    ));
    assert_eq!(chats(&w.db, &w.owner).await, 1);
    assert_eq!(shares(&w.db, &w.owner).await, 1);
    assert!(admin.session_delete_audits().is_empty());
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) and applied migrations"]
async fn another_persons_chat_is_not_found_and_its_share_is_untouched() {
    let Some(w) = world().await else { return };
    let chat = seed_chat(&w.db, &w.kek, &w.owner).await;
    seed_share(&w.db, &w.owner, chat).await;
    let colleague = AuthedUser::for_test(w.owner.tenant(), UserId::new(Uuid::new_v4()));
    let admin = admin_with(Some(SessionExportDeletion::Deleted));
    let outcome = delete_one_as(as_client(&admin), &w.db, &colleague, chat).await;
    assert!(matches!(outcome, Err(GatewayError::NotFound)));
    assert!(admin.session_export_deletes().is_empty());
    assert_eq!(chats(&w.db, &w.owner).await, 1);
    assert_eq!(shares(&w.db, &w.owner).await, 1);
}

async fn seed_shared_chats(w: &World, count: usize) -> Vec<Uuid> {
    let mut exports = Vec::with_capacity(count);
    for _ in 0..count {
        let chat = seed_chat(&w.db, &w.kek, &w.owner).await;
        exports.push(seed_share(&w.db, &w.owner, chat).await);
    }
    exports
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) and applied migrations"]
async fn delete_all_with_no_held_share_releases_every_share_then_deletes_and_audits_once() {
    let Some(w) = world().await else { return };
    let exports = seed_shared_chats(&w, 3).await;
    seed_chat(&w.db, &w.kek, &w.owner).await;
    let admin = admin_holding(Vec::new());
    let outcome = delete_all_as(as_client(&admin), &w.db, &w.owner).await;
    assert_eq!(status_of(outcome), StatusCode::NO_CONTENT);
    assert_eq!(admin.session_export_reads(), exports);
    assert_eq!(admin.session_export_deletes(), exports);
    assert_eq!(chats(&w.db, &w.owner).await, 0);
    assert_eq!(shares(&w.db, &w.owner).await, 0);
    let audits = admin.session_delete_audits();
    assert_eq!(audits.len(), 1);
    assert_eq!(audits[0].scope, SessionDeleteScope::All);
    assert_eq!(audits[0].sessions_deleted, 4);
    assert_eq!(audits[0].shared_copies_removed, 3);
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) and applied migrations"]
async fn delete_all_with_one_held_share_among_several_releases_nothing_and_deletes_nothing() {
    let Some(w) = world().await else { return };
    let exports = seed_shared_chats(&w, 3).await;
    seed_chat(&w.db, &w.kek, &w.owner).await;
    let admin = admin_holding(vec![exports[1]]);
    let outcome = delete_all_as(as_client(&admin), &w.db, &w.owner).await;
    assert!(matches!(
        &outcome,
        Err(GatewayError::Refused(refusal)) if refusal.code() == "legal_hold"
    ));
    assert_eq!(status_of(outcome), StatusCode::CONFLICT);
    assert!(admin.session_export_deletes().is_empty());
    assert_eq!(admin.session_export_reads(), exports[..2].to_vec());
    assert_eq!(chats(&w.db, &w.owner).await, 4);
    assert_eq!(shares(&w.db, &w.owner).await, 3);
    assert!(admin.session_delete_audits().is_empty());
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) and applied migrations"]
async fn delete_all_with_a_held_last_share_keeps_every_earlier_share() {
    let Some(w) = world().await else { return };
    let exports = seed_shared_chats(&w, 2).await;
    let admin = admin_holding(vec![exports[1]]);
    let outcome = delete_all_as(as_client(&admin), &w.db, &w.owner).await;
    assert_eq!(status_of(outcome), StatusCode::CONFLICT);
    assert!(admin.session_export_deletes().is_empty());
    assert_eq!(chats(&w.db, &w.owner).await, 2);
    assert_eq!(shares(&w.db, &w.owner).await, 2);
    assert!(admin.session_delete_audits().is_empty());
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) and applied migrations"]
async fn delete_all_with_an_unreachable_console_deletes_nothing() {
    let Some(w) = world().await else { return };
    seed_shared_chats(&w, 2).await;
    seed_chat(&w.db, &w.kek, &w.owner).await;
    let admin = admin_with(None);
    let outcome = delete_all_as(as_client(&admin), &w.db, &w.owner).await;
    assert_eq!(status_of(outcome), StatusCode::SERVICE_UNAVAILABLE);
    assert!(admin.session_export_deletes().is_empty());
    assert_eq!(chats(&w.db, &w.owner).await, 3);
    assert_eq!(shares(&w.db, &w.owner).await, 2);
    assert!(admin.session_delete_audits().is_empty());
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) and applied migrations"]
async fn delete_all_with_no_chats_succeeds_without_an_audit() {
    let Some(w) = world().await else { return };
    let admin = admin_with(None);
    let outcome = delete_all_as(as_client(&admin), &w.db, &w.owner).await;
    assert_eq!(status_of(outcome), StatusCode::NO_CONTENT);
    assert!(admin.session_delete_audits().is_empty());
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) and applied migrations"]
async fn a_bot_cannot_delete_a_chat_its_owner_shared() {
    let Some(w) = world().await else { return };
    let bot = crate::test_support::delegation::delegated_user(
        w.owner.tenant(),
        w.owner.user(),
        crate::test_support::delegation::delegation(&["recall"], &[]),
    )
    .unwrap_or_else(|| panic!("delegated user fixture"));
    let chat = Uuid::new_v4();
    crate::routes::chat::persist::ensure_session_provisioned(&w.db, &w.kek, &bot, chat)
        .await
        .unwrap_or_else(|error| panic!("{error:?}"));
    seed_share(&w.db, &w.owner, chat).await;
    let admin = admin_with(Some(SessionExportDeletion::Deleted));
    let refused = delete_one_as(as_client(&admin), &w.db, &bot, chat).await;
    assert!(matches!(
        refused,
        Err(GatewayError::Forbidden(ForbiddenReason::BotScope))
    ));
    assert!(admin.session_export_deletes().is_empty());
    assert_eq!(chats(&w.db, &w.owner).await, 1);
    assert_eq!(shares(&w.db, &w.owner).await, 1);
    let unshared = Uuid::new_v4();
    crate::routes::chat::persist::ensure_session_provisioned(&w.db, &w.kek, &bot, unshared)
        .await
        .unwrap_or_else(|error| panic!("{error:?}"));
    let deleted = delete_one_as(as_client(&admin), &w.db, &bot, unshared).await;
    assert_eq!(status_of(deleted), StatusCode::NO_CONTENT);
    assert_eq!(chats(&w.db, &w.owner).await, 1);
}

struct DurableWorld {
    world: World,
    outbox: Arc<crate::audit_outbox::AuditOutbox>,
}

async fn durable_world() -> Option<DurableWorld> {
    let db = connect().await?;
    let kek = kek();
    let tenant = crate::test_support::deployment::bound_deployment_tenant(&db, kek.clone())
        .await
        .unwrap_or_else(|error| panic!("{error:?}"));
    let outbox = Arc::new(crate::audit_outbox::AuditOutbox::new(
        db.clone(),
        kek.clone(),
        tenant,
    ));
    Some(DurableWorld {
        world: World {
            db,
            kek,
            owner: AuthedUser::for_test(tenant, UserId::new(Uuid::new_v4())),
        },
        outbox,
    })
}

async fn staged_for(
    outbox: &crate::audit_outbox::AuditOutbox,
    user: UserId,
) -> Vec<serde_json::Value> {
    outbox
        .pending_for_tests()
        .await
        .unwrap_or_else(|error| panic!("{error:?}"))
        .into_iter()
        .filter(|pending| pending.record.user() == user)
        .map(|pending| {
            assert_eq!(
                pending.record.kind(),
                crate::audit_outbox::AuditKind::SessionDelete
            );
            serde_json::from_slice(pending.record.body()).unwrap_or_else(|error| panic!("{error}"))
        })
        .collect()
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) and applied migrations"]
async fn a_deleted_chat_writes_its_audit_in_the_delete_transaction() {
    let Some(d) = durable_world().await else {
        return;
    };
    let w = &d.world;
    let chat = seed_chat(&w.db, &w.kek, &w.owner).await;
    let admin = admin_with(None);
    let outcome = delete_one(
        AuthContext::oidc(w.owner.clone()),
        State(w.db.clone()),
        State(as_client(&admin)),
        State(AuditOutboxHandle::new(d.outbox.clone())),
        Path(chat),
    )
    .await;
    assert_eq!(status_of(outcome), StatusCode::NO_CONTENT);
    assert_eq!(chats(&w.db, &w.owner).await, 0);
    assert!(admin.session_delete_audits().is_empty());
    let staged = staged_for(&d.outbox, w.owner.user()).await;
    assert_eq!(staged.len(), 1);
    assert_eq!(staged[0]["action"], "gateway.session.delete");
    assert_eq!(staged[0]["scope"], "one");
    assert_eq!(staged[0]["sessionsDeleted"], 1);
    assert_eq!(staged[0]["userId"], w.owner.user().as_uuid().to_string());
    assert!(staged[0].get("title").is_none());
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) and applied migrations"]
async fn deleting_every_chat_stages_one_audit_with_the_totals() {
    let Some(d) = durable_world().await else {
        return;
    };
    let w = &d.world;
    seed_chat(&w.db, &w.kek, &w.owner).await;
    seed_chat(&w.db, &w.kek, &w.owner).await;
    let admin = admin_holding(Vec::new());
    let outcome = delete_all(
        w.owner.clone(),
        State(w.db.clone()),
        State(as_client(&admin)),
        State(AuditOutboxHandle::new(d.outbox.clone())),
    )
    .await;
    assert_eq!(status_of(outcome), StatusCode::NO_CONTENT);
    assert!(admin.session_delete_audits().is_empty());
    let staged = staged_for(&d.outbox, w.owner.user()).await;
    assert_eq!(staged.len(), 1);
    assert_eq!(staged[0]["scope"], "all");
    assert_eq!(staged[0]["sessionsDeleted"], 2);
    assert_eq!(staged[0]["sharedCopiesRemoved"], 0);
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) and applied migrations"]
async fn a_delete_that_finds_nothing_stages_no_audit() {
    let Some(d) = durable_world().await else {
        return;
    };
    let w = &d.world;
    let admin = admin_with(None);
    let outcome = delete_one(
        AuthContext::oidc(w.owner.clone()),
        State(w.db.clone()),
        State(as_client(&admin)),
        State(AuditOutboxHandle::new(d.outbox.clone())),
        Path(Uuid::new_v4()),
    )
    .await;
    assert_eq!(status_of(outcome), StatusCode::NOT_FOUND);
    assert!(staged_for(&d.outbox, w.owner.user()).await.is_empty());
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) and applied migrations"]
async fn a_delete_whose_audit_cannot_be_written_is_rolled_back() {
    let Some(d) = durable_world().await else {
        return;
    };
    let w = &d.world;
    let foreign = person();
    let chat = seed_chat(&w.db, &w.kek, &foreign).await;
    let admin = admin_with(None);
    let outcome = delete_one(
        AuthContext::oidc(foreign.clone()),
        State(w.db.clone()),
        State(as_client(&admin)),
        State(AuditOutboxHandle::new(d.outbox.clone())),
        Path(chat),
    )
    .await;
    assert!(outcome.is_err());
    assert_eq!(chats(&w.db, &foreign).await, 1);
    assert!(staged_for(&d.outbox, foreign.user()).await.is_empty());
}

fn count_of(record: &serde_json::Value, field: &str) -> u64 {
    record[field].as_u64().unwrap_or(u64::MAX)
}

fn releases(staged: &[serde_json::Value]) -> usize {
    staged
        .iter()
        .filter(|record| {
            count_of(record, "sessionsDeleted") == 0 && count_of(record, "sharedCopiesRemoved") == 1
        })
        .count()
}

fn deletes(staged: &[serde_json::Value]) -> Vec<&serde_json::Value> {
    staged
        .iter()
        .filter(|record| count_of(record, "sessionsDeleted") > 0)
        .collect()
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) and applied migrations"]
async fn a_released_shared_copy_is_audited_in_its_own_transaction() {
    let Some(d) = durable_world().await else {
        return;
    };
    let w = &d.world;
    let chat = seed_chat(&w.db, &w.kek, &w.owner).await;
    let export = seed_share(&w.db, &w.owner, chat).await;
    let admin = admin_with(Some(SessionExportDeletion::Deleted));
    let outcome = delete_one(
        AuthContext::oidc(w.owner.clone()),
        State(w.db.clone()),
        State(as_client(&admin)),
        State(AuditOutboxHandle::new(d.outbox.clone())),
        Path(chat),
    )
    .await;
    assert_eq!(status_of(outcome), StatusCode::NO_CONTENT);
    assert_eq!(admin.session_export_deletes(), vec![export]);
    let staged = staged_for(&d.outbox, w.owner.user()).await;
    assert_eq!(staged.len(), 2);
    assert_eq!(releases(&staged), 1);
    let deleted = deletes(&staged);
    assert_eq!(deleted.len(), 1);
    assert_eq!(deleted[0]["scope"], "one");
    assert_eq!(deleted[0]["sessionsDeleted"], 1);
    assert_eq!(deleted[0]["sharedCopiesRemoved"], 0);
    assert!(staged.iter().all(|record| record["scope"] == "one"));
    assert!(
        staged
            .iter()
            .all(|record| record.get("exportId").is_none() && record.get("title").is_none())
    );
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) and applied migrations"]
async fn deleting_every_chat_audits_each_released_copy_and_the_delete_once() {
    let Some(d) = durable_world().await else {
        return;
    };
    let w = &d.world;
    for _ in 0..2 {
        let chat = seed_chat(&w.db, &w.kek, &w.owner).await;
        seed_share(&w.db, &w.owner, chat).await;
    }
    seed_chat(&w.db, &w.kek, &w.owner).await;
    let admin = admin_holding(Vec::new());
    let outcome = delete_all(
        w.owner.clone(),
        State(w.db.clone()),
        State(as_client(&admin)),
        State(AuditOutboxHandle::new(d.outbox.clone())),
    )
    .await;
    assert_eq!(status_of(outcome), StatusCode::NO_CONTENT);
    let staged = staged_for(&d.outbox, w.owner.user()).await;
    assert_eq!(staged.len(), 3);
    assert_eq!(releases(&staged), 2);
    let deleted = deletes(&staged);
    assert_eq!(deleted.len(), 1);
    assert_eq!(deleted[0]["sessionsDeleted"], 3);
    assert_eq!(deleted[0]["sharedCopiesRemoved"], 0);
    assert!(staged.iter().all(|record| record["scope"] == "all"));
}

struct HoldAppearsOnDelete {
    inner: Arc<dyn AdminClient>,
    held: Uuid,
}

#[async_trait::async_trait]
impl ShareConsole for HoldAppearsOnDelete {
    async fn register(
        &self,
        request: &gateway_core::session_export::SessionExportRegisterRequest,
    ) -> Result<gateway_core::session_export::SessionExportRegistration> {
        ShareConsole::register(&self.inner, request).await
    }

    async fn authorize(
        &self,
        export_id: Uuid,
        viewer: &gateway_core::session_export::SessionExportPrincipal,
    ) -> Result<Option<gateway_core::session_export::SessionExportAuthorization>> {
        ShareConsole::authorize(&self.inner, export_id, viewer).await
    }

    async fn delete(
        &self,
        export_id: Uuid,
        actor: &gateway_core::session_export::SessionExportPrincipal,
    ) -> Result<SessionExportDeletion> {
        if export_id == self.held {
            return Ok(SessionExportDeletion::LegalHold);
        }
        ShareConsole::delete(&self.inner, export_id, actor).await
    }

    async fn access(
        &self,
        export_id: Uuid,
        owner: &gateway_core::session_export::SessionExportPrincipal,
    ) -> Result<Option<gateway_core::session_export::SessionExportAudienceView>> {
        ShareConsole::access(&self.inner, export_id, owner).await
    }

    async fn update_access(
        &self,
        export_id: Uuid,
        owner: &gateway_core::session_export::SessionExportPrincipal,
        audience: &gateway_core::session_export::ShareGrants,
    ) -> Result<gateway_core::session_export::SessionExportAudienceChange> {
        ShareConsole::update_access(&self.inner, export_id, owner, audience).await
    }
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) and applied migrations"]
async fn a_hold_placed_after_the_check_leaves_every_earlier_release_audited() {
    let Some(d) = durable_world().await else {
        return;
    };
    let w = &d.world;
    let exports = seed_shared_chats(w, 3).await;
    let admin = admin_holding(Vec::new());
    let console = HoldAppearsOnDelete {
        inner: as_client(&admin),
        held: exports[2],
    };
    let outbox = AuditOutboxHandle::new(d.outbox.clone());
    let outcome = delete_all_sessions_for(&w.db, &console, &w.owner, &outbox).await;
    assert!(matches!(
        &outcome,
        Err(GatewayError::Refused(refusal)) if refusal.code() == "legal_hold"
    ));
    assert_eq!(admin.session_export_deletes(), exports[..2].to_vec());
    assert_eq!(chats(&w.db, &w.owner).await, 3);
    assert_eq!(shares(&w.db, &w.owner).await, 1);
    let staged = staged_for(&d.outbox, w.owner.user()).await;
    assert_eq!(staged.len(), 2);
    assert_eq!(releases(&staged), 2);
    assert!(deletes(&staged).is_empty());
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) and applied migrations"]
async fn a_release_whose_audit_cannot_be_written_keeps_the_share_row_and_the_chat() {
    let Some(d) = durable_world().await else {
        return;
    };
    let w = &d.world;
    let foreign = person();
    let chat = seed_chat(&w.db, &w.kek, &foreign).await;
    let export = seed_share(&w.db, &foreign, chat).await;
    let admin = admin_with(Some(SessionExportDeletion::Deleted));
    let outcome = delete_one(
        AuthContext::oidc(foreign.clone()),
        State(w.db.clone()),
        State(as_client(&admin)),
        State(AuditOutboxHandle::new(d.outbox.clone())),
        Path(chat),
    )
    .await;
    assert!(outcome.is_err());
    assert_eq!(admin.session_export_deletes(), vec![export]);
    assert_eq!(chats(&w.db, &foreign).await, 1);
    assert_eq!(shares(&w.db, &foreign).await, 1);
    assert!(staged_for(&d.outbox, foreign.user()).await.is_empty());
}
