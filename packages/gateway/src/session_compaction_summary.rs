use std::time::Instant;

use futures::StreamExt;
use tracing::{debug, warn};
use uuid::Uuid;

use crate::admin::{AdminClient, AuditOutcome, CompactionModelRef, ModelInfo, UsageRecord};
use crate::auth_context::AuthContext;
use crate::error::{GatewayError, Result};
use crate::providers::{
    ChatEvent, ChatMessage, ChatRequest, MessageRole, ProviderError, ProviderRegistry,
};
use crate::routes::chat::request_log;

use super::{COMPACTION_PROMPT, model_limits};

pub const SUMMARY_MAX_TOKENS: u32 = 4096;
const CHARS_PER_TOKEN: usize = 4;

pub struct SummaryRequest<'a> {
    pub admin: &'a dyn AdminClient,
    pub providers: &'a ProviderRegistry,
    pub authed: &'a AuthContext,
    pub session_id: Uuid,
    pub conversation_model: &'a ModelInfo,
    pub compaction_model: Option<&'a CompactionModelRef>,
    pub catalogue: Option<&'a [crate::admin::ConsoleChatProvider]>,
    pub conversation: &'a [ChatMessage],
    pub content_tokens: u32,
    pub(crate) request_log_surface: request_log::RequestLogSurface,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SummaryOutcome {
    pub text: String,
    pub model: ModelInfo,
    pub prompt_tokens: u32,
    pub completion_tokens: u32,
}

#[derive(Default)]
struct Attempt {
    text: String,
    prompt_tokens: u32,
    completion_tokens: u32,
    reasoning_tokens: u32,
    cache_read_tokens: u32,
    cache_write_tokens: u32,
    reported: bool,
    error: Option<GatewayError>,
    reservation: Option<gateway_core::usage_meter::AuxiliaryReservation>,
}

pub fn estimate_tokens(conversation: &[ChatMessage]) -> u32 {
    estimate_text_tokens(conversation.iter().map(|message| message.content.as_str()))
}

pub(super) fn estimate_text_tokens<'a>(messages: impl Iterator<Item = &'a str>) -> u32 {
    let chars: usize = messages.map(|text| text.chars().count()).sum();
    u32::try_from(chars.div_ceil(CHARS_PER_TOKEN)).unwrap_or(u32::MAX)
}

pub fn summary_fits(context_limit: u32, content_tokens: u32) -> bool {
    let prompt = u32::try_from(COMPACTION_PROMPT.len().div_ceil(CHARS_PER_TOKEN)).unwrap_or(0);
    content_tokens
        .saturating_add(prompt)
        .saturating_add(SUMMARY_MAX_TOKENS)
        <= context_limit
}

pub async fn resolve_configured_model(
    admin: &dyn AdminClient,
    authed: &AuthContext,
    configured: &CompactionModelRef,
) -> Option<ModelInfo> {
    match admin.allowed_models(authed).await {
        Ok(allowed) => {
            let resolved = crate::routes::chat::resolve_model(
                &allowed,
                &configured.model_id,
                Some(&configured.provider_id),
            );
            if resolved.is_none() {
                debug!("compaction model not available to this user; using the conversation model");
            }
            resolved
        }
        Err(error) => {
            warn!(error = %error, "allowed models unavailable; compaction uses the conversation model");
            None
        }
    }
}

pub async fn summary_candidates(request: &SummaryRequest<'_>) -> Vec<ModelInfo> {
    let conversation = request.conversation_model.clone();
    let Some(configured) = request.compaction_model else {
        return vec![conversation];
    };
    let Some(admin_model) =
        resolve_configured_model(request.admin, request.authed, configured).await
    else {
        return vec![conversation];
    };
    if admin_model == conversation {
        return vec![conversation];
    }
    let (context_limit, _) = model_limits(request.catalogue, &admin_model);
    if !summary_fits(context_limit, request.content_tokens) {
        debug!(
            context_limit,
            content_tokens = request.content_tokens,
            "compaction model window too small for this conversation; using the conversation model"
        );
        return vec![conversation];
    }
    vec![admin_model, conversation]
}

pub async fn summarise(request: SummaryRequest<'_>) -> Result<Option<SummaryOutcome>> {
    let candidates = summary_candidates(&request).await;
    let mut failure: Option<GatewayError> = None;
    for model in candidates {
        let started = Instant::now();
        let attempt = run_attempt(&request, &model).await;
        meter(&request, &model, &attempt, started).await?;
        match attempt {
            Ok(done) if done.error.is_some() => {
                failure = done.error;
            }
            Ok(done) if !done.text.trim().is_empty() => {
                return Ok(Some(SummaryOutcome {
                    text: done.text,
                    model,
                    prompt_tokens: done.prompt_tokens,
                    completion_tokens: done.completion_tokens,
                }));
            }
            Ok(_) => {
                warn!(session_id = %request.session_id, model = %model.model_id, "compaction summary empty");
                failure = None;
            }
            Err(error) => {
                warn!(
                    session_id = %request.session_id,
                    model = %model.model_id,
                    overflow = matches!(error, GatewayError::ContextWindowExceeded),
                    error = %error,
                    "compaction summary failed"
                );
                failure = Some(error);
            }
        }
    }
    match failure {
        Some(error) => Err(error),
        None => Ok(None),
    }
}

fn map_provider_error(error: ProviderError, stage: &str) -> GatewayError {
    match error {
        ProviderError::ContextWindowExceeded => GatewayError::ContextWindowExceeded,
        other => GatewayError::Internal(anyhow::anyhow!("compaction {stage}: {other}")),
    }
}

async fn run_attempt(request: &SummaryRequest<'_>, model: &ModelInfo) -> Result<Attempt> {
    let provider = request.providers.get(&model.provider_id).ok_or_else(|| {
        GatewayError::Refused(gateway_core::service_refusal::PROVIDER_NOT_CONFIGURED)
    })?;
    let cred = request
        .admin
        .fetch_model_credential(request.authed.tenant(), &model.provider_id, &model.model_id)
        .await?;

    let messages: Vec<ChatMessage> = std::iter::once(ChatMessage::text(
        MessageRole::System,
        COMPACTION_PROMPT.to_string(),
    ))
    .chain(
        request
            .conversation
            .iter()
            .cloned()
            .map(ChatMessage::without_attachments),
    )
    .collect();

    let req = ChatRequest {
        model: model.model_id.clone(),
        messages,
        temperature: Some(0.2),
        max_tokens: Some(SUMMARY_MAX_TOKENS),
        tools: None,
        tool_choice: None,
        top_p: None,
        store: None,
        reasoning_effort: None,
        reasoning_model: None,
        thinking_budget: None,
        response_format: None,
        stop: None,
        presence_penalty: None,
        frequency_penalty: None,
        seed: None,
    };

    let reservation = gateway_core::usage_meter::reserve_auxiliary_usage(
        request.admin,
        request.authed,
        model,
        Some(request.session_id),
        &req,
    )
    .await?;
    let bounded = gateway_core::provisional_usage::bounded_auxiliary_call(
        request.admin,
        &reservation.provisional,
        async {
            match provider.chat_stream(&cred, req.clone()).await {
                Ok(stream) => Ok(collect_attempt(stream, &req).await),
                Err(error) => Err(error),
            }
        },
    )
    .await;
    let mut attempt = match bounded {
        Some(Ok(attempt)) => attempt,
        Some(Err(error)) => {
            gateway_core::usage_meter::release_unopened_auxiliary_usage(
                request.admin,
                request.authed,
                &reservation,
                &error,
            )
            .await;
            return Err(map_provider_error(error, "provider"));
        }
        None => Attempt {
            prompt_tokens: crate::provisional_usage::ProvisionalUsage::estimated_prompt_tokens(
                &req,
            ),
            error: Some(GatewayError::ProviderTimeout),
            ..Attempt::default()
        },
    };
    attempt.reservation = Some(reservation);
    Ok(attempt)
}

async fn collect_attempt(
    mut stream: std::pin::Pin<
        Box<dyn futures::Stream<Item = std::result::Result<ChatEvent, ProviderError>> + Send>,
    >,
    req: &ChatRequest,
) -> Attempt {
    let mut attempt = Attempt::default();
    while let Some(result) = stream.next().await {
        let event = match result {
            Ok(event) => event,
            Err(error) => {
                attempt.error = Some(map_provider_error(error, "stream"));
                break;
            }
        };
        match event {
            ChatEvent::Delta(chunk) => attempt.text.push_str(&chunk),
            ChatEvent::Usage {
                prompt_tokens,
                completion_tokens,
                reasoning_tokens,
                cache_read_tokens,
                cache_write_tokens,
            } => {
                attempt.prompt_tokens = prompt_tokens;
                attempt.completion_tokens = completion_tokens;
                attempt.reasoning_tokens = reasoning_tokens.unwrap_or(0);
                attempt.cache_read_tokens = cache_read_tokens.unwrap_or(0);
                attempt.cache_write_tokens = cache_write_tokens.unwrap_or(0);
                attempt.reported = true;
            }
            ChatEvent::Done { .. } => break,
            ChatEvent::ToolCall { .. }
            | ChatEvent::ToolCallDelta { .. }
            | ChatEvent::Reasoning { .. }
            | ChatEvent::RateLimit { .. } => {}
        }
    }
    if let Some(estimate) = gateway_core::usage_estimate::estimate_unreported_usage(
        attempt.reported,
        req,
        attempt.text.chars().count(),
    ) {
        attempt.prompt_tokens = estimate.prompt_tokens;
        attempt.completion_tokens = estimate.completion_tokens;
    }
    attempt
}

async fn meter(
    request: &SummaryRequest<'_>,
    model: &ModelInfo,
    attempt: &Result<Attempt>,
    started: Instant,
) -> Result<()> {
    let request_id = Uuid::now_v7();
    let duration_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
    let (outcome, prompt_tokens, completion_tokens) = match attempt {
        Ok(done) => (
            if done.error.is_some() {
                AuditOutcome::Error
            } else {
                AuditOutcome::Success
            },
            done.prompt_tokens,
            done.completion_tokens,
        ),
        Err(_) => (AuditOutcome::Error, 0, 0),
    };
    if let Ok(done) = attempt
        && let Some(reservation) = done.reservation.as_ref()
        && let Err(error) = gateway_core::provisional_usage::finish_provisional(
            request.admin,
            request.authed,
            &reservation.provisional,
            (done.prompt_tokens > 0 || done.completion_tokens > 0 || done.cache_write_tokens > 0)
                .then(|| UsageRecord {
                    tenant_id: request.authed.tenant(),
                    user_id: request.authed.user(),
                    model_id: model.model_id.clone(),
                    provider_id: model.provider_id.clone(),
                    input_tokens: done.prompt_tokens,
                    output_tokens: done.completion_tokens,
                    reasoning_tokens: done.reasoning_tokens,
                    cache_read_tokens: done.cache_read_tokens,
                    cache_write_tokens: done.cache_write_tokens,
                    agent_id: request.authed.integration_agent_id(),
                    session_id: Some(request.session_id.to_string()),
                    request_id: Some(request_id.to_string()),
                    duration_ms: Some(duration_ms),
                    client_id: request.authed.client_id().map(str::to_string),
                    client_type: request.authed.client_type().map(str::to_string),
                    usage_source: request.authed.usage_source().map(str::to_string),
                    persona_name: None,
                    idempotency_key: UsageRecord::new_idempotency_key(),
                    occurred_at: crate::clock::now()
                        - chrono::Duration::milliseconds(
                            started.elapsed().as_millis().min(i64::MAX as u128) as i64,
                        ),
                    measurement_source: if done.reported {
                        crate::admin::UsageMeasurement::Reported
                    } else {
                        crate::admin::UsageMeasurement::Estimated
                    },
                    reservation_id: None,
                }),
        )
        .await
    {
        warn!(error = %error, "compaction usage record failed");
        return Err(error);
    }
    let record = request_log::build_compaction_request_log(
        crate::routes::chat::request_log::RequestLogScope {
            authed: request.authed,
            selected: model,
            request_id,
            surface: request.request_log_surface,
        },
        outcome,
        duration_ms,
        prompt_tokens,
        completion_tokens,
    );
    request_log::record_request_log_now(request.admin, record).await;
    Ok(())
}

#[cfg(test)]
mod accounting_tests {
    use super::*;

    #[tokio::test]
    async fn failed_compaction_keeps_reported_cache_writes() {
        let events = vec![
            Ok(ChatEvent::Usage {
                prompt_tokens: 12,
                completion_tokens: 3,
                reasoning_tokens: None,
                cache_read_tokens: None,
                cache_write_tokens: Some(90),
            }),
            Err(ProviderError::Unavailable),
        ];
        let attempt = collect_attempt(
            Box::pin(futures::stream::iter(events)),
            &ChatRequest::default(),
        )
        .await;
        assert!(attempt.error.is_some());
        assert!(attempt.reported);
        assert_eq!(attempt.prompt_tokens, 12);
        assert_eq!(attempt.cache_write_tokens, 90);
    }

    #[tokio::test]
    async fn failed_compaction_estimates_received_output_without_claiming_reported_usage() {
        let events = vec![
            Ok(ChatEvent::Delta("x".repeat(80))),
            Err(ProviderError::Unavailable),
        ];
        let attempt = collect_attempt(
            Box::pin(futures::stream::iter(events)),
            &ChatRequest::default(),
        )
        .await;
        assert!(attempt.error.is_some());
        assert!(!attempt.reported);
        assert!(attempt.completion_tokens > 0);
    }
}
