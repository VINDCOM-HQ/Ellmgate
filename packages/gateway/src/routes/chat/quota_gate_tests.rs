use super::*;
use crate::admin::QuotaCheck;
use crate::error::ForbiddenReason;
use crate::ids::{TenantId, UserId};
use crate::web::test_admin::CountingAdmin;

fn authed() -> AuthContext {
    AuthContext::for_test(
        TenantId::new(uuid::Uuid::new_v4()),
        UserId::new(uuid::Uuid::new_v4()),
    )
}

fn denied() -> QuotaCheck {
    serde_json::from_value(serde_json::json!({
        "allowed": false,
        "remainingTokens": null,
        "code": "quota_exceeded",
        "limit": { "name": "Team", "kind": "cost", "blockedUntil": "2026-10-07T00:00:00Z" }
    }))
    .expect("quota fixture")
}

#[tokio::test]
async fn an_allowed_quota_passes() {
    let admin = CountingAdmin::serving(None);
    admin.serve_quota(Some(QuotaCheck::allowing()));
    assert!(enforce_quota(&admin, &authed(), "m").await.is_ok());
}

#[tokio::test]
async fn a_denied_quota_carries_the_console_limit_details() {
    let admin = CountingAdmin::serving(None);
    admin.serve_quota(Some(denied()));
    match enforce_quota(&admin, &authed(), "m").await {
        Err(GatewayError::Forbidden(ForbiddenReason::Quota(denial))) => {
            assert_eq!(denial.name.as_deref(), Some("Team"));
            assert_eq!(denial.kind, crate::quota::QuotaLimitKind::Cost);
            assert_eq!(
                denial.blocked_until.as_deref(),
                Some("2026-10-07T00:00:00Z")
            );
        }
        other => panic!("expected quota denial, got {other:?}"),
    }
}

#[tokio::test]
async fn an_unreachable_console_fails_the_admission_check_closed() {
    let admin = CountingAdmin::serving(None);
    assert!(enforce_quota(&admin, &authed(), "m").await.is_err());
}

#[tokio::test]
async fn mid_turn_checks_still_deny_on_a_real_denial() {
    let admin = CountingAdmin::serving(None);
    admin.serve_quota(Some(denied()));
    assert!(matches!(
        enforce_quota_mid_turn(&admin, &authed(), "m").await,
        Err(GatewayError::Forbidden(ForbiddenReason::Quota(_)))
    ));
}

#[tokio::test]
async fn mid_turn_checks_stop_new_model_work_when_the_console_blips() {
    let admin = CountingAdmin::serving(None);
    assert!(
        enforce_quota_mid_turn(&admin, &authed(), "m")
            .await
            .is_err()
    );
    assert_eq!(
        admin.quota_calls.load(std::sync::atomic::Ordering::SeqCst),
        1
    );
}

fn suspended() -> QuotaCheck {
    serde_json::from_value(serde_json::json!({
        "allowed": false,
        "code": "account_suspended"
    }))
    .expect("suspended fixture")
}

#[tokio::test]
async fn a_suspended_account_is_refused_with_account_suspended_not_quota() {
    let admin = CountingAdmin::serving(None);
    admin.serve_quota(Some(suspended()));
    assert!(matches!(
        enforce_quota(&admin, &authed(), "m").await,
        Err(GatewayError::Forbidden(ForbiddenReason::AccountSuspended))
    ));
    assert!(matches!(
        enforce_quota_mid_turn(&admin, &authed(), "m").await,
        Err(GatewayError::Forbidden(ForbiddenReason::AccountSuspended))
    ));
}

#[tokio::test]
async fn the_turn_start_check_shared_by_every_chat_route_refuses_a_suspended_account() {
    let admin: std::sync::Arc<dyn crate::admin::AdminClient> = {
        let counting = CountingAdmin::serving(None);
        counting.serve_quota(Some(suspended()));
        std::sync::Arc::new(counting)
    };
    let selected = crate::admin::ModelInfo {
        provider_id: "openai".into(),
        model_id: "m".into(),
    };
    let outcome = super::super::evaluate_turn_policy(&admin, &authed(), None, selected).await;
    assert!(matches!(
        outcome,
        Err(GatewayError::Forbidden(ForbiddenReason::AccountSuspended))
    ));
}

#[test]
fn every_turn_starting_route_runs_the_shared_turn_policy_check() {
    let prepare = include_str!("prepare.rs");
    let handlers = include_str!("handlers.rs");
    let audited = include_str!("turn_denial_audit.rs");
    assert!(audited.contains("evaluate_turn_policy("));
    assert!(prepare.contains("evaluate_turn_policy_audited("));
    assert_eq!(handlers.matches("prepare_start_stream_params(").count(), 1);
    assert!(!handlers.contains("evaluate_turn_policy_audited("));
    let responses = include_str!("../responses.rs");
    assert!(responses.contains("prepare_start_stream_params("));
    let embeddings = include_str!("../embeddings.rs");
    assert!(embeddings.contains("GatewayError::Forbidden(quota.refusal())"));
    assert!(embeddings.contains("record_turn_denial("));
}
