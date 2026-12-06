use std::sync::Arc;
use std::time::Duration;

use tracing::warn;
use uuid::Uuid;

use crate::admin::{AdminClient, AuditOutcome, ModelInfo, RequestLogRecord};
use crate::auth_context::AuthContext;

pub(crate) use super::pre_dispatch_log::{
    PreDispatchDenial, enqueue_pre_dispatch_deny_request_log,
    enqueue_pre_dispatch_deny_request_log_with,
};
pub(crate) use super::request_log_delivery::RequestLogDelivery;
pub(crate) use super::request_log_surface::*;

pub(crate) const REQUEST_LOG_ADMIN_TIMEOUT: Duration = Duration::from_secs(2);

pub(crate) fn request_log_enabled_from(raw: Option<&str>) -> bool {
    match raw {
        Some(value) => {
            let trimmed = value.trim();
            !(trimmed.eq_ignore_ascii_case("false")
                || trimmed == "0"
                || trimmed.eq_ignore_ascii_case("off")
                || trimmed.eq_ignore_ascii_case("no"))
        }
        None => true,
    }
}

pub(crate) fn request_log_enabled() -> bool {
    request_log_enabled_from(std::env::var("GATEWAY_REQUEST_LOG_ENABLED").ok().as_deref())
}

pub(crate) fn map_buffered_outcome(outcome: AuditOutcome) -> (&'static str, &'static str) {
    match outcome {
        AuditOutcome::Success => ("ok", "none"),
        AuditOutcome::Cancelled => ("cancelled", "cancelled"),
        AuditOutcome::Error => ("provider_error", "provider"),
        AuditOutcome::PolicyDenied => ("client_error", "validation"),
        AuditOutcome::QuotaExceeded => ("rate_limited", "rate_limit"),
    }
}

pub(crate) fn token_fields_for_embeddings_usage(
    provider_id: &str,
    prompt_tokens: u32,
) -> (Option<u32>, Option<u32>) {
    super::usage_cost_policy::token_fields_for_safe_request_log(
        provider_id,
        RequestLogSurface::Embeddings,
        prompt_tokens,
        0,
    )
}

#[cfg(test)]
pub(crate) fn classify_request_log_admin_result(
    result: Result<crate::error::Result<()>, tokio::time::error::Elapsed>,
) -> &'static str {
    match result {
        Ok(Ok(())) => "ok",
        Ok(Err(_)) => "failed_soft",
        Err(_) => "timed_out_soft",
    }
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct RequestLogScope<'a> {
    pub(crate) authed: &'a AuthContext,
    pub(crate) selected: &'a ModelInfo,
    pub(crate) request_id: Uuid,
    pub(crate) surface: RequestLogSurface,
}

#[derive(Debug, Clone, Copy)]
pub(crate) struct RequestLogResult<'a> {
    pub(crate) outcome: &'a str,
    pub(crate) error_class: &'a str,
    pub(crate) error_code: Option<&'a str>,
    pub(crate) latency_ms: Option<u64>,
    pub(crate) input_tokens: Option<u32>,
    pub(crate) output_tokens: Option<u32>,
}

#[cfg(test)]
pub(crate) fn build_openai_nonstream_request_log(
    authed: &AuthContext,
    selected: &ModelInfo,
    request_id: Uuid,
    result: RequestLogResult<'_>,
) -> RequestLogRecord {
    build_openai_nonstream_request_log_for_surface(
        RequestLogScope {
            authed,
            selected,
            request_id,
            surface: RequestLogSurface::ChatNonstream,
        },
        result,
    )
}

pub(crate) fn build_openai_nonstream_request_log_for_surface(
    scope: RequestLogScope<'_>,
    result: RequestLogResult<'_>,
) -> RequestLogRecord {
    let RequestLogScope {
        authed,
        selected,
        request_id,
        surface,
    } = scope;
    let RequestLogResult {
        outcome,
        error_class,
        error_code,
        latency_ms,
        input_tokens,
        output_tokens,
    } = result;
    let total_tokens = match (input_tokens, output_tokens) {
        (Some(input), Some(output)) => Some(input.saturating_add(output)),
        _ => None,
    };
    RequestLogRecord {
        request_id,
        trace_id: Some(request_id.to_string()),
        provider: selected.provider_id.clone(),
        model: selected.model_id.clone(),
        source_surface: surface.as_str().to_string(),
        integration_key_safe_ref: authed.integration_key_id(),
        requester_safe_ref: Some(authed.user().as_uuid()),
        outcome: outcome.to_string(),
        error_class: error_class.to_string(),
        error_code: error_code.map(str::to_string),
        latency_ms,
        input_tokens,
        output_tokens,
        total_tokens,
        failover_used: None,
    }
}

pub(crate) fn build_safe_provider_request_log(
    scope: RequestLogScope<'_>,
    result: RequestLogResult<'_>,
    failover_used: Option<bool>,
) -> RequestLogRecord {
    let record = build_openai_nonstream_request_log_for_surface(scope, result);
    RequestLogRecord {
        failover_used,
        ..record
    }
}

pub(crate) fn enqueue_safe_provider_request_log(
    admin: Arc<dyn AdminClient>,
    record: RequestLogRecord,
) {
    enqueue_safe_provider_request_log_with(admin, record, request_log_enabled());
}

pub(crate) fn enqueue_safe_provider_request_log_with(
    admin: Arc<dyn AdminClient>,
    record: RequestLogRecord,
    enabled: bool,
) -> bool {
    if !is_allowlisted_request_log_source_surface(&record.source_surface) {
        warn!(
            source_surface = %record.source_surface,
            "request log skipped: source_surface not allowlisted (fail-soft)"
        );
        return false;
    }
    enqueue_openai_nonstream_request_log_with(admin, record, enabled);
    enabled
}

#[cfg(test)]
pub(crate) fn enqueue_buffered_outcome_request_log(
    admin: Arc<dyn AdminClient>,
    scope: RequestLogScope<'_>,
    buffered: &crate::error::Result<super::BufferedChatOutcome>,
    latency_ms: u64,
) {
    enqueue_buffered_outcome_request_log_with_failover(admin, scope, buffered, latency_ms, None)
}

pub(crate) fn enqueue_buffered_outcome_request_log_with_failover(
    admin: Arc<dyn AdminClient>,
    scope: RequestLogScope<'_>,
    buffered: &crate::error::Result<super::BufferedChatOutcome>,
    latency_ms: u64,
    failover_used: Option<bool>,
) {
    let RequestLogScope {
        selected, surface, ..
    } = scope;
    let record = match buffered {
        Ok(outcome) => {
            let (log_outcome, error_class) = map_buffered_outcome(outcome.outcome);
            let error_code = if matches!(outcome.outcome, AuditOutcome::Success) {
                None
            } else {
                Some("buffered_outcome")
            };
            let (input_tokens, output_tokens) =
                super::usage_cost_policy::token_fields_for_safe_request_log(
                    &selected.provider_id,
                    surface,
                    outcome.prompt_tokens,
                    outcome.completion_tokens,
                );
            build_safe_provider_request_log(
                scope,
                RequestLogResult {
                    outcome: log_outcome,
                    error_class,
                    error_code,
                    latency_ms: Some(latency_ms),
                    input_tokens,
                    output_tokens,
                },
                failover_used,
            )
        }
        Err(_) => build_safe_provider_request_log(
            scope,
            RequestLogResult {
                outcome: "gateway_error",
                error_class: "internal",
                error_code: Some("buffered_start_failed"),
                latency_ms: Some(latency_ms),
                input_tokens: None,
                output_tokens: None,
            },
            failover_used,
        ),
    };
    enqueue_safe_provider_request_log(admin, record);
}

pub(crate) fn enqueue_openai_stream_outcome_request_log(
    admin: Arc<dyn AdminClient>,
    scope: RequestLogScope<'_>,
    outcome: AuditOutcome,
    latency_ms: u64,
    tokens: (Option<u32>, Option<u32>),
) {
    let (input_tokens, output_tokens) = tokens;
    let (log_outcome, error_class) = map_buffered_outcome(outcome);
    let error_code = if matches!(outcome, AuditOutcome::Success) {
        None
    } else {
        Some("stream_outcome")
    };
    enqueue_safe_provider_request_log(
        admin,
        build_safe_provider_request_log(
            scope,
            RequestLogResult {
                outcome: log_outcome,
                error_class,
                error_code,
                latency_ms: Some(latency_ms),
                input_tokens,
                output_tokens,
            },
            None,
        ),
    );
}

pub(crate) const COMPACTION_ERROR_CODE: &str = "compaction_summary_failed";

pub(crate) fn build_compaction_request_log(
    scope: RequestLogScope<'_>,
    outcome: AuditOutcome,
    latency_ms: u64,
    prompt_tokens: u32,
    completion_tokens: u32,
) -> RequestLogRecord {
    let model = scope.selected;
    let (log_outcome, error_class) = map_buffered_outcome(outcome);
    let error_code = if matches!(outcome, AuditOutcome::Success) {
        None
    } else {
        Some(COMPACTION_ERROR_CODE)
    };
    let (input_tokens, output_tokens) = if matches!(outcome, AuditOutcome::Success) {
        super::usage_cost_policy::token_fields_for_safe_request_log(
            &model.provider_id,
            RequestLogSurface::ChatNonstream,
            prompt_tokens,
            completion_tokens,
        )
    } else {
        (None, None)
    };
    build_safe_provider_request_log(
        scope,
        RequestLogResult {
            outcome: log_outcome,
            error_class,
            error_code,
            latency_ms: Some(latency_ms),
            input_tokens,
            output_tokens,
        },
        None,
    )
}

pub(crate) async fn record_request_log_now(admin: &dyn AdminClient, record: RequestLogRecord) {
    record_request_log_now_with(admin, record, request_log_enabled()).await;
}

pub(crate) async fn record_request_log_now_with(
    admin: &dyn AdminClient,
    record: RequestLogRecord,
    enabled: bool,
) {
    if !enabled {
        return;
    }
    if !is_allowlisted_request_log_source_surface(&record.source_surface) {
        warn!(
            source_surface = %record.source_surface,
            "request log skipped: source_surface not allowlisted (fail-soft)"
        );
        return;
    }
    send_request_log(admin, record, &REQUEST_LOG_DELIVERY).await;
}

const REQUEST_LOG_REFUSAL_INITIAL: std::time::Duration = std::time::Duration::from_secs(60);
const REQUEST_LOG_REFUSAL_MAX: std::time::Duration = std::time::Duration::from_secs(30 * 60);
const REQUEST_LOG_REFUSAL_MAX_AFTER_ACCEPTANCE: std::time::Duration =
    std::time::Duration::from_secs(5 * 60);

pub(crate) static REQUEST_LOG_DELIVERY: RequestLogDelivery =
    RequestLogDelivery::new(crate::console_refusal::RefusalBackoff::new(
        REQUEST_LOG_REFUSAL_INITIAL,
        REQUEST_LOG_REFUSAL_MAX,
        REQUEST_LOG_REFUSAL_MAX_AFTER_ACCEPTANCE,
    ));

pub(crate) async fn send_request_log(
    admin: &dyn AdminClient,
    record: RequestLogRecord,
    delivery: &RequestLogDelivery,
) -> bool {
    delivery.send(admin, record).await
}

pub(crate) fn licence_observed(status: &crate::admin::LicenseStatus) {
    REQUEST_LOG_DELIVERY.observe_licence(status);
}

pub(crate) fn enqueue_openai_stream_open_failure_request_log(
    admin: Arc<dyn AdminClient>,
    authed: &AuthContext,
    selected: &ModelInfo,
    request_id: Uuid,
    surface: RequestLogSurface,
    latency_ms: u64,
) {
    enqueue_safe_provider_request_log(
        admin,
        build_safe_provider_request_log(
            RequestLogScope {
                authed,
                selected,
                request_id,
                surface,
            },
            RequestLogResult {
                outcome: "provider_error",
                error_class: "provider",
                error_code: Some("stream_open_failed"),
                latency_ms: Some(latency_ms),
                input_tokens: None,
                output_tokens: None,
            },
            None,
        ),
    );
}

pub(crate) fn enqueue_embeddings_outcome_request_log(
    admin: Arc<dyn AdminClient>,
    authed: &AuthContext,
    selected: &ModelInfo,
    request_id: Uuid,
    outcome: AuditOutcome,
    latency_ms: u64,
    input_tokens: Option<u32>,
) {
    let (log_outcome, error_class) = map_buffered_outcome(outcome);
    let error_code = if matches!(outcome, AuditOutcome::Success) {
        None
    } else {
        Some("embeddings_outcome")
    };
    let (classified_input, classified_output) = match input_tokens {
        Some(prompt) => token_fields_for_embeddings_usage(&selected.provider_id, prompt),
        None => (None, None),
    };
    enqueue_safe_provider_request_log(
        admin,
        build_safe_provider_request_log(
            RequestLogScope {
                authed,
                selected,
                request_id,
                surface: RequestLogSurface::Embeddings,
            },
            RequestLogResult {
                outcome: log_outcome,
                error_class,
                error_code,
                latency_ms: Some(latency_ms),
                input_tokens: classified_input,
                output_tokens: classified_output,
            },
            None,
        ),
    );
}

fn enqueue_openai_nonstream_request_log_with(
    admin: Arc<dyn AdminClient>,
    record: RequestLogRecord,
    enabled: bool,
) {
    if !enabled {
        return;
    }
    REQUEST_LOG_DELIVERY.remember_flusher(&admin);
    crate::lifecycle::spawn_tracked(async move {
        send_request_log(admin.as_ref(), record, &REQUEST_LOG_DELIVERY).await;
    });
}

#[cfg(test)]
mod tests;

#[cfg(test)]
#[path = "request_log_refusal_tests.rs"]
mod refusal_tests;
