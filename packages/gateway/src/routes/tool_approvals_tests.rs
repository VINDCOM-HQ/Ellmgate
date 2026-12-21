use std::sync::Arc;
use std::time::Duration;

use axum::http::StatusCode;
use ellmgate_gateway_api::approvals::{ToolApprovalDecision, ToolApprovalDecisionKind};
use uuid::Uuid;

use super::{answer, may_answer};
use crate::admin::ValidatedIntegrationKey;
use crate::auth::AuthedUser;
use crate::auth_context::AuthContext;
use crate::error::GatewayError;
use crate::ids::{TenantId, UserId};
use crate::tool_approval::PendingApproval;
use crate::tool_approval::store::ApprovalStore;
use crate::tool_approval::store::memory::MemoryApprovalStore;

fn person(tenant: Uuid, user: Uuid) -> AuthContext {
    AuthContext::for_test(TenantId::new(tenant), UserId::new(user))
}

async fn pending_for(
    store: &MemoryApprovalStore,
    owner: &AuthContext,
    session: Uuid,
    session_approval: bool,
) -> Uuid {
    let id = Uuid::new_v4();
    let pending = PendingApproval {
        tenant_id: owner.tenant().as_uuid(),
        user_id: owner.user().as_uuid(),
        session_id: session,
        session_approval,
    };
    assert!(store.open(id, &pending, Duration::from_secs(60)).await);
    id
}

fn body(decision: ToolApprovalDecisionKind) -> ToolApprovalDecision {
    ToolApprovalDecision { decision }
}

fn refused(result: crate::error::Result<axum::response::Response>) -> (u16, &'static str) {
    match result {
        Err(GatewayError::Refused(refusal)) => (refusal.status().as_u16(), refusal.code()),
        Err(other) => panic!("unexpected error {other:?}"),
        Ok(response) => panic!("unexpected success {}", response.status()),
    }
}

#[tokio::test]
async fn the_owner_answers_with_no_content_and_no_store() {
    let store = MemoryApprovalStore::default();
    let owner = person(Uuid::new_v4(), Uuid::new_v4());
    let session = Uuid::new_v4();
    let id = pending_for(&store, &owner, session, true).await;
    let response = answer(
        &store,
        &owner,
        session,
        id,
        body(ToolApprovalDecisionKind::AllowOnce),
    )
    .await
    .unwrap_or_else(|error| panic!("{error:?}"));
    assert_eq!(response.status(), StatusCode::NO_CONTENT);
    assert_eq!(
        response
            .headers()
            .get("cache-control")
            .and_then(|value| value.to_str().ok()),
        Some("no-store")
    );
    assert_eq!(
        store.decision(id).await,
        Some(ToolApprovalDecisionKind::AllowOnce)
    );
}

#[tokio::test]
async fn another_user_answering_someone_elses_approval_gets_404_and_changes_nothing() {
    let store = MemoryApprovalStore::default();
    let tenant = Uuid::new_v4();
    let owner = person(tenant, Uuid::new_v4());
    let session = Uuid::new_v4();
    let id = pending_for(&store, &owner, session, true).await;
    let intruder = person(tenant, Uuid::new_v4());
    for decision in [
        ToolApprovalDecisionKind::AllowOnce,
        ToolApprovalDecisionKind::AllowAlways,
        ToolApprovalDecisionKind::Deny,
    ] {
        assert_eq!(
            refused(answer(&store, &intruder, session, id, body(decision)).await),
            (404, "approval_not_pending")
        );
    }
    assert_eq!(store.decision(id).await, None);
    assert!(
        answer(
            &store,
            &owner,
            session,
            id,
            body(ToolApprovalDecisionKind::Deny)
        )
        .await
        .is_ok(),
        "the owner can still answer"
    );
}

#[tokio::test]
async fn an_integration_key_never_answers_an_approval() {
    let store = MemoryApprovalStore::default();
    let tenant = TenantId::new(Uuid::new_v4());
    let principal = UserId::new(Uuid::new_v4());
    let key = AuthContext::integration(
        AuthedUser::from_integration(tenant, principal, "n8n".to_string()),
        ValidatedIntegrationKey {
            key_id: Uuid::new_v4(),
            tenant_id: tenant.to_string(),
            acting_user_id: principal.to_string(),
            agent_registration_id: None,
            role_ids: Arc::from([]),
            label: "n8n".to_string(),
            allowed_model_ids: Arc::from([]),
            rate_limit_rpm: None,
            ip_allowlist: Arc::from([]),
            mcp_server_names: Arc::from([]),
            allow_client_declared_tools: false,
            client_execution_rules: Default::default(),
            plant_canary_tokens: false,
        },
    );
    let session = Uuid::new_v4();
    let as_person = person(tenant.as_uuid(), principal.as_uuid());
    let id = pending_for(&store, &as_person, session, true).await;
    assert!(!may_answer(&key));
    assert_eq!(
        refused(
            answer(
                &store,
                &key,
                session,
                id,
                body(ToolApprovalDecisionKind::AllowOnce)
            )
            .await
        ),
        (404, "approval_not_pending")
    );
    assert_eq!(store.decision(id).await, None);
}

#[tokio::test]
async fn allow_always_on_an_ask_every_time_rule_is_409() {
    let store = MemoryApprovalStore::default();
    let owner = person(Uuid::new_v4(), Uuid::new_v4());
    let session = Uuid::new_v4();
    let id = pending_for(&store, &owner, session, false).await;
    assert_eq!(
        refused(
            answer(
                &store,
                &owner,
                session,
                id,
                body(ToolApprovalDecisionKind::AllowAlways)
            )
            .await
        ),
        (409, "allow_always_not_permitted")
    );
}
