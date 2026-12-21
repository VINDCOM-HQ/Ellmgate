use std::sync::Arc;
use std::time::Instant;

use axum::Json;
use axum::extract::State;
use axum::http::HeaderMap;
use axum::response::IntoResponse;
use uuid::Uuid;

use crate::admin::AuditOutcome;
use crate::auth_context::AuthContext;
use crate::error::{GatewayError, Result, gateway_response};
use crate::routes::chat::StartStreamParams;
use crate::routes::chat::{
    PrepareChatInput, enforce_active, enforce_license, extract_caller_meta, failover,
    prepare_start_stream_params, provider_capability, request_log, start_buffered_stream,
    start_stream,
};
use crate::routes::compat::{
    ResponsesSseMeta, WireMode, openai_responses_json, parse_responses_body,
};

pub async fn post_responses(
    authed: AuthContext,
    State(deps): State<crate::state::TurnDeps>,
    axum::extract::ConnectInfo(peer): axum::extract::ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    Json(raw_body): Json<serde_json::Value>,
) -> impl IntoResponse {
    gateway_response(
        post_responses_inner(authed, deps, peer, headers, raw_body).await,
        WireMode::Responses.error_family(),
    )
}

async fn post_responses_inner(
    authed: AuthContext,
    deps: crate::state::TurnDeps,
    peer: std::net::SocketAddr,
    headers: HeaderMap,
    raw_body: serde_json::Value,
) -> Result<axum::response::Response> {
    let crate::state::TurnDeps {
        db,
        kek,
        admin,
        providers,
        rate_limiter,
        scanner,
        advisor,
        trusted_proxies,
        stream_limit,
        title_model,
    } = deps;
    let request_id = Uuid::now_v7();
    let response_id = Uuid::now_v7();
    let caller = extract_caller_meta(&headers, peer, &trusted_proxies);
    let (body, wire_opts) = parse_responses_body(&headers, raw_body)?;
    let responses_echo = Arc::new(wire_opts.echo.clone());

    rate_limiter
        .check_chat(authed.tenant(), authed.user())
        .await?;
    enforce_active(&admin, &authed).await?;
    enforce_license(&admin, &authed).await?;

    let prepared = prepare_start_stream_params(PrepareChatInput {
        authed,
        db,
        kek,
        admin,
        providers,
        rate_limiter: rate_limiter.clone(),
        scanner,
        advisor,
        title_model,
        body,
        origin: crate::routes::chat::turn_replay::TurnOrigin::Fresh,
        request_id,
        caller,
        wire_mode: WireMode::Responses,
        stream_include_usage: false,
        capability_surface: if wire_opts.stream {
            provider_capability::GatewayCapabilitySurface::ResponsesStream
        } else {
            provider_capability::GatewayCapabilitySurface::ResponsesNonstream
        },
        request_log_surface: request_log::RequestLogSurface::for_wire(
            WireMode::Responses,
            wire_opts.stream,
        ),
    })
    .await?;
    let mut stream_params = StartStreamParams {
        responses_echo: Arc::clone(&responses_echo),
        ..prepared
    };

    crate::routes::chat::enforce_mcp_tool_allowlist(
        &mut stream_params,
        crate::routes::chat::mcp_allowlists::MCP_ALLOWLIST_SURFACE_RESPONSES,
    )
    .await?;

    let redactions = stream_params.inbound_redactions;
    let compacted = stream_params.compacted;
    let attachments_omitted = stream_params.attachments_omitted;
    let tools_unavailable = stream_params.tools_unavailable;
    if wire_opts.stream {
        let permit = stream_limit
            .0
            .clone()
            .try_acquire_owned()
            .map_err(|_| GatewayError::ServiceUnavailable)?;
        return Ok(crate::routes::chat::turn_files::with_tools_notice(
            crate::routes::chat::with_attachment_notice(
                start_stream(stream_params, Some(permit))
                    .await?
                    .into_response(),
                attachments_omitted,
            ),
            tools_unavailable,
        ));
    }

    let advisor_review = crate::routes::chat::advisor_gate::AdvisorReview::default();
    let stream_params = advisor_review.watch(stream_params);
    let ns_authed = stream_params.authed.clone();
    let ns_admin = stream_params.admin.clone();
    let ns_providers = stream_params.providers.clone();
    let ns_advisor = stream_params.advisor.clone();
    let ns_advisor_entitled = stream_params.advisor_entitled;
    let primary_selected = stream_params.selected.clone();
    let fallback_params_base = stream_params.clone();
    let buffered_started = Instant::now();
    let mut buffered = start_buffered_stream(stream_params).await;
    let mut final_selected = primary_selected.clone();
    let mut failover_used = false;

    if failover::primary_attempt_failed(&buffered) && !advisor_review.refused() {
        let failure_class = failover::classify_primary_failure(&buffered);
        let failover_config = failover::load_failover_config_from_env();
        if let Some((_next, fallback_selected)) =
            failover::decide_openai_nonstream_failover_for_surface(
                failover_config.as_ref(),
                failover::FAILOVER_SURFACE_RESPONSES_NONSTREAM,
                &ns_authed,
                &primary_selected,
                failure_class,
                crate::routes::chat::failover::FailoverDeps {
                    admin: ns_admin.as_ref(),
                    providers: ns_providers.as_ref(),
                    rate_limiter: &rate_limiter,
                },
            )
            .await
        {
            let mut fallback_params = fallback_params_base;
            fallback_params.selected = fallback_selected.clone();
            buffered = start_buffered_stream(fallback_params).await;
            final_selected = fallback_selected;
            failover_used = true;
        }
    }

    let latency_ms = buffered_started.elapsed().as_millis() as u64;
    let log_scope = crate::routes::chat::request_log::RequestLogScope {
        authed: &ns_authed,
        selected: &final_selected,
        request_id,
        surface: request_log::RequestLogSurface::ResponsesNonstream,
    };
    if let Some(refusal) = advisor_review.take_refusal() {
        crate::routes::chat::advisor_gate::enqueue_refusal_request_log(
            ns_admin,
            log_scope,
            &refusal,
            crate::routes::chat::buffered_tokens(&buffered),
            latency_ms,
            Some(failover_used),
        );
        return Err(refusal);
    }
    request_log::enqueue_buffered_outcome_request_log_with_failover(
        ns_admin,
        log_scope,
        &buffered,
        latency_ms,
        Some(failover_used),
    );
    let outcome = buffered?;

    if outcome.context_overflow {
        return Err(GatewayError::ContextWindowExceeded);
    }
    if outcome.errored {
        return Err(crate::routes::chat::buffered_failure(&outcome));
    }
    if matches!(
        outcome.outcome,
        AuditOutcome::Error | AuditOutcome::Cancelled
    ) {
        return Err(GatewayError::Internal(anyhow::anyhow!("request failed")));
    }

    crate::routes::chat::advisor_gate::advise_tool_calls(
        ns_advisor.as_ref(),
        ns_advisor_entitled,
        &ns_authed,
        &outcome.tool_calls,
    )
    .await?;

    let meta = ResponsesSseMeta::new(
        response_id,
        request_id,
        failover::wire_model_label(&final_selected),
        responses_echo,
    );
    let response_body = openai_responses_json(
        &meta,
        &outcome.text,
        &outcome.tool_calls,
        &outcome.finish_reason,
        &outcome.wire_usage(),
    );

    Ok(crate::routes::chat::turn_files::with_tools_notice(
        crate::routes::chat::with_attachment_notice(
            crate::routes::chat::with_compaction_notice(
                crate::content_dlp::with_redaction_notice(
                    Json(response_body).into_response(),
                    redactions,
                ),
                compacted,
            ),
            attachments_omitted,
        ),
        tools_unavailable,
    ))
}
