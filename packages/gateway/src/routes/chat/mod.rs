use std::collections::HashMap;
use std::convert::Infallible;
use std::sync::Arc;
use std::time::Instant;

use crate::routes::sse_frame::Event;
use axum::Json;
use axum::extract::{FromRef as _, Path, State};
use axum::http::HeaderMap;
use axum::response::IntoResponse;
use futures::future::join_all;
use futures::stream::{BoxStream, StreamExt};
use serde::Deserialize;
use tokio::sync::{mpsc, oneshot};
use tokio_stream::wrappers::ReceiverStream;
use tracing::{debug, error, warn};
use uuid::Uuid;

use crate::admin::{
    AdminClient, AttachmentPolicy, AuditEvent, AuditOutcome, MeasurementSource, ModelInfo,
    TraceSpanAttributes, TraceSpanBatch, TraceSpanModelAttributes, TraceSpanRecord,
    TraceSpanStatus, UsageRecord,
};
use crate::advisor::AdvisorEvaluator;
use crate::agent_tool_error::agent_tool_error_message;
use crate::agent_tools::{self, AgentToolRegistry, SharedAgentToolRegistry};
use crate::attachment_hygiene::{AttachmentScanner, strip_image_metadata};
use crate::auth::AuthedUser;
use crate::auth_context::AuthContext;
use crate::crypto::{self, RootKek};
use crate::db::Db;
use crate::error::{BadRequestInfo, ForbiddenReason, GatewayError, Result, gateway_response};
use crate::mcp::{McpRegistry, SharedMcpRegistry};
use crate::providers::{
    Attachment, AttachmentKind, ChatEvent, ChatMessage, ChatProvider, ChatRequest, Credential,
    MessageRole, ProviderError, ProviderRegistry, ReasoningEffort, ToolCall, ToolCallFunction,
    ToolDefinition,
};
use crate::ratelimit::RateLimiter;
use crate::routes::compat::{self, WireMode};
use crate::session_title::{self, EnsureTitleCtx};
use crate::state::TrustedProxies;
use crate::tool_events::{self, PersistToolEventInput, ToolTurnRecord};

#[derive(Debug, Deserialize)]
pub struct ChatCompletionBody {
    pub session_id: Uuid,
    pub model: String,
    #[serde(default)]
    pub provider_id: Option<String>,
    pub messages: Vec<ClientMessage>,
    #[serde(default)]
    pub temperature: Option<f32>,
    #[serde(default)]
    pub max_tokens: Option<u32>,
    #[serde(default)]
    pub persona_id: Option<Uuid>,
    #[serde(default)]
    pub persona_name: Option<String>,
    #[serde(default)]
    pub skill_names: Vec<String>,
    #[serde(default)]
    pub mcp_names: Vec<String>,
    #[serde(default)]
    pub declarative_plugin_names: Vec<String>,
    #[serde(default)]
    pub system_override: Option<String>,
    #[serde(default)]
    pub attachments: Vec<ClientAttachment>,
    #[serde(default)]
    pub tools: Option<Vec<ToolDefinition>>,
    #[serde(default)]
    pub tool_choice: Option<gateway_core::request_options::ToolChoice>,
    #[serde(default)]
    pub top_p: Option<f32>,
    #[serde(default)]
    pub store: Option<bool>,
    #[serde(default)]
    pub reasoning_effort: Option<ReasoningEffort>,
    #[serde(default)]
    pub thinking_budget: Option<u32>,
    #[serde(default)]
    pub response_format: Option<gateway_core::request_options::ResponseFormat>,
    #[serde(default)]
    pub stop: Option<gateway_core::request_options::StopSequences>,
    #[serde(default)]
    pub presence_penalty: Option<f32>,
    #[serde(default)]
    pub frequency_penalty: Option<f32>,
    #[serde(default)]
    pub seed: Option<i64>,
    #[serde(default)]
    pub wire_user: Option<String>,
    #[serde(default)]
    pub tool_preferences: HashMap<String, bool>,
    #[serde(default, skip)]
    pub pending_remote_image_urls: Vec<String>,
    #[serde(default, skip)]
    pub client_compaction: bool,
    #[serde(default, skip)]
    pub client_omitted_attachments: u32,
}

#[derive(Clone, Deserialize)]
pub struct ClientAttachment {
    pub filename: String,
    pub mime_type: String,
    pub data_base64: String,
}

impl std::fmt::Debug for ClientAttachment {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ClientAttachment")
            .field("filename", &"[redacted]")
            .field("mime_type", &self.mime_type)
            .field("base64_len", &self.data_base64.len())
            .finish()
    }
}

#[derive(Debug, Deserialize)]
pub struct ClientMessage {
    #[serde(default)]
    pub reasoning_content: Option<gateway_core::providers::ReasoningHistory>,
    pub role: String,
    #[serde(default)]
    pub content: Option<String>,
    #[serde(default)]
    pub tool_calls: Option<Vec<ToolCall>>,
    #[serde(default)]
    pub tool_call_id: Option<String>,
    #[serde(default)]
    pub attachments: Vec<ClientAttachment>,
    #[serde(default, skip)]
    pub remote_image_urls: Vec<String>,
}

pub(crate) fn audit_auth_extras(auth: &AuthContext) -> (Option<uuid::Uuid>, Option<String>) {
    let method = if auth.is_integration() {
        Some("integration_key".to_string())
    } else {
        Some("oidc".to_string())
    };
    (auth.integration_key_id(), method)
}

pub(crate) fn wire_user_hash(value: Option<&str>) -> Option<String> {
    use sha2::{Digest, Sha256};
    value
        .filter(|s| !s.is_empty())
        .map(|s| format!("{:x}", Sha256::digest(s.as_bytes())))
}

#[derive(Clone, Debug, Default)]
pub(crate) struct CallerMeta {
    pub include_assistant_message_id: bool,
    pub ip: Option<String>,
    pub user_agent: Option<String>,
    pub trace: Option<crate::trace_context::TraceParent>,
}

pub(crate) fn client_ip(
    headers: &HeaderMap,
    peer: Option<std::net::SocketAddr>,
    trusted: &TrustedProxies,
) -> Option<std::net::IpAddr> {
    let peer = peer?;
    let meta = extract_caller_meta(headers, peer, trusted);
    meta.ip.as_deref()?.parse().ok()
}

fn parse_forwarded_hop(hop: &str) -> Option<std::net::IpAddr> {
    let hop = hop.trim();
    if hop.is_empty() {
        return None;
    }
    if let Ok(ip) = hop.parse::<std::net::IpAddr>() {
        return Some(ip);
    }
    hop.parse::<std::net::SocketAddr>()
        .ok()
        .map(|addr| addr.ip())
}

fn forwarded_caller_hop(value: &str, trusted: &TrustedProxies) -> Option<std::net::IpAddr> {
    let mut outermost_trusted = None;
    for hop in value.split(',').rev() {
        let ip = parse_forwarded_hop(hop)?;
        if !trusted.0.iter().any(|net| net.contains(&ip)) {
            return Some(ip);
        }
        outermost_trusted = Some(ip);
    }
    outermost_trusted
}

pub(crate) fn wants_assistant_message_id(headers: &HeaderMap) -> bool {
    headers
        .get_all(axum::http::header::ACCEPT)
        .iter()
        .any(|value| {
            let Ok(value) = value.to_str() else {
                return false;
            };
            let Some((media, parameter)) = value.split_once(';') else {
                return false;
            };
            media.trim().eq_ignore_ascii_case("text/event-stream")
                && parameter
                    .trim()
                    .eq_ignore_ascii_case("assistant-message-id=1")
        })
}

pub(crate) fn extract_caller_meta(
    headers: &HeaderMap,
    peer: std::net::SocketAddr,
    trusted: &TrustedProxies,
) -> CallerMeta {
    let peer_ip = peer.ip();
    let peer_trusted = trusted.0.iter().any(|net| net.contains(&peer_ip));

    let ip = if peer_trusted {
        headers
            .get("x-forwarded-for")
            .and_then(|v| v.to_str().ok())
            .and_then(|value| forwarded_caller_hop(value, trusted))
            .or_else(|| {
                headers
                    .get("x-real-ip")
                    .and_then(|v| v.to_str().ok())
                    .and_then(parse_forwarded_hop)
            })
            .unwrap_or(peer_ip)
            .to_string()
    } else {
        peer_ip.to_string()
    };

    let user_agent = headers
        .get(axum::http::header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.chars().take(512).collect::<String>());

    CallerMeta {
        include_assistant_message_id: wants_assistant_message_id(headers),
        ip: Some(ip),
        user_agent,
        trace: crate::trace_context::TraceParent::from_headers(headers),
    }
}

pub struct TurnPolicyOutcome {
    pub selected: ModelInfo,
}

pub async fn evaluate_turn_policy(
    admin: &Arc<dyn AdminClient>,
    authed: &AuthContext,
    prompt: Option<&str>,
    selected: ModelInfo,
) -> Result<TurnPolicyOutcome> {
    if let Some(text) = prompt {
        let decision = admin.evaluate_policy(authed, text).await?;
        if !decision.allow {
            return Err(GatewayError::Forbidden(ForbiddenReason::ContentPolicy));
        }
    }

    quota_gate::enforce_quota(admin.as_ref(), authed, &selected.model_id).await?;

    Ok(TurnPolicyOutcome { selected })
}

pub(crate) mod advisor_gate;
#[cfg(test)]
mod audit_gate_tests;
#[cfg(test)]
mod bot_turn_tests;
pub(crate) mod ce_guardrails;
#[cfg(test)]
mod chat_source_tests;
#[cfg(test)]
mod exact_cache;
pub(crate) mod failover;
pub(crate) mod key_tool_allowlist;
#[cfg(test)]
mod language_policy_tests;
pub(crate) mod mcp_allowlists;
pub(crate) mod mcp_tool_risk;
pub(crate) mod model_availability;
#[cfg(test)]
mod model_availability_tests;
pub(crate) mod model_inputs;
pub(crate) mod model_reasoning;
pub mod organisation_policy;
pub(crate) mod persona_model;
pub(crate) mod pre_dispatch_log;
pub(crate) mod prepare;
#[cfg(test)]
mod proof_harness;
pub(crate) mod provider_capability;
#[cfg(test)]
mod provider_not_configured_tests;
#[cfg(test)]
mod provider_rejection_tests;
pub(crate) mod quota_gate;
pub(crate) mod recorded_labels;
pub(crate) mod refusal_frames;
pub(crate) mod request_log;
pub(crate) mod request_log_delivery;
pub(crate) mod request_log_surface;
pub(crate) mod resolve_names;
#[doc(hidden)]
pub mod system_context;
pub(crate) mod tool_approvals;
pub(crate) mod tool_call_hold;
pub(crate) mod turn_denial_audit;
pub(crate) mod turn_history;
pub(crate) mod turn_replay;
mod turn_request;
pub use turn_request::turn_body;
pub(crate) mod usage_cost_policy;
pub(crate) use gateway_core::usage_estimate;
pub(crate) use prepare::*;

pub async fn post_chat_completions(
    authed: AuthContext,
    state: State<crate::state::AppState>,
    peer: axum::extract::ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    body: Json<serde_json::Value>,
) -> impl IntoResponse {
    post_chat_on_wire(authed, state, peer, headers, body, ChatWire::OpenAi).await
}

pub async fn post_chat_native(
    authed: AuthContext,
    state: State<crate::state::AppState>,
    peer: axum::extract::ConnectInfo<std::net::SocketAddr>,
    Path(session_id): Path<Uuid>,
    headers: HeaderMap,
    body: Json<serde_json::Value>,
) -> impl IntoResponse {
    post_chat_on_wire(
        authed,
        state,
        peer,
        headers,
        body,
        ChatWire::Native(session_id),
    )
    .await
}

#[derive(Debug, Clone, Copy)]
enum ChatWire {
    OpenAi,
    Native(Uuid),
}

impl ChatWire {
    const fn wire_mode(self) -> compat::WireMode {
        match self {
            Self::Native(_) => compat::WireMode::Native,
            Self::OpenAi => compat::WireMode::OpenAi,
        }
    }
}

async fn post_chat_on_wire(
    authed: AuthContext,
    State(state): State<crate::state::AppState>,
    axum::extract::ConnectInfo(peer): axum::extract::ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    Json(raw_body): Json<serde_json::Value>,
    wire: ChatWire,
) -> axum::response::Response {
    let wire_mode = wire.wire_mode();
    let family = wire_mode.error_family();
    let permit = match state.stream_limit.0.clone().try_acquire_owned() {
        Ok(permit) => permit,
        Err(_) => {
            return gateway_response::<axum::response::Response>(
                Err(GatewayError::ServiceUnavailable),
                family,
            );
        }
    };
    gateway_response(
        post_chat_completions_inner(
            authed,
            crate::state::TurnDeps::from_ref(&state),
            InboundTurn {
                peer,
                headers,
                raw_body,
                wire,
            },
            permit,
        )
        .await,
        family,
    )
}

struct InboundTurn {
    peer: std::net::SocketAddr,
    headers: HeaderMap,
    raw_body: serde_json::Value,
    wire: ChatWire,
}

async fn post_chat_completions_inner(
    authed: AuthContext,
    deps: crate::state::TurnDeps,
    inbound: InboundTurn,
    permit: tokio::sync::OwnedSemaphorePermit,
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
        title_model,
        ..
    } = deps;
    let InboundTurn {
        peer,
        headers,
        raw_body,
        wire,
    } = inbound;
    let request_id = Uuid::now_v7();
    let caller = extract_caller_meta(&headers, peer, &trusted_proxies);
    let (body, wire_mode, wire_opts) = match wire {
        ChatWire::Native(session_id) => (
            compat::parse_native_turn(session_id, raw_body)?,
            compat::WireMode::Native,
            compat::OpenAiChatWireOpts::default(),
        ),
        ChatWire::OpenAi => compat::parse_chat_body(compat::WireMode::OpenAi, &headers, raw_body)?,
    };

    rate_limiter
        .check_chat(authed.tenant(), authed.user())
        .await?;

    enforce_active(&admin, &authed).await?;
    enforce_license(&admin, &authed).await?;

    let mut stream_params = prepare_start_stream_params(PrepareChatInput {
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
        origin: turn_replay::TurnOrigin::Fresh,
        request_id,
        caller,
        wire_mode,
        stream_include_usage: wire_opts.stream_include_usage,
        capability_surface: if wire_opts.stream {
            provider_capability::GatewayCapabilitySurface::ChatCompletionsStream
        } else {
            provider_capability::GatewayCapabilitySurface::ChatCompletionsNonstream
        },
        request_log_surface: request_log::RequestLogSurface::for_wire(wire_mode, wire_opts.stream),
    })
    .await?;

    if wire_mode == WireMode::OpenAi && !wire_opts.stream {
        enforce_mcp_tool_allowlist(
            &mut stream_params,
            mcp_allowlists::MCP_ALLOWLIST_SURFACE_CHAT_NONSTREAM,
        )
        .await?;
        enforce_ce_guardrail_chat_nonstream(&stream_params)?;
    } else {
        enforce_mcp_tool_allowlist(
            &mut stream_params,
            mcp_allowlists::MCP_ALLOWLIST_SURFACE_CHAT_STREAM,
        )
        .await?;
    }

    let attachments_omitted = stream_params.attachments_omitted;
    let tools_unavailable = stream_params.tools_unavailable;
    if stream_params.agent_tool_registry.is_some() {
        let advisor_review = advisor_gate::AdvisorReview::default();
        let buffered_reply = wire_mode == WireMode::OpenAi && !wire_opts.stream;
        let stream_params = if buffered_reply {
            advisor_review.watch(stream_params)
        } else {
            stream_params
        };
        let response = run_agentic_response(
            stream_params,
            wire_mode,
            wire_opts.stream,
            wire_opts.stream_include_usage,
            Some(permit),
        )
        .await?;
        if let Some(refusal) = advisor_review.take_refusal() {
            return Err(refusal);
        }
        return Ok(turn_files::with_tools_notice(
            with_attachment_notice(response.into_response(), attachments_omitted),
            tools_unavailable,
        ));
    }

    if wire_mode == WireMode::OpenAi && !wire_opts.stream {
        let advisor_review = advisor_gate::AdvisorReview::default();
        let stream_params = advisor_review.watch(stream_params);
        let ns_advisor = stream_params.advisor.clone();
        let ns_advisor_entitled = stream_params.advisor_entitled;
        let ns_compacted = stream_params.compacted;
        let ns_authed = stream_params.authed.clone();
        let ns_admin = stream_params.admin.clone();
        let ns_providers = stream_params.providers.clone();
        let primary_selected = stream_params.selected.clone();
        let fallback_params_base = stream_params.clone();
        let _stream_permit = permit;
        let buffered_started = Instant::now();
        let mut buffered = start_buffered_stream(stream_params).await;
        let mut final_selected = primary_selected.clone();
        let mut failover_used = false;

        if failover::primary_attempt_failed(&buffered) && !advisor_review.refused() {
            let failure_class = failover::classify_primary_failure(&buffered);
            let failover_config = failover::load_failover_config_from_env();
            if let Some((_next, fallback_selected)) = failover::decide_openai_nonstream_failover(
                failover_config.as_ref(),
                &ns_authed,
                &primary_selected,
                failure_class,
                ns_admin.as_ref(),
                ns_providers.as_ref(),
                &rate_limiter,
            )
            .await
            {
                let mut fallback_params = fallback_params_base;
                fallback_params.selected = fallback_selected.clone();
                fallback_params.history = crate::wiki_seam::strip_enterprise_wiki_context_messages(
                    fallback_params.history,
                );
                fallback_params.wiki_injected = Vec::new();
                fallback_params.wiki_retrieval_query = None;
                fallback_params.wiki_retrieval_audit_id = None;
                let fallback_fetch = match fallback_params.wiki {
                    Some(wiki) => {
                        wiki.fetch_context(crate::wiki_seam::WikiContextQuery {
                            participation: fallback_params.wiki_participation,
                            authed: &fallback_params.authed,
                            admin: fallback_params.admin.as_ref(),
                            session_id: fallback_params.session_id,
                            request_id: fallback_params.request_id,
                            query: fallback_params.user_content.as_deref().unwrap_or_default(),
                            model_id: Some(fallback_selected.model_id.as_str()),
                        })
                        .await
                    }
                    None => None,
                };
                if let Some(fetched) = fallback_fetch {
                    fallback_params.wiki_injected = fetched.sections;
                    fallback_params.wiki_retrieval_query = Some(fetched.query);
                    fallback_params.wiki_retrieval_audit_id = fetched.audit_id;
                    fallback_params
                        .history
                        .insert(0, ChatMessage::text(MessageRole::System, fetched.block));
                }
                buffered = start_buffered_stream(fallback_params).await;
                final_selected = fallback_selected;
                failover_used = true;
            }
        }

        let latency_ms = buffered_started.elapsed().as_millis() as u64;
        let wire_model = failover::wire_model_label(&final_selected);
        let log_scope = request_log::RequestLogScope {
            authed: &ns_authed,
            selected: &final_selected,
            request_id,
            surface: request_log::RequestLogSurface::ChatNonstream,
        };
        if let Some(refusal) = advisor_review.take_refusal() {
            advisor_gate::enqueue_refusal_request_log(
                ns_admin.clone(),
                log_scope,
                &refusal,
                buffered_tokens(&buffered),
                latency_ms,
                Some(failover_used),
            );
            return Err(refusal);
        }
        request_log::enqueue_buffered_outcome_request_log_with_failover(
            ns_admin.clone(),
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
            return Err(buffered_failure(&outcome));
        }
        if matches!(
            outcome.outcome,
            AuditOutcome::Error | AuditOutcome::Cancelled
        ) {
            return Err(GatewayError::Internal(anyhow::anyhow!("request failed")));
        }
        advisor_gate::advise_tool_calls(
            ns_advisor.as_ref(),
            ns_advisor_entitled,
            &ns_authed,
            &outcome.tool_calls,
        )
        .await?;
        let meta = compat::OpenAiChunkMeta::new(request_id, wire_model);
        let finish_reason = if !outcome.tool_calls.is_empty() {
            "tool_calls"
        } else {
            openai_finish_reason_static(&outcome.finish_reason)
        };
        let json = compat::openai_chat_completion(
            &meta,
            &outcome.text,
            outcome.reasoning.as_ref().map(|value| value.as_str()),
            &outcome.tool_calls,
            &outcome.wire_usage(),
            finish_reason,
        );
        return Ok(turn_files::with_tools_notice(
            with_attachment_notice(
                with_compaction_notice(Json(json).into_response(), ns_compacted),
                attachments_omitted,
            ),
            tools_unavailable,
        ));
    }

    Ok(turn_files::with_tools_notice(
        with_attachment_notice(
            start_stream(stream_params, Some(permit))
                .await?
                .into_response(),
            attachments_omitted,
        ),
        tools_unavailable,
    ))
}

#[derive(Clone)]
pub(crate) struct StartStreamParams {
    pub reply_persona_name: Option<String>,
    pub authed: AuthContext,
    pub db: Db,
    pub kek: Arc<RootKek>,
    pub admin: Arc<dyn AdminClient>,
    pub providers: Arc<ProviderRegistry>,
    pub advisor: Arc<dyn AdvisorEvaluator>,
    pub advisor_entitled: bool,
    pub observability_entitled: bool,
    pub chat_audit_enabled: bool,
    pub reply_masker: Option<Arc<dyn crate::content_dlp::ReplyMasker>>,
    pub inbound_redactions: usize,
    pub content_scanner: Option<Arc<dyn crate::content_dlp::ContentScanner>>,
    pub session_id: Uuid,
    pub selected: ModelInfo,
    pub history: Vec<ChatMessage>,
    pub temperature: Option<f32>,
    pub max_tokens: Option<u32>,
    pub user_message_id: Option<Uuid>,
    pub request_id: Uuid,
    pub caller: CallerMeta,
    pub usage_persona: Option<String>,
    pub attachment_count: u32,
    pub attachment_bytes: u64,
    pub attachments_omitted: u32,
    pub tools_unavailable: bool,
    pub tools: Option<Vec<ToolDefinition>>,
    pub tool_choice: Option<gateway_core::request_options::ToolChoice>,
    pub top_p: Option<f32>,
    pub store: Option<bool>,
    pub reasoning_effort: Option<ReasoningEffort>,
    pub reasoning_model: Option<bool>,
    pub thinking_budget: Option<u32>,
    pub user_content: Option<String>,
    pub is_first_user_turn: bool,
    pub title_model: Option<ModelInfo>,
    pub wire_mode: WireMode,
    pub stream_include_usage: bool,
    pub responses_echo: Arc<compat::ResponsesEcho>,
    pub request_log_surface: request_log::RequestLogSurface,
    pub response_format: Option<gateway_core::request_options::ResponseFormat>,
    pub stop: Option<gateway_core::request_options::StopSequences>,
    pub presence_penalty: Option<f32>,
    pub frequency_penalty: Option<f32>,
    pub seed: Option<i64>,
    pub wire_user_hash: Option<String>,
    pub agent_tool_registry: Option<SharedAgentToolRegistry>,
    pub wiki: Option<&'static dyn crate::wiki_seam::WikiExtension>,
    pub wiki_participation: crate::wiki_seam::WikiParticipation,
    pub wiki_injected: Vec<crate::wiki_seam::WikiInjectMeta>,
    pub wiki_retrieval_query: Option<String>,
    pub wiki_retrieval_audit_id: Option<String>,
    pub evidence_files: Vec<crate::wiki_seam::EvidenceFileRef>,
    pub prose_cleanup: Option<Arc<crate::language_policy::CleanupRules>>,
    pub organisation_policy: Option<String>,
    pub compacted: bool,
    pub lifecycle: crate::lifecycle::Lifecycle,
}

#[derive(Clone, Debug)]
pub(crate) struct BufferedChatOutcome {
    pub assistant_message_id: Option<Uuid>,
    pub reasoning: Option<gateway_core::providers::ReasoningHistory>,
    pub text: String,
    pub tool_calls: Vec<ToolCall>,
    pub prompt_tokens: u32,
    pub completion_tokens: u32,
    pub cached_tokens: u32,
    pub reasoning_tokens: u32,
    pub outcome: AuditOutcome,
    pub errored: bool,
    pub error_detail: Option<String>,
    pub provider_error: Option<Arc<ProviderError>>,
    pub context_overflow: bool,
    pub wire_model: String,
    pub finish_reason: String,
    pub text_already_streamed: bool,
    pub refusal_class: Option<String>,
    pub policy_hold: Option<ellmgate_gateway_api::sessions::PolicyHold>,
}

impl BufferedChatOutcome {
    pub(crate) fn wire_usage(&self) -> compat::WireUsage {
        compat::WireUsage {
            prompt_tokens: self.prompt_tokens,
            completion_tokens: self.completion_tokens,
            cached_tokens: self.cached_tokens,
            reasoning_tokens: self.reasoning_tokens,
        }
    }
}

mod streaming;
pub(crate) use streaming::*;

#[cfg(feature = "testing")]
pub mod testing {
    use std::sync::Arc;

    use uuid::Uuid;

    use crate::providers::{ChatProvider, ChatRequest, Credential, ProviderError};

    #[derive(Clone, Copy)]
    pub struct ProviderOpen<'a> {
        pub provider: &'a Arc<dyn ChatProvider>,
        pub cred: &'a Credential,
        pub chat_req: &'a ChatRequest,
        pub request_id: Uuid,
        pub provider_id: &'a str,
        pub model_id: &'a str,
    }

    pub async fn open_provider_stream(
        target: ProviderOpen<'_>,
    ) -> (Result<(), ProviderError>, bool) {
        super::streaming::open_provider_stream_for_testing(target).await
    }
}
pub(crate) mod persist;
pub(crate) use persist::*;
mod attachments;
pub(crate) use attachments::*;
pub(crate) mod turn_files;
pub(crate) use turn_files::with_attachment_notice;
mod pre_dispatch_gates;
pub(crate) use pre_dispatch_gates::*;
mod task_tool_args;
use task_tool_args::*;
mod turn_gates;
pub(crate) use turn_gates::*;

fn parse_role(raw: &str) -> Result<MessageRole> {
    match raw {
        "system" => Ok(MessageRole::System),
        "developer" => Ok(MessageRole::System),
        "assistant" => Ok(MessageRole::Assistant),
        "user" => Ok(MessageRole::User),
        "tool" => Ok(MessageRole::Tool),
        other => Err(GatewayError::BadRequest(
            format!("invalid message role: {other}").into(),
        )),
    }
}

pub(crate) fn resolve_model(
    allowed: &[ModelInfo],
    model: &str,
    provider_id: Option<&str>,
) -> Option<ModelInfo> {
    warn_on_duplicate_model_id(allowed, model);

    match provider_id {
        Some(pid) => allowed
            .iter()
            .find(|m| m.model_id == model && m.provider_id == pid)
            .cloned(),
        None => allowed
            .iter()
            .filter(|m| m.model_id == model)
            .min_by(|a, b| a.provider_id.cmp(&b.provider_id))
            .cloned(),
    }
}

fn warn_on_duplicate_model_id(allowed: &[ModelInfo], model: &str) {
    let count = allowed.iter().filter(|m| m.model_id == model).count();
    if count > 1 {
        warn!(
            audit = true,
            event = "allowed_models_duplicate_model_id",
            model_id = %model,
            count,
            "allowlist contains multiple providers exposing the same model_id; \
             resolution is deterministic but clients should send provider_id"
        );
    }
}

pub(crate) const ACCOUNTING_UNAVAILABLE: gateway_core::service_refusal::ServiceRefusal =
    gateway_core::service_refusal::ServiceRefusal::new(
        axum::http::StatusCode::SERVICE_UNAVAILABLE,
        streaming::ACCOUNTING_FAILURE_CODE,
        "Usage for this request could not be recorded, so the reply was withheld. Try again shortly.",
    );

pub(crate) fn buffered_tokens(buffered: &Result<BufferedChatOutcome>) -> (u32, u32) {
    buffered
        .as_ref()
        .map(|outcome| (outcome.prompt_tokens, outcome.completion_tokens))
        .unwrap_or_default()
}

pub(crate) fn buffered_failure(outcome: &BufferedChatOutcome) -> GatewayError {
    match outcome.provider_error.as_deref() {
        Some(error) => map_provider_err(error),
        None if outcome.error_detail.as_deref() == Some(streaming::ACCOUNTING_FAILURE_MESSAGE) => {
            GatewayError::Refused(ACCOUNTING_UNAVAILABLE)
        }
        None if outcome.refusal_class.as_deref()
            == Some(gateway_core::error::TOOL_NOT_ALLOWED_CODE) =>
        {
            GatewayError::Forbidden(ForbiddenReason::ToolNotAllowed)
        }
        None => GatewayError::Internal(anyhow::anyhow!(
            "{}",
            stream_error_message(outcome.error_detail.as_deref())
        )),
    }
}

pub(crate) fn map_provider_err(e: &ProviderError) -> GatewayError {
    match e {
        ProviderError::Unauthorized => GatewayError::ProviderRejected,
        ProviderError::BadRequest(m) => GatewayError::BadRequest(m.clone().into()),
        ProviderError::Rejected => {
            GatewayError::Refused(gateway_core::service_refusal::PROVIDER_REQUEST_REJECTED)
        }
        ProviderError::RateLimited(retry_after) => GatewayError::ProviderRateLimited(*retry_after),
        ProviderError::Unavailable | ProviderError::Interrupted => {
            GatewayError::ProviderUnavailable
        }
        ProviderError::Timeout => GatewayError::ProviderTimeout,
        ProviderError::Upstream(m) => GatewayError::Internal(anyhow::anyhow!("provider: {m}")),
        ProviderError::Parse(err) => GatewayError::Internal(anyhow::anyhow!("{err:#}")),
        ProviderError::ContextWindowExceeded => GatewayError::ContextWindowExceeded,
        ProviderError::NotConfigured(_) => {
            GatewayError::Refused(gateway_core::service_refusal::PROVIDER_NOT_CONFIGURED)
        }
    }
}

mod handlers;
pub(crate) use handlers::*;

#[cfg(test)]
mod tests;

#[cfg(test)]
#[path = "buffered_failure_tests.rs"]
mod buffered_failure_tests;

#[derive(sqlx::FromRow)]
pub(crate) struct HistoryRow {
    id: Uuid,
    role: String,
    content_ct: Vec<u8>,
    content_nonce: Vec<u8>,
}

impl HistoryRow {
    pub(crate) const fn id(&self) -> Uuid {
        self.id
    }
}

#[cfg(test)]
mod wire_separation_tests;
