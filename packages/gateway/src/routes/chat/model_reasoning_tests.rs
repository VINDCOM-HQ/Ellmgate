use std::sync::Arc;

use gateway_core::providers::ReasoningEffort;
use uuid::Uuid;

use super::*;
use crate::admin::{AdminClient, ModelInfo};
use crate::auth_context::AuthContext;
use crate::ids::{TenantId, UserId};
use crate::test_support::fake_admin::FakeAdmin;

fn plain() -> ModelInfo {
    ModelInfo {
        provider_id: "ollama".into(),
        model_id: "llama3.3:70b".into(),
    }
}

async fn reasoning_with(flag: Option<bool>, effort: Option<ReasoningEffort>) -> TurnReasoning {
    let admin: Arc<dyn AdminClient> = Arc::new(FakeAdmin {
        model_reasoning: flag,
        ..FakeAdmin::default()
    });
    let authed = AuthContext::for_test(TenantId::new(Uuid::new_v4()), UserId::new(Uuid::new_v4()));
    turn_reasoning(&admin, &authed, &plain(), effort).await
}

#[tokio::test]
async fn a_model_the_admin_marks_as_reasoning_keeps_the_effort_and_forces_it_through() {
    let turn = reasoning_with(Some(true), Some(ReasoningEffort::Low)).await;
    assert_eq!(turn.model, Some(true));
    assert_eq!(turn.effort, Some(ReasoningEffort::Low));
}

#[tokio::test]
async fn a_model_the_admin_marks_as_not_reasoning_never_carries_an_effort() {
    let turn = reasoning_with(Some(false), Some(ReasoningEffort::High)).await;
    assert_eq!(turn.model, Some(false));
    assert_eq!(turn.effort, None);
}

#[tokio::test]
async fn an_unset_flag_leaves_the_effort_to_the_model_id_rule() {
    let turn = reasoning_with(None, Some(ReasoningEffort::Medium)).await;
    assert_eq!(turn.model, None);
    assert_eq!(turn.effort, Some(ReasoningEffort::Medium));
}

#[tokio::test]
async fn a_turn_without_an_effort_needs_no_flag_and_sends_none() {
    let turn = reasoning_with(Some(true), None).await;
    assert_eq!(turn.model, None);
    assert_eq!(turn.effort, None);
}
