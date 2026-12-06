use std::sync::{Arc, Mutex, PoisonError};

use axum::extract::Request;
use axum::http::HeaderValue;
use axum::middleware::Next;
use axum::response::Response;

use ellmgate_gateway_api::turn_events::BudgetWarned;

use crate::admin::BudgetWarning;

pub const BUDGET_WARNING_HEADER: &str = "x-ellmgate-budget-warning";
pub const SOFT_LIMIT_REACHED: &str = "soft_limit_reached";

type Slot = Arc<Mutex<Option<HeaderValue>>>;

pub(crate) type StreamNotice = Arc<dyn Fn(BudgetWarned) + Send + Sync>;

tokio::task_local! {
    static PENDING_WARNING: Slot;
    static STREAM_NOTICE: StreamNotice;
}

fn plain_token(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 32
        && value
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte == b'_')
}

fn timestamp_token(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 40
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || matches!(byte, b'T' | b'Z' | b':' | b'.' | b'-'))
}

#[must_use]
pub fn header_value(warning: &BudgetWarning) -> Option<HeaderValue> {
    let plain = [
        warning.scope_type.as_str(),
        warning.period_type.as_str(),
        warning.limit_kind.as_str(),
    ];
    if !plain.iter().all(|value| plain_token(value)) || !timestamp_token(&warning.period_start) {
        return None;
    }
    HeaderValue::from_str(&format!(
        "{SOFT_LIMIT_REACHED}; scope={}; period={}; limit={}; period_start={}",
        warning.scope_type, warning.period_type, warning.limit_kind, warning.period_start
    ))
    .ok()
}

#[must_use]
pub fn turn_notice(warning: &BudgetWarning) -> Option<BudgetWarned> {
    serde_json::from_value(serde_json::json!({
        "scope": warning.scope_type,
        "period": warning.period_type,
        "limit": warning.limit_kind,
        "periodStart": warning.period_start,
    }))
    .ok()
}

pub(crate) async fn with_stream_notices<F: std::future::Future>(
    notify: StreamNotice,
    future: F,
) -> F::Output {
    STREAM_NOTICE.scope(notify, future).await
}

fn notify_stream(warning: &BudgetWarning) {
    let Some(warned) = turn_notice(warning) else {
        return;
    };
    let _ = STREAM_NOTICE.try_with(|notify| notify(warned));
}

pub(crate) fn record(warning: &BudgetWarning) {
    let Some(value) = header_value(warning) else {
        tracing::warn!("soft budget warning dropped: unexpected field values");
        return;
    };
    tracing::info!(
        scope = %warning.scope_type,
        period = %warning.period_type,
        limit = %warning.limit_kind,
        "soft budget reached"
    );
    notify_stream(warning);
    let _ = PENDING_WARNING.try_with(|slot| {
        let mut pending = slot.lock().unwrap_or_else(PoisonError::into_inner);
        if pending.is_none() {
            *pending = Some(value);
        }
    });
}

pub async fn attach(request: Request, next: Next) -> Response {
    let slot: Slot = Arc::new(Mutex::new(None));
    let mut response = PENDING_WARNING.scope(slot.clone(), next.run(request)).await;
    let pending = slot.lock().unwrap_or_else(PoisonError::into_inner).take();
    if let Some(value) = pending {
        response.headers_mut().insert(BUDGET_WARNING_HEADER, value);
    }
    response
}

#[cfg(test)]
#[path = "budget_warning_tests.rs"]
mod tests;
