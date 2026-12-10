use axum::http::StatusCode;
use ellmgate_gateway_api::sessions::{PolicyHold, PolicyHoldReason};
use redis::aio::ConnectionManager;

use super::*;
use crate::admin::UserStatus;
use crate::auth::AuthedUser;
use crate::policy_hold::tests::{connect, person, seed_chat, stored_hold};
use crate::test_support::fake_admin::FakeAdmin;

async fn redis_conn() -> Option<ConnectionManager> {
    let url = std::env::var("GATEWAY_TEST_REDIS_URL").ok()?;
    let client = redis::Client::open(url).ok()?;
    tokio::time::timeout(
        std::time::Duration::from_secs(5),
        ConnectionManager::new(client),
    )
    .await
    .ok()?
    .ok()
}

fn admin(suspended: bool) -> Arc<FakeAdmin> {
    Arc::new(FakeAdmin {
        user_status: Some(UserStatus {
            enabled: true,
            tenant_enabled: true,
            suspended,
        }),
        ..FakeAdmin::default()
    })
}

fn lazy_db() -> Db {
    Db::connect_lazy_for_tests("postgres://unused@127.0.0.1:1/unused_test")
        .unwrap_or_else(|error| panic!("{error:?}"))
}

async fn acknowledge_as(
    admin: &Arc<FakeAdmin>,
    db: &Db,
    redis: &ConnectionManager,
    caller: &AuthedUser,
    session_id: Uuid,
) -> Result<Response> {
    let client: Arc<dyn AdminClient> = admin.clone();
    acknowledge_session(
        db,
        &client,
        redis,
        &AuthContext::oidc(caller.clone()),
        session_id,
    )
    .await
}

#[tokio::test]
async fn a_suspended_person_cannot_acknowledge_a_hold() {
    let Some(redis) = redis_conn().await else {
        eprintln!("skipping: no Redis (set GATEWAY_TEST_REDIS_URL)");
        return;
    };
    let refused = acknowledge_as(&admin(true), &lazy_db(), &redis, &person(), Uuid::new_v4())
        .await
        .err()
        .map(|error| error.status());
    assert_eq!(refused, Some(StatusCode::FORBIDDEN));
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser), applied migrations and GATEWAY_TEST_REDIS_URL"]
async fn acknowledging_clears_the_hold_resets_the_count_and_is_audited_without_the_tool() {
    let (Some(db), Some(redis)) = (connect().await, redis_conn().await) else {
        return;
    };
    let owner = person();
    let chat = seed_chat(&db, &owner).await;
    let held = PolicyHold::new(
        String::from("network_outbound"),
        chrono::SubsecRound::trunc_subsecs(chrono::Utc::now(), 3),
        PolicyHoldReason::SessionLimit,
    );
    assert!(
        crate::policy_hold::record(&db, &owner, chat, &held)
            .await
            .unwrap_or(false)
    );
    assert_eq!(
        crate::policy_block::count_session_blocks(&redis, owner.tenant(), chat, 5).await,
        Some(5)
    );
    let fake = admin(false);
    let answered = acknowledge_as(&fake, &db, &redis, &owner, chat)
        .await
        .unwrap_or_else(|error| panic!("{error:?}"));
    assert_eq!(answered.status(), StatusCode::NO_CONTENT);
    assert_eq!(
        answered
            .headers()
            .get(header::CACHE_CONTROL)
            .and_then(|value| value.to_str().ok()),
        Some("no-store")
    );
    assert_eq!(stored_hold(&db, &owner, chat).await, None);
    assert_eq!(
        crate::policy_block::count_session_blocks(&redis, owner.tenant(), chat, 1).await,
        Some(1)
    );
    let audits = fake.tool_approval_audits();
    assert_eq!(audits.len(), 1);
    assert_eq!(
        audits[0].action,
        "gateway.tool_approval.policy_hold_acknowledged"
    );
    assert_eq!(audits[0].session_id, Some(chat));
    assert_eq!(audits[0].refusal_class.as_deref(), Some("network_outbound"));
    assert_eq!(audits[0].tool_name, None);
    assert_eq!(audits[0].server_name, None);

    let repeat = acknowledge_as(&fake, &db, &redis, &owner, chat)
        .await
        .unwrap_or_else(|error| panic!("{error:?}"));
    assert_eq!(repeat.status(), StatusCode::NO_CONTENT);
    assert_eq!(fake.tool_approval_audits().len(), 1);
    crate::policy_block::reset_session_blocks(&redis, owner.tenant(), chat).await;
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser), applied migrations and GATEWAY_TEST_REDIS_URL"]
async fn another_person_cannot_acknowledge_someone_elses_hold() {
    let (Some(db), Some(redis)) = (connect().await, redis_conn().await) else {
        return;
    };
    let owner = person();
    let chat = seed_chat(&db, &owner).await;
    let held = PolicyHold::new(
        String::from("tool"),
        chrono::SubsecRound::trunc_subsecs(chrono::Utc::now(), 3),
        PolicyHoldReason::SessionLimit,
    );
    assert!(
        crate::policy_hold::record(&db, &owner, chat, &held)
            .await
            .unwrap_or(false)
    );
    let colleague = AuthedUser::for_test(owner.tenant(), crate::ids::UserId::new(Uuid::new_v4()));
    let fake = admin(false);
    let refused = acknowledge_as(&fake, &db, &redis, &colleague, chat)
        .await
        .err()
        .map(|error| error.status());
    assert_eq!(refused, Some(StatusCode::NOT_FOUND));
    assert_eq!(stored_hold(&db, &owner, chat).await, Some(held));
    assert!(fake.tool_approval_audits().is_empty());
}

fn hold(reason: PolicyHoldReason) -> PolicyHold {
    PolicyHold::new(String::from("tool"), chrono::Utc::now(), reason)
}

#[test]
fn only_clearing_a_session_limit_hold_resets_the_session_block_count() {
    assert!(clears_session_limit(Some(&hold(
        PolicyHoldReason::SessionLimit
    ))));
    assert!(!clears_session_limit(Some(&hold(
        PolicyHoldReason::PolicyBlocked
    ))));
    assert!(!clears_session_limit(Some(&hold(
        PolicyHoldReason::PolicyBlockLimit
    ))));
    assert!(!clears_session_limit(None));
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser), applied migrations and GATEWAY_TEST_REDIS_URL"]
async fn acknowledging_a_session_without_a_session_limit_hold_keeps_the_block_count() {
    let (Some(db), Some(redis)) = (connect().await, redis_conn().await) else {
        return;
    };
    let owner = person();
    let chat = seed_chat(&db, &owner).await;
    assert_eq!(
        crate::policy_block::count_session_blocks(&redis, owner.tenant(), chat, 4).await,
        Some(4)
    );
    let fake = admin(false);
    let answered = acknowledge_as(&fake, &db, &redis, &owner, chat)
        .await
        .unwrap_or_else(|error| panic!("{error:?}"));
    assert_eq!(answered.status(), StatusCode::NO_CONTENT);
    assert_eq!(
        crate::policy_block::count_session_blocks(&redis, owner.tenant(), chat, 1).await,
        Some(5)
    );
    assert!(fake.tool_approval_audits().is_empty());
    crate::policy_block::reset_session_blocks(&redis, owner.tenant(), chat).await;
}
