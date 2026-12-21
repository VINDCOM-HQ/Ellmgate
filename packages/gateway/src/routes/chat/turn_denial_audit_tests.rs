use std::sync::Arc;
use std::time::{Duration, Instant};

use uuid::Uuid;

use super::*;
use crate::admin::{AuditEvent, PolicyDecision, QuotaCheck, RequestLogRecord};
use crate::ids::{TenantId, UserId};
use crate::routes::chat::request_log::RequestLogSurface;
use crate::web::test_admin::CountingAdmin;

fn authed() -> AuthContext {
    AuthContext::for_test(TenantId::new(Uuid::new_v4()), UserId::new(Uuid::new_v4()))
}

fn selected() -> ModelInfo {
    ModelInfo {
        provider_id: "openai".into(),
        model_id: "gpt-4o".into(),
    }
}

fn caller() -> CallerMeta {
    CallerMeta {
        include_assistant_message_id: false,
        ip: None,
        user_agent: None,
        trace: None,
    }
}

fn quota(body: serde_json::Value) -> QuotaCheck {
    serde_json::from_value(body).expect("quota fixture")
}

fn allowed_quota() -> QuotaCheck {
    quota(serde_json::json!({ "allowed": true }))
}

async fn settle(counting: &CountingAdmin) -> (Vec<RequestLogRecord>, Vec<AuditEvent>) {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(2);
    loop {
        let rows = counting.request_logs.lock().expect("rows").clone();
        let audits = counting.audits.lock().expect("audits").clone();
        if (!rows.is_empty() && !audits.is_empty()) || tokio::time::Instant::now() >= deadline {
            return (rows, audits);
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

async fn run(
    counting: &Arc<CountingAdmin>,
    surface: RequestLogSurface,
    request_id: Uuid,
) -> Result<TurnPolicyOutcome> {
    let admin: Arc<dyn AdminClient> = counting.clone();
    let authed = authed();
    let model = selected();
    let caller = caller();
    evaluate_turn_policy_audited_with(
        TurnDenialAudit {
            admin: &admin,
            authed: &authed,
            session_id: Some(Uuid::from_u128(5)),
            request_id,
            selected: &model,
            caller: &caller,
            wire_user_hash: None,
            surface,
            started: Instant::now(),
        },
        Some("hello"),
        true,
    )
    .await
}

#[test]
fn every_turn_policy_refusal_has_one_classification() {
    let content = classify_turn_denial(&GatewayError::Forbidden(ForbiddenReason::ContentPolicy))
        .expect("content policy");
    assert!(matches!(content.audit, AuditOutcome::PolicyDenied));
    assert_eq!(
        (content.outcome, content.error_class, content.safe_code),
        ("policy_denied", "content_policy", "content_policy_denied")
    );
    let suspended =
        classify_turn_denial(&GatewayError::Forbidden(ForbiddenReason::AccountSuspended))
            .expect("suspended");
    assert!(matches!(suspended.audit, AuditOutcome::PolicyDenied));
    assert_eq!(
        (
            suspended.outcome,
            suspended.error_class,
            suspended.safe_code
        ),
        ("policy_denied", "entitlement", "account_suspended")
    );
    let quota = classify_turn_denial(&GatewayError::Forbidden(ForbiddenReason::Quota(
        crate::quota::QuotaDenial::default(),
    )))
    .expect("quota");
    assert!(matches!(quota.audit, AuditOutcome::QuotaExceeded));
    assert_eq!(
        (quota.outcome, quota.error_class, quota.safe_code),
        ("rate_limited", "rate_limit", "quota_exceeded")
    );
    let too_large =
        classify_turn_denial(&GatewayError::PromptTooLargeForPolicy).expect("too large");
    assert!(matches!(too_large.audit, AuditOutcome::PolicyDenied));
    assert_eq!(
        (
            too_large.outcome,
            too_large.error_class,
            too_large.safe_code
        ),
        (
            "policy_denied",
            "content_policy",
            "prompt_too_large_for_policy"
        )
    );
}

#[test]
fn errors_that_are_not_turn_policy_refusals_are_not_classified() {
    for error in [
        GatewayError::ModelNotAvailable,
        GatewayError::Forbidden(ForbiddenReason::License),
        GatewayError::NotFound,
    ] {
        assert!(classify_turn_denial(&error).is_none());
    }
}

#[tokio::test]
async fn a_content_policy_refusal_writes_one_row_and_one_audit_event() {
    let counting = Arc::new(CountingAdmin::serving(None));
    counting.serve_policy_decision(Some(PolicyDecision { allow: false }));
    let request_id = Uuid::now_v7();
    let outcome = run(&counting, RequestLogSurface::NativeChat, request_id).await;
    assert!(matches!(
        outcome,
        Err(GatewayError::Forbidden(ForbiddenReason::ContentPolicy))
    ));
    let (rows, audits) = settle(&counting).await;
    assert_eq!(rows.len(), 1);
    assert_eq!(audits.len(), 1);
    assert_eq!(rows[0].source_surface, "gateway_native_chat");
    assert_eq!(rows[0].outcome, "policy_denied");
    assert_eq!(rows[0].error_class, "content_policy");
    assert_eq!(rows[0].error_code.as_deref(), Some("content_policy_denied"));
    assert_eq!(rows[0].request_id, request_id);
    assert_eq!(rows[0].model, "gpt-4o");
    assert_eq!(rows[0].provider, "openai");
    assert!(rows[0].latency_ms.is_some());
    assert!(matches!(audits[0].outcome, AuditOutcome::PolicyDenied));
    assert_eq!(audits[0].model_id, rows[0].model);
    assert_eq!(audits[0].request_id, request_id);
}

#[tokio::test]
async fn a_quota_refusal_writes_one_rate_limited_row_and_one_audit_event() {
    let counting = Arc::new(CountingAdmin::serving(None));
    counting.serve_policy_decision(Some(PolicyDecision { allow: true }));
    counting.serve_quota(Some(quota(
        serde_json::json!({ "allowed": false, "code": "quota_exceeded" }),
    )));
    let outcome = run(&counting, RequestLogSurface::ChatStream, Uuid::now_v7()).await;
    assert!(matches!(
        outcome,
        Err(GatewayError::Forbidden(ForbiddenReason::Quota(_)))
    ));
    let (rows, audits) = settle(&counting).await;
    assert_eq!(rows.len(), 1);
    assert_eq!(audits.len(), 1);
    assert_eq!(rows[0].source_surface, "gateway_chat_stream");
    assert_eq!(rows[0].outcome, "rate_limited");
    assert_eq!(rows[0].error_class, "rate_limit");
    assert_eq!(rows[0].error_code.as_deref(), Some("quota_exceeded"));
    assert!(matches!(audits[0].outcome, AuditOutcome::QuotaExceeded));
}

#[tokio::test]
async fn a_suspended_account_writes_one_entitlement_row() {
    let counting = Arc::new(CountingAdmin::serving(None));
    counting.serve_policy_decision(Some(PolicyDecision { allow: true }));
    counting.serve_quota(Some(quota(
        serde_json::json!({ "allowed": false, "code": "account_suspended" }),
    )));
    let outcome = run(&counting, RequestLogSurface::NativeRetry, Uuid::now_v7()).await;
    assert!(matches!(
        outcome,
        Err(GatewayError::Forbidden(ForbiddenReason::AccountSuspended))
    ));
    let (rows, audits) = settle(&counting).await;
    assert_eq!(rows.len(), 1);
    assert_eq!(audits.len(), 1);
    assert_eq!(rows[0].source_surface, "gateway_native_retry");
    assert_eq!(rows[0].outcome, "policy_denied");
    assert_eq!(rows[0].error_class, "entitlement");
    assert_eq!(rows[0].error_code.as_deref(), Some("account_suspended"));
}

#[tokio::test]
async fn an_allowed_turn_writes_nothing() {
    let counting = Arc::new(CountingAdmin::serving(None));
    counting.serve_policy_decision(Some(PolicyDecision { allow: true }));
    counting.serve_quota(Some(allowed_quota()));
    let outcome = run(&counting, RequestLogSurface::NativeChat, Uuid::now_v7()).await;
    assert!(outcome.is_ok());
    tokio::task::yield_now().await;
    assert!(counting.request_logs.lock().expect("rows").is_empty());
    assert!(counting.audits.lock().expect("audits").is_empty());
}
