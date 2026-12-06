use std::time::Duration;

use ellmgate_gateway_api::approvals::ToolApprovalDecisionKind;
use uuid::Uuid;

use super::store::ApprovalStore;
use super::store::memory::MemoryApprovalStore;
use super::{
    ALLOW_ALWAYS_NOT_PERMITTED, APPROVAL_NOT_PENDING, APPROVAL_REQUIRED, ApprovalRequired,
    DecisionCaller, PendingApproval, decide, requires_approval, timeout_from,
};
use crate::error::GatewayError;
use crate::ids::{TenantId, UserId};

fn caller(tenant: Uuid, user: Uuid, session: Uuid) -> DecisionCaller {
    DecisionCaller {
        tenant: TenantId::new(tenant),
        user: UserId::new(user),
        session_id: session,
    }
}

async fn opened(
    store: &MemoryApprovalStore,
    owner: DecisionCaller,
    session_approval: bool,
) -> Uuid {
    let id = Uuid::new_v4();
    let pending = PendingApproval {
        tenant_id: owner.tenant.as_uuid(),
        user_id: owner.user.as_uuid(),
        session_id: owner.session_id,
        session_approval,
    };
    assert!(store.open(id, &pending, Duration::from_secs(60)).await);
    id
}

fn refusal_code(result: Result<(), GatewayError>) -> Option<&'static str> {
    match result {
        Err(GatewayError::Refused(refusal)) => Some(refusal.code()),
        _ => None,
    }
}

#[tokio::test]
async fn the_owner_of_a_pending_approval_records_one_decision() {
    let store = MemoryApprovalStore::default();
    let owner = caller(Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
    let id = opened(&store, owner, true).await;
    assert!(
        decide(&store, owner, id, ToolApprovalDecisionKind::AllowAlways)
            .await
            .is_ok()
    );
    assert_eq!(
        store.decision(id).await,
        Some(ToolApprovalDecisionKind::AllowAlways)
    );
    assert_eq!(
        refusal_code(decide(&store, owner, id, ToolApprovalDecisionKind::Deny).await),
        Some(APPROVAL_NOT_PENDING.code()),
        "a second answer is refused and the first stands"
    );
    assert_eq!(
        store.decision(id).await,
        Some(ToolApprovalDecisionKind::AllowAlways)
    );
}

#[tokio::test]
async fn another_user_cannot_answer_someone_elses_approval_and_learns_nothing() {
    let store = MemoryApprovalStore::default();
    let tenant = Uuid::new_v4();
    let session = Uuid::new_v4();
    let owner = caller(tenant, Uuid::new_v4(), session);
    let id = opened(&store, owner, true).await;
    let intruder = caller(tenant, Uuid::new_v4(), session);
    let unknown = refusal_code(
        decide(
            &store,
            intruder,
            Uuid::new_v4(),
            ToolApprovalDecisionKind::AllowOnce,
        )
        .await,
    );
    let foreign =
        refusal_code(decide(&store, intruder, id, ToolApprovalDecisionKind::AllowOnce).await);
    assert_eq!(foreign, Some(APPROVAL_NOT_PENDING.code()));
    assert_eq!(
        foreign, unknown,
        "a foreign approval answers like an unknown one"
    );
    assert_eq!(store.decision(id).await, None);
}

#[tokio::test]
async fn the_owner_answering_through_another_session_or_tenant_is_refused() {
    let store = MemoryApprovalStore::default();
    let owner = caller(Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
    let id = opened(&store, owner, false).await;
    for wrong in [
        caller(owner.tenant.as_uuid(), owner.user.as_uuid(), Uuid::new_v4()),
        caller(Uuid::new_v4(), owner.user.as_uuid(), owner.session_id),
    ] {
        assert_eq!(
            refusal_code(decide(&store, wrong, id, ToolApprovalDecisionKind::AllowOnce).await),
            Some(APPROVAL_NOT_PENDING.code())
        );
    }
    assert_eq!(store.decision(id).await, None);
}

#[tokio::test]
async fn allow_always_is_refused_when_the_rule_asks_every_time() {
    let store = MemoryApprovalStore::default();
    let owner = caller(Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
    let id = opened(&store, owner, false).await;
    assert_eq!(
        refusal_code(decide(&store, owner, id, ToolApprovalDecisionKind::AllowAlways).await),
        Some(ALLOW_ALWAYS_NOT_PERMITTED.code())
    );
    assert_eq!(store.decision(id).await, None);
    assert!(
        decide(&store, owner, id, ToolApprovalDecisionKind::AllowOnce)
            .await
            .is_ok()
    );
}

#[tokio::test]
async fn an_unreachable_store_is_a_service_failure_not_an_acceptance() {
    let store = MemoryApprovalStore::unavailable();
    let owner = caller(Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
    let pending = PendingApproval {
        tenant_id: owner.tenant.as_uuid(),
        user_id: owner.user.as_uuid(),
        session_id: owner.session_id,
        session_approval: false,
    };
    assert!(
        !store
            .open(Uuid::new_v4(), &pending, Duration::from_secs(5))
            .await
    );
    assert_eq!(
        refusal_code(
            decide(
                &store,
                owner,
                Uuid::new_v4(),
                ToolApprovalDecisionKind::Deny
            )
            .await
        ),
        Some(APPROVAL_NOT_PENDING.code())
    );
}

#[test]
fn the_refusals_carry_their_codes_and_statuses() {
    assert_eq!(APPROVAL_REQUIRED.code(), "approval_required");
    assert_eq!(APPROVAL_REQUIRED.status().as_u16(), 403);
    assert_eq!(APPROVAL_NOT_PENDING.code(), "approval_not_pending");
    assert_eq!(APPROVAL_NOT_PENDING.status().as_u16(), 404);
    assert_eq!(
        ALLOW_ALWAYS_NOT_PERMITTED.code(),
        "allow_always_not_permitted"
    );
    assert_eq!(ALLOW_ALWAYS_NOT_PERMITTED.status().as_u16(), 409);
}

#[test]
fn the_approval_timeout_is_bounded_below_the_webui_stream_idle_limit() {
    assert_eq!(timeout_from(None), Duration::from_secs(120));
    assert_eq!(timeout_from(Some("20")), Duration::from_secs(20));
    assert_eq!(timeout_from(Some(" 45 ")), Duration::from_secs(45));
    assert_eq!(timeout_from(Some("1")), Duration::from_secs(5));
    assert_eq!(timeout_from(Some("100000")), Duration::from_secs(300));
    assert_eq!(timeout_from(Some("soon")), Duration::from_secs(120));
    assert!(timeout_from(Some("100000")) < Duration::from_secs(330));
}

#[test]
fn an_approval_required_error_is_recognised_through_anyhow() {
    let error = anyhow::Error::new(ApprovalRequired);
    assert!(requires_approval(&error));
    assert!(!requires_approval(&anyhow::anyhow!("approval_required")));
    assert_eq!(error.to_string(), APPROVAL_REQUIRED.message());
}

async fn test_redis() -> Option<redis::aio::ConnectionManager> {
    let url = std::env::var("GATEWAY_TEST_REDIS_URL").ok()?;
    let client = redis::Client::open(url).ok()?;
    tokio::time::timeout(
        Duration::from_secs(5),
        redis::aio::ConnectionManager::new(client),
    )
    .await
    .ok()?
    .ok()
}

#[tokio::test]
async fn the_redis_store_records_a_decision_only_while_the_approval_is_pending() {
    use super::store::{Recorded, RedisApprovalStore};
    let Some(redis) = test_redis().await else {
        eprintln!("skipping: no Redis (set GATEWAY_TEST_REDIS_URL)");
        return;
    };
    let store = RedisApprovalStore::new(redis);
    let owner = caller(Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
    let id = Uuid::new_v4();
    let pending = PendingApproval {
        tenant_id: owner.tenant.as_uuid(),
        user_id: owner.user.as_uuid(),
        session_id: owner.session_id,
        session_approval: true,
    };
    let lifetime = Duration::from_secs(30);
    assert_eq!(
        store
            .record_decision(id, ToolApprovalDecisionKind::AllowOnce, lifetime)
            .await,
        Recorded::NotPending
    );
    assert!(store.open(id, &pending, lifetime).await);
    assert!(
        !store.open(id, &pending, lifetime).await,
        "an id opens once"
    );
    assert_eq!(store.pending(id).await, Some(pending));
    assert_eq!(
        store
            .record_decision(id, ToolApprovalDecisionKind::AllowAlways, lifetime)
            .await,
        Recorded::Fresh
    );
    assert_eq!(
        store
            .record_decision(id, ToolApprovalDecisionKind::Deny, lifetime)
            .await,
        Recorded::AlreadyAnswered
    );
    assert_eq!(
        store.finish(id).await,
        Some(ToolApprovalDecisionKind::AllowAlways)
    );
    assert_eq!(store.pending(id).await, None);
    assert_eq!(store.decision(id).await, None);
    assert_eq!(
        store
            .record_decision(id, ToolApprovalDecisionKind::AllowOnce, lifetime)
            .await,
        Recorded::NotPending
    );
    let key = format!("conformance-{}", Uuid::new_v4());
    assert!(!store.session_approved(&key).await);
    store.remember_session(&key, lifetime).await;
    assert!(store.session_approved(&key).await);
}
