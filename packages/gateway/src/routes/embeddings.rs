use std::time::Instant;

use axum::Json;
use axum::extract::State;
use axum::http::HeaderMap;
use axum::response::IntoResponse;
use serde::Deserialize;
use tracing::warn;
use uuid::Uuid;

use crate::admin::{AuditOutcome, UsageRecord};
use crate::auth_context::AuthContext;
use crate::error::{GatewayError, Result, gateway_response};
use crate::providers::EmbeddingsRequest;
use crate::routes::chat::model_availability::{
    RefusalContext, RequestedModel, entitled_model_or_refuse,
};
use crate::routes::chat::turn_denial_audit::{TurnDenialAudit, record_turn_denial};
use crate::routes::chat::{
    audit_auth_extras, audit_deny, audit_gate, extract_caller_meta, map_provider_err,
    provider_capability, request_log, wire_user_hash,
};
use crate::routes::compat;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EmbeddingsBody {
    pub model: String,
    pub input: EmbeddingsInput,
    #[serde(default)]
    pub encoding_format: Option<String>,
    #[serde(default)]
    pub dimensions: Option<u32>,
    #[serde(default)]
    pub user: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
pub enum EmbeddingsInput {
    Single(String),
    Many(Vec<String>),
}

impl EmbeddingsInput {
    fn into_vec(self) -> Vec<String> {
        match self {
            Self::Single(s) => vec![s],
            Self::Many(v) => v,
        }
    }
}

const EMBEDDINGS_FIELDS: [&str; 5] = ["model", "input", "encoding_format", "dimensions", "user"];
const REQUIRED_FIELDS: [&str; 2] = ["model", "input"];

fn refuse(detail: String, param: &str) -> GatewayError {
    GatewayError::BadRequest(crate::error::BadRequestInfo::with_param(detail, param))
}

pub(crate) fn parse_embeddings_body(raw: serde_json::Value) -> Result<EmbeddingsBody> {
    let Some(object) = raw.as_object() else {
        return Err(GatewayError::BadRequest(
            "the request body must be a JSON object".into(),
        ));
    };
    if let Some(unknown) = object
        .keys()
        .find(|key| !EMBEDDINGS_FIELDS.contains(&key.as_str()))
    {
        return Err(refuse(
            format!("Unrecognized request argument supplied: {unknown}"),
            unknown,
        ));
    }
    if let Some(missing) = REQUIRED_FIELDS
        .iter()
        .find(|field| !object.contains_key(**field))
    {
        return Err(refuse(
            format!("Missing required parameter: '{missing}'"),
            missing,
        ));
    }
    serde_json::from_value::<EmbeddingsBody>(raw).map_err(|_| {
        GatewayError::BadRequest(
            "the request body does not match the embeddings request schema".into(),
        )
    })
}

const MAX_INPUTS: usize = 2048;
const MAX_TOTAL_INPUT_BYTES: usize = 2 * 1024 * 1024;

pub async fn post_embeddings(
    authed: AuthContext,
    State(deps): State<crate::state::TurnDeps>,
    axum::extract::ConnectInfo(peer): axum::extract::ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    Json(raw): Json<serde_json::Value>,
) -> impl IntoResponse {
    let outcome = match parse_embeddings_body(raw) {
        Ok(body) => post_embeddings_inner(authed, deps, peer, headers, body).await,
        Err(error) => Err(error),
    };
    gateway_response(outcome, gateway_core::error_family::ErrorFamily::OpenAi)
}

async fn post_embeddings_inner(
    authed: AuthContext,
    deps: crate::state::TurnDeps,
    peer: std::net::SocketAddr,
    headers: HeaderMap,
    body: EmbeddingsBody,
) -> Result<axum::response::Response> {
    let crate::state::TurnDeps {
        admin,
        providers,
        rate_limiter,
        trusted_proxies,
        ..
    } = deps;
    let request_id = Uuid::now_v7();
    let route_start = Instant::now();
    let caller = extract_caller_meta(&headers, peer, &trusted_proxies);
    let user_hash = wire_user_hash(body.user.as_deref());

    rate_limiter
        .check_chat(authed.tenant(), authed.user())
        .await?;

    let inputs = body.input.into_vec();
    if inputs.is_empty() {
        return Err(GatewayError::BadRequest("input must not be empty".into()));
    }
    if inputs.len() > MAX_INPUTS {
        return Err(GatewayError::BadRequest("too many inputs".into()));
    }
    let total_bytes: usize = inputs.iter().map(|s| s.len()).sum();
    if total_bytes > MAX_TOTAL_INPUT_BYTES {
        return Err(GatewayError::BadRequest(
            "total input text exceeds limit".into(),
        ));
    }
    if inputs.iter().all(|s| s.is_empty()) {
        return Err(GatewayError::BadRequest(
            "input must contain non-empty text".into(),
        ));
    }

    let (slash_provider, model_id) = compat::split_provider_model(&body.model);
    let provider_hint = slash_provider.as_deref();
    let selected = entitled_model_or_refuse(
        &RefusalContext {
            admin: &admin,
            authed: &authed,
            providers: providers.as_ref(),
            caller: &caller,
            request_id,
            session_id: None,
            surface: request_log::RequestLogSurface::Embeddings,
            started: route_start,
            wire_user_hash: user_hash.clone(),
        },
        &RequestedModel {
            model: &model_id,
            provider_id: provider_hint,
        },
    )
    .await?;

    provider_capability::enforce_runtime_capability(
        admin.clone(),
        &authed,
        &providers,
        &selected,
        crate::routes::chat::provider_capability::CapabilityCheck {
            surface: provider_capability::GatewayCapabilitySurface::Embeddings,
            hints: provider_capability::RequestCapabilityHints::default(),
            request_id,
            request_log_surface: Some(request_log::RequestLogSurface::Embeddings),
        },
    )?;

    let policy_audit = TurnDenialAudit {
        admin: &admin,
        authed: &authed,
        session_id: None,
        request_id,
        selected: &selected,
        caller: &caller,
        wire_user_hash: user_hash.clone(),
        surface: request_log::RequestLogSurface::Embeddings,
        started: route_start,
    };
    if let Err(refusal) =
        crate::routes::embeddings_policy::enforce_content_policy(&admin, &authed, &inputs).await
    {
        record_turn_denial(&policy_audit, &refusal, request_log::request_log_enabled()).await;
        return Err(refusal);
    }

    let quota = admin.check_quota(&authed, &selected.model_id).await?;
    if !quota.allowed {
        let refusal = GatewayError::Forbidden(quota.refusal());
        record_turn_denial(
            &TurnDenialAudit {
                admin: &admin,
                authed: &authed,
                session_id: None,
                request_id,
                selected: &selected,
                caller: &caller,
                wire_user_hash: user_hash.clone(),
                surface: request_log::RequestLogSurface::Embeddings,
                started: route_start,
            },
            &refusal,
            request_log::request_log_enabled(),
        )
        .await;
        return Err(refusal);
    }

    let provider = match providers.get(&selected.provider_id) {
        Some(p) => p,
        None => {
            audit_deny(
                &admin,
                &authed,
                crate::routes::chat::DeniedTurn {
                    session_id: None,
                    request_id,
                    model_id: &selected.model_id,
                    provider_id: &selected.provider_id,
                    outcome: AuditOutcome::Error,
                },
                &caller,
                route_start,
                user_hash.clone(),
            )
            .await;
            request_log::enqueue_embeddings_outcome_request_log(
                admin.clone(),
                &authed,
                &selected,
                request_id,
                AuditOutcome::Error,
                route_start.elapsed().as_millis() as u64,
                None,
            );
            return Err(GatewayError::Refused(
                gateway_core::service_refusal::PROVIDER_NOT_CONFIGURED,
            ));
        }
    };

    let cred = admin
        .fetch_model_credential(authed.tenant(), &selected.provider_id, &selected.model_id)
        .await?;

    let budget_input = inputs
        .iter()
        .try_fold(0_u64, |total, text| total.checked_add(text.len() as u64));
    let budget_reservation =
        crate::integration_budget::reserve(&admin, &authed, &selected, budget_input, Some(0))
            .await?;
    let mut inputs = inputs;
    let dlp_redactions =
        match crate::routes::chat::resolve_content_scanner(&admin, &rate_limiter, &authed).await? {
            Some(scanner) => {
                crate::content_dlp::scan_outbound_texts(
                    scanner.as_ref(),
                    &authed,
                    &gateway_core::content_dlp::DlpScanContext::surface(
                        gateway_core::content_dlp::DLP_SURFACE_EMBEDDINGS,
                    ),
                    &mut inputs,
                )
                .await?
            }
            None => 0,
        };
    let input_count = inputs.len();
    let embed_req = EmbeddingsRequest {
        model: selected.model_id.clone(),
        input: inputs,
        dimensions: body.dimensions,
    };

    let estimated_input_tokens = gateway_core::usage_estimate::tokens_for_chars(
        embed_req
            .input
            .iter()
            .map(|text| text.chars().count())
            .sum(),
    );
    let provisional = crate::provisional_meter::open(
        crate::provisional_meter::ProvisionalScope {
            admin: &admin,
            authed: &authed,
            selected: &selected,
            session_id: None,
            request_id,
            persona_name: None,
            reservation: budget_reservation,
        },
        estimated_input_tokens,
    )
    .await?;

    let start = Instant::now();
    tracing::debug!(
        request_id = %request_id,
        provider = %selected.provider_id,
        model = %selected.model_id,
        inputs = input_count,
        "embeddings: calling provider"
    );

    let result = match provider.embeddings(&cred, embed_req).await {
        Ok(r) => r,
        Err(e) => {
            warn!(
                request_id = %request_id,
                provider = %selected.provider_id,
                model = %selected.model_id,
                error = %e,
                reason = e.not_configured_reason(),
                "embeddings: provider error"
            );
            audit_deny(
                &admin,
                &authed,
                crate::routes::chat::DeniedTurn {
                    session_id: None,
                    request_id,
                    model_id: &selected.model_id,
                    provider_id: &selected.provider_id,
                    outcome: AuditOutcome::Error,
                },
                &caller,
                start,
                user_hash.clone(),
            )
            .await;
            request_log::enqueue_embeddings_outcome_request_log(
                admin.clone(),
                &authed,
                &selected,
                request_id,
                AuditOutcome::Error,
                start.elapsed().as_millis() as u64,
                None,
            );
            crate::provisional_meter::resolve_unopened(&admin, &authed, &provisional, &e).await;
            return Err(map_provider_err(&e));
        }
    };

    let duration_ms = start.elapsed().as_millis() as u64;
    let reported = result.prompt_tokens > 0;
    if let Err(e) = gateway_core::provisional_usage::finish_provisional(
        admin.as_ref(),
        &authed,
        &provisional,
        Some(UsageRecord {
            tenant_id: authed.tenant(),
            user_id: authed.user(),
            model_id: selected.model_id.clone(),
            provider_id: selected.provider_id.clone(),
            input_tokens: if reported {
                result.prompt_tokens
            } else {
                estimated_input_tokens.max(1)
            },
            output_tokens: 0,
            reasoning_tokens: 0,
            cache_read_tokens: 0,
            cache_write_tokens: 0,
            agent_id: authed.integration_agent_id(),
            session_id: None,
            request_id: Some(request_id.to_string()),
            duration_ms: Some(duration_ms),
            client_id: authed.client_id().map(str::to_string),
            client_type: authed.client_type().map(str::to_string),
            usage_source: authed.usage_source().map(str::to_string),
            persona_name: None,
            occurred_at: crate::clock::now()
                - chrono::Duration::milliseconds(
                    start.elapsed().as_millis().min(i64::MAX as u128) as i64
                ),
            measurement_source: if reported {
                crate::admin::UsageMeasurement::Reported
            } else {
                crate::admin::UsageMeasurement::Estimated
            },
            reservation_id: budget_reservation.map(|value| value.id),
            idempotency_key: Some(provisional.key.clone()),
        }),
    )
    .await
    {
        tracing::error!(error = %e, "embeddings usage record failed");
        return Err(GatewayError::AdminConsoleUnavailable);
    }

    {
        let audit_admin = admin.clone();
        let audit_authed = authed.clone();
        let (integration_key_id, auth_method) = audit_auth_extras(&authed);
        let model_id = selected.model_id.clone();
        let provider_id = selected.provider_id.clone();
        let prompt_tokens = result.prompt_tokens;
        let ip_address = caller.ip.clone();
        let user_agent = caller.user_agent.clone();
        let audit_user_hash = user_hash;
        crate::lifecycle::spawn_tracked(async move {
            let gate = audit_gate(audit_admin.as_ref(), &audit_authed).await;
            if !gate.should_post() {
                return;
            }
            let audit = crate::admin::AuditEvent {
                user_id: audit_authed.user(),
                request_id,
                model_id,
                provider_id,
                prompt_tokens,
                completion_tokens: 0,
                outcome: AuditOutcome::Success,
                duration_ms,
                actor_email: audit_authed.actor_email().map(|s| s.to_string()),
                ip_address,
                user_agent,
                attachment_count: 0,
                attachment_bytes: 0,
                integration_key_id,
                auth_method,
                wire_user_hash: audit_user_hash,
                session_id: None,
                llm_tool_call_count: 0,
                record_metrics: gate.record_metrics,
            };
            if let Err(e) = audit_admin.post_audit(audit).await {
                tracing::error!(error = %e, "embeddings audit post failed");
            }
        });
    }

    request_log::enqueue_embeddings_outcome_request_log(
        admin.clone(),
        &authed,
        &selected,
        request_id,
        AuditOutcome::Success,
        duration_ms,
        Some(result.prompt_tokens),
    );

    let use_base64 = body.encoding_format.as_deref() == Some("base64");

    let response = compat::EmbeddingList::of(
        &result.embeddings,
        &selected.model_id,
        result.prompt_tokens,
        use_base64,
    );

    Ok(crate::content_dlp::with_redaction_notice(
        Json(response).into_response(),
        dlp_redactions,
    ))
}

#[cfg(test)]
#[path = "embeddings_tests.rs"]
mod tests;
