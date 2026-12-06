use std::sync::Arc;
use std::time::Instant;

use uuid::Uuid;

use super::recorded_labels::{configured_provider_label, recorded_model_label};
use super::request_log::{
    self, PreDispatchDenial, REQUEST_LOG_ERROR_CLASS_ENTITLEMENT,
    REQUEST_LOG_OUTCOME_POLICY_DENIED, RequestLogSurface,
};
use super::{CallerMeta, audit_deny};
use crate::admin::{AdminClient, AuditOutcome, ModelInfo};
use crate::auth_context::AuthContext;
use crate::error::{GatewayError, MODEL_NOT_AVAILABLE_CODE, Result};
use crate::providers::ProviderRegistry;

pub(crate) struct RequestedModel<'a> {
    pub model: &'a str,
    pub provider_id: Option<&'a str>,
}

pub(crate) struct RefusalContext<'a> {
    pub admin: &'a Arc<dyn AdminClient>,
    pub authed: &'a AuthContext,
    pub providers: &'a ProviderRegistry,
    pub caller: &'a CallerMeta,
    pub request_id: Uuid,
    pub session_id: Option<Uuid>,
    pub surface: RequestLogSurface,
    pub started: Instant,
    pub wire_user_hash: Option<String>,
}

pub(crate) async fn resolve_entitled_model(
    admin: &dyn AdminClient,
    authed: &AuthContext,
    model: &str,
    provider_id: Option<&str>,
) -> Result<ModelInfo> {
    let allowed = admin.allowed_models(authed).await?;
    super::resolve_model(&allowed, model, provider_id).ok_or(GatewayError::ModelNotAvailable)
}

pub(crate) async fn entitled_model_or_refuse(
    context: &RefusalContext<'_>,
    requested: &RequestedModel<'_>,
) -> Result<ModelInfo> {
    entitled_model_or_refuse_with(context, requested, request_log::request_log_enabled()).await
}

pub(crate) async fn entitled_model_or_refuse_with(
    context: &RefusalContext<'_>,
    requested: &RequestedModel<'_>,
    request_log_enabled: bool,
) -> Result<ModelInfo> {
    match resolve_entitled_model(
        context.admin.as_ref(),
        context.authed,
        requested.model,
        requested.provider_id,
    )
    .await
    {
        Err(GatewayError::ModelNotAvailable) => {
            Err(refuse_unavailable_with(context, requested, request_log_enabled).await)
        }
        resolved => resolved,
    }
}

pub(crate) fn recorded_requested_model(
    requested: &RequestedModel<'_>,
    providers: &ProviderRegistry,
) -> ModelInfo {
    ModelInfo {
        provider_id: configured_provider_label(requested.provider_id, providers),
        model_id: recorded_model_label(requested.model),
    }
}

fn elapsed_ms(started: Instant) -> u64 {
    u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX)
}

pub(crate) async fn refuse_unavailable_with(
    context: &RefusalContext<'_>,
    requested: &RequestedModel<'_>,
    request_log_enabled: bool,
) -> GatewayError {
    let recorded = recorded_requested_model(requested, context.providers);
    audit_deny(
        context.admin,
        context.authed,
        crate::routes::chat::DeniedTurn {
            session_id: context.session_id,
            request_id: context.request_id,
            model_id: &recorded.model_id,
            provider_id: &recorded.provider_id,
            outcome: AuditOutcome::PolicyDenied,
        },
        context.caller,
        context.started,
        context.wire_user_hash.clone(),
    )
    .await;
    request_log::enqueue_pre_dispatch_deny_request_log_with(
        context.admin.clone(),
        context.authed,
        &PreDispatchDenial {
            selected: &recorded,
            request_id: context.request_id,
            surface: context.surface,
            outcome: REQUEST_LOG_OUTCOME_POLICY_DENIED,
            error_class: REQUEST_LOG_ERROR_CLASS_ENTITLEMENT,
            safe_code: MODEL_NOT_AVAILABLE_CODE,
            latency_ms: Some(elapsed_ms(context.started)),
        },
        request_log_enabled,
    );
    GatewayError::ModelNotAvailable
}
