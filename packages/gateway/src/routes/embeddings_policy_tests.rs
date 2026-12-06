use std::sync::Arc;

use uuid::Uuid;

use super::{enforce_content_policy, policy_batches};
use crate::admin::AdminClient;
use crate::auth_context::AuthContext;
use crate::error::{ForbiddenReason, GatewayError};
use crate::test_support::fake_admin::FakeAdmin;

const EMBEDDINGS_SOURCE: &str = include_str!("embeddings.rs");

fn caller() -> AuthContext {
    AuthContext::for_test(
        crate::ids::TenantId::new(Uuid::new_v4()),
        crate::ids::UserId::new(Uuid::new_v4()),
    )
}

fn texts(values: &[&str]) -> Vec<String> {
    values.iter().map(|value| (*value).to_string()).collect()
}

#[test]
fn small_inputs_share_one_policy_batch() {
    let batches = policy_batches(&texts(&["alpha", "", "beta"]), 100).expect("batches");
    assert_eq!(batches, vec!["alpha\nbeta".to_string()]);
}

#[test]
fn inputs_split_into_batches_that_fit_the_policy_limit() {
    let batches = policy_batches(&texts(&["aaaa", "bbbb", "cccc"]), 9).expect("batches");
    assert_eq!(batches, vec!["aaaa\nbbbb".to_string(), "cccc".to_string()]);
}

#[test]
fn an_input_larger_than_the_policy_limit_is_refused() {
    let refusal = policy_batches(&texts(&["short", "far too long"]), 6).expect_err("refused");
    assert!(matches!(refusal, GatewayError::PromptTooLargeForPolicy));
}

#[test]
fn the_limit_counts_utf16_units_not_bytes() {
    let batches = policy_batches(&texts(&["世界", "世界"]), 5).expect("batches");
    assert_eq!(batches, vec!["世界\n世界".to_string()]);
}

#[tokio::test]
async fn a_matching_input_is_refused_with_the_content_policy_reason() {
    let fake = Arc::new(FakeAdmin {
        deny_policy_containing: Some("canary-term".into()),
        ..FakeAdmin::default()
    });
    let admin: Arc<dyn AdminClient> = fake.clone();
    let authed = caller();
    let refusal = enforce_content_policy(
        &admin,
        &authed,
        &texts(&["harmless", "embed canary-term please"]),
    )
    .await
    .expect_err("refused");
    assert!(matches!(
        refusal,
        GatewayError::Forbidden(ForbiddenReason::ContentPolicy)
    ));
    assert_eq!(refusal.status().as_u16(), 422);
    let checks = fake
        .policy_checks
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    assert_eq!(checks.len(), 1);
    assert_eq!(checks[0].0.user(), authed.user());
    assert!(checks[0].1.contains("embed canary-term please"));
}

#[tokio::test]
async fn clean_inputs_pass_and_every_input_is_evaluated() {
    let fake = Arc::new(FakeAdmin {
        deny_policy_containing: Some("canary-term".into()),
        ..FakeAdmin::default()
    });
    let admin: Arc<dyn AdminClient> = fake.clone();
    enforce_content_policy(&admin, &caller(), &texts(&["first text", "second text"]))
        .await
        .expect("allowed");
    let checks = fake
        .policy_checks
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let evaluated: String = checks.iter().map(|(_, prompt)| prompt.as_str()).collect();
    assert!(evaluated.contains("first text"));
    assert!(evaluated.contains("second text"));
}

#[test]
fn the_route_evaluates_the_content_policy_before_quota_dlp_and_the_provider() {
    let source = EMBEDDINGS_SOURCE.replace("\r\n", "\n");
    let policy = source
        .find("crate::routes::embeddings_policy::enforce_content_policy(")
        .expect("embeddings evaluates the content policy");
    let quota = source.find("admin.check_quota(").expect("quota check");
    let budget = source
        .find("crate::integration_budget::reserve(")
        .expect("budget reservation");
    let dispatch = source.find("provider.embeddings(").expect("provider call");
    assert!(policy < quota);
    assert!(policy < budget);
    assert!(policy < dispatch);
    assert!(source.contains("record_turn_denial(&policy_audit, &refusal"));
}
