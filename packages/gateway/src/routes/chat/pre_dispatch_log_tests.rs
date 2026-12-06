use std::sync::Arc;
use std::time::Duration;

use uuid::Uuid;

use super::*;
use crate::admin::{AdminClient, ModelInfo, RequestLogRecord};
use crate::ids::{TenantId, UserId};
use crate::routes::chat::request_log::{
    REQUEST_LOG_ERROR_CLASS_ENTITLEMENT, REQUEST_LOG_OUTCOME_POLICY_DENIED,
    enqueue_safe_provider_request_log_with,
};
use crate::web::test_admin::CountingAdmin;

fn authed() -> AuthContext {
    AuthContext::for_test(
        TenantId::new(Uuid::from_u128(11)),
        UserId::new(Uuid::from_u128(12)),
    )
}

fn model() -> ModelInfo {
    ModelInfo {
        provider_id: "openai".into(),
        model_id: "gpt-4o".into(),
    }
}

fn denial(model: &ModelInfo, surface: RequestLogSurface) -> PreDispatchDenial<'_> {
    PreDispatchDenial {
        selected: model,
        request_id: Uuid::from_u128(13),
        surface,
        outcome: REQUEST_LOG_OUTCOME_POLICY_DENIED,
        error_class: REQUEST_LOG_ERROR_CLASS_ENTITLEMENT,
        safe_code: "model_not_available",
        latency_ms: Some(4),
    }
}

async fn wait_for_rows(admin: &CountingAdmin, expected: usize) -> Vec<RequestLogRecord> {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(2);
    loop {
        let rows = admin.request_logs.lock().expect("rows").clone();
        if rows.len() >= expected || tokio::time::Instant::now() >= deadline {
            return rows;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

#[test]
fn a_pre_dispatch_denial_row_carries_latency_the_safe_code_and_no_tokens() {
    let model = model();
    let record = build_pre_dispatch_deny_request_log(
        &authed(),
        &denial(&model, RequestLogSurface::NativeChat),
    );
    assert_eq!(record.source_surface, "gateway_native_chat");
    assert_eq!(record.outcome, "policy_denied");
    assert_eq!(record.error_class, "entitlement");
    assert_eq!(record.error_code.as_deref(), Some("model_not_available"));
    assert_eq!(record.latency_ms, Some(4));
    assert_eq!(record.input_tokens, None);
    assert_eq!(record.output_tokens, None);
    assert_eq!(record.total_tokens, None);
}

#[tokio::test]
async fn a_pre_dispatch_denial_is_written_once_through_the_guarded_path() {
    let counting = Arc::new(CountingAdmin::serving(None));
    let admin: Arc<dyn AdminClient> = counting.clone();
    let model = model();
    enqueue_pre_dispatch_deny_request_log_with(
        admin,
        &authed(),
        &denial(&model, RequestLogSurface::NativeRetry),
        true,
    );
    let rows = wait_for_rows(&counting, 1).await;
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].source_surface, "gateway_native_retry");
    assert_eq!(rows[0].request_id, Uuid::from_u128(13));
}

#[tokio::test]
async fn a_disabled_request_log_writes_no_pre_dispatch_row() {
    let counting = Arc::new(CountingAdmin::serving(None));
    let admin: Arc<dyn AdminClient> = counting.clone();
    let model = model();
    enqueue_pre_dispatch_deny_request_log_with(
        admin,
        &authed(),
        &denial(&model, RequestLogSurface::NativeEdit),
        false,
    );
    tokio::task::yield_now().await;
    assert!(counting.request_logs.lock().expect("rows").is_empty());
}

#[tokio::test]
async fn the_guard_drops_a_row_whose_surface_is_not_allowlisted_before_any_write() {
    let counting = Arc::new(CountingAdmin::serving(None));
    let admin: Arc<dyn AdminClient> = counting.clone();
    let mut record = build_pre_dispatch_deny_request_log(
        &authed(),
        &denial(&model(), RequestLogSurface::NativeChat),
    );
    record.source_surface = "gateway_proxy".into();
    assert!(!enqueue_safe_provider_request_log_with(admin, record, true));
    tokio::task::yield_now().await;
    assert!(counting.request_logs.lock().expect("rows").is_empty());
}

#[tokio::test]
async fn an_immediate_write_is_held_to_the_same_surface_allowlist() {
    let counting = Arc::new(CountingAdmin::serving(None));
    let mut record = build_pre_dispatch_deny_request_log(
        &authed(),
        &denial(&model(), RequestLogSurface::SessionSummarize),
    );
    crate::routes::chat::request_log::record_request_log_now_with(
        counting.as_ref(),
        record.clone(),
        true,
    )
    .await;
    assert_eq!(counting.request_logs.lock().expect("rows").len(), 1);
    record.source_surface = "gateway_proxy".into();
    crate::routes::chat::request_log::record_request_log_now_with(counting.as_ref(), record, true)
        .await;
    assert_eq!(counting.request_logs.lock().expect("rows").len(), 1);
}
