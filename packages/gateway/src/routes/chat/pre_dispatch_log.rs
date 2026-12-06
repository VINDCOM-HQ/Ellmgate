use std::sync::Arc;

use uuid::Uuid;

use super::request_log::{
    RequestLogSurface, build_openai_nonstream_request_log_for_surface,
    enqueue_safe_provider_request_log_with, request_log_enabled,
};
use crate::admin::{AdminClient, ModelInfo, RequestLogRecord};
use crate::auth_context::AuthContext;

pub(crate) struct PreDispatchDenial<'a> {
    pub selected: &'a ModelInfo,
    pub request_id: Uuid,
    pub surface: RequestLogSurface,
    pub outcome: &'a str,
    pub error_class: &'a str,
    pub safe_code: &'a str,
    pub latency_ms: Option<u64>,
}

pub(crate) fn build_pre_dispatch_deny_request_log(
    authed: &AuthContext,
    denial: &PreDispatchDenial<'_>,
) -> RequestLogRecord {
    build_openai_nonstream_request_log_for_surface(
        crate::routes::chat::request_log::RequestLogScope {
            authed,
            selected: denial.selected,
            request_id: denial.request_id,
            surface: denial.surface,
        },
        crate::routes::chat::request_log::RequestLogResult {
            outcome: denial.outcome,
            error_class: denial.error_class,
            error_code: Some(denial.safe_code),
            latency_ms: denial.latency_ms,
            input_tokens: None,
            output_tokens: None,
        },
    )
}

pub(crate) fn enqueue_pre_dispatch_deny_request_log(
    admin: Arc<dyn AdminClient>,
    authed: &AuthContext,
    denial: &PreDispatchDenial<'_>,
) {
    enqueue_pre_dispatch_deny_request_log_with(admin, authed, denial, request_log_enabled());
}

pub(crate) fn enqueue_pre_dispatch_deny_request_log_with(
    admin: Arc<dyn AdminClient>,
    authed: &AuthContext,
    denial: &PreDispatchDenial<'_>,
    enabled: bool,
) {
    enqueue_safe_provider_request_log_with(
        admin,
        build_pre_dispatch_deny_request_log(authed, denial),
        enabled,
    );
}

#[cfg(test)]
#[path = "pre_dispatch_log_tests.rs"]
mod tests;
