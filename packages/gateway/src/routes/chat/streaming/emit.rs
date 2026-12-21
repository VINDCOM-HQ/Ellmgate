use super::*;

pub(super) fn openai_finish_reason(provider_reason: &str) -> &str {
    openai_finish_reason_static(provider_reason)
}

pub(crate) fn turn_finish_reason(provider_reason: &str) -> TurnFinishReason {
    match provider_reason {
        "length" | "max_tokens" => TurnFinishReason::Length,
        "tool_calls" | "tool_use" => TurnFinishReason::ToolCalls,
        "content_filter" => TurnFinishReason::ContentFilter,
        crate::policy_block::POLICY_BLOCKED_FINISH => TurnFinishReason::PolicyBlocked,
        crate::policy_block::POLICY_BLOCK_LIMIT_FINISH => TurnFinishReason::PolicyBlockLimit,
        _ => TurnFinishReason::Stop,
    }
}

pub(crate) fn openai_finish_reason_static(provider_reason: &str) -> &'static str {
    turn_finish_reason(provider_reason).openai_str()
}

pub(super) async fn send_openai_role_if_needed(ctx: &mut StreamCtx) -> bool {
    if ctx.wire_mode != WireMode::OpenAi || ctx.openai_role_sent {
        return true;
    }
    let Some(ref sse_tx) = ctx.sse_tx else {
        ctx.openai_role_sent = true;
        return true;
    };
    let ev = compat::openai_sse_role_assistant(&ctx.chunk_meta);
    if sse_tx.send(Ok(ev)).await.is_err() {
        return false;
    }
    ctx.openai_role_sent = true;
    true
}

pub(super) fn safe_to_retry_rate_limit(
    err: &ProviderError,
    assistant_buf: &str,
    tool_calls_buf: &[ToolCall],
    content_sse_emitted: bool,
    openai_tool_deltas_sent: bool,
    retries_remaining: u32,
    retry_message_count: usize,
) -> bool {
    matches!(err, ProviderError::RateLimited(_))
        && retries_remaining > 0
        && assistant_buf.is_empty()
        && tool_calls_buf.is_empty()
        && !content_sse_emitted
        && !openai_tool_deltas_sent
        && retry_message_count < LARGE_PAYLOAD_RETRY_SKIP_MESSAGE_COUNT
}

pub(super) fn safe_to_retry_transient_error(
    err: &ProviderError,
    assistant_buf: &str,
    tool_calls_buf: &[ToolCall],
    content_sse_emitted: bool,
    openai_tool_deltas_sent: bool,
    retries_remaining: u32,
) -> bool {
    matches!(err, ProviderError::Unavailable | ProviderError::Interrupted)
        && retries_remaining > 0
        && assistant_buf.is_empty()
        && tool_calls_buf.is_empty()
        && !content_sse_emitted
        && !openai_tool_deltas_sent
}

pub(super) async fn reopen_upstream_for_retry(
    provider: Arc<dyn ChatProvider>,
    cred: Credential,
    chat_req: ChatRequest,
    traceparent: String,
) -> std::result::Result<
    BoxStream<'static, std::result::Result<ChatEvent, ProviderError>>,
    ProviderError,
> {
    open_provider_stream(&provider, &cred, chat_req, traceparent).await
}

pub(crate) fn stream_error_message(detail: Option<&str>) -> String {
    match detail {
        Some(detail) if !detail.is_empty() => format!("provider error: {detail}"),
        _ => String::from("provider error"),
    }
}

pub(crate) fn provider_failure_code(err: &ProviderError) -> TurnFailureCode {
    match err {
        ProviderError::BadRequest(_) | ProviderError::Rejected => TurnFailureCode::ProviderRejected,
        ProviderError::Unauthorized => TurnFailureCode::ProviderUnauthorized,
        ProviderError::RateLimited(_) => TurnFailureCode::ProviderRateLimited,
        ProviderError::Unavailable | ProviderError::Interrupted => {
            TurnFailureCode::ProviderUnavailable
        }
        ProviderError::Timeout => TurnFailureCode::ProviderTimeout,
        ProviderError::Upstream(_) | ProviderError::Parse(_) => TurnFailureCode::UpstreamFailed,
        ProviderError::ContextWindowExceeded => TurnFailureCode::ContextLengthExceeded,
        ProviderError::NotConfigured(_) => TurnFailureCode::ProviderNotConfigured,
    }
}

pub(super) fn provider_failure_payload(err: &ProviderError) -> TurnFailed {
    TurnFailed::of(provider_failure_code(err))
}

fn forbidden_failure_code(reason: &ForbiddenReason) -> TurnFailureCode {
    match reason {
        ForbiddenReason::Quota(_) => TurnFailureCode::QuotaExceeded,
        ForbiddenReason::AccountSuspended => TurnFailureCode::AccountSuspended,
        ForbiddenReason::License
        | ForbiddenReason::EnterpriseEditionRequired
        | ForbiddenReason::LicenseFeatureRequired(_) => TurnFailureCode::LicenseRequired,
        ForbiddenReason::ContentPolicy => TurnFailureCode::ContentPolicyBlocked,
        ForbiddenReason::CredentialRequired => TurnFailureCode::ProviderCredentialRequired,
        ForbiddenReason::AttachmentsDisabled => TurnFailureCode::AttachmentRefused,
        ForbiddenReason::MandatoryRetrievalUnavailable => {
            TurnFailureCode::MandatoryRetrievalUnavailable
        }
        ForbiddenReason::McpToolDenied
        | ForbiddenReason::McpDefinitionDrift
        | ForbiddenReason::McpGateRequired
        | ForbiddenReason::WebAccessDenied(_) => TurnFailureCode::ToolDenied,
        ForbiddenReason::ToolNotAllowed => TurnFailureCode::ToolNotAllowed,
        _ => TurnFailureCode::Forbidden,
    }
}

fn service_refusal_code(code: &str) -> TurnFailureCode {
    match code {
        "provider_not_configured" => TurnFailureCode::ProviderNotConfigured,
        "provider_request_rejected" => TurnFailureCode::ProviderRejected,
        gateway_core::content_dlp::DLP_BLOCKED_CODE => TurnFailureCode::DlpBlocked,
        gateway_core::content_dlp::DLP_REPLY_WITHHELD_CODE => TurnFailureCode::DlpReplyWithheld,
        gateway_core::content_dlp::DLP_POLICY_UNAVAILABLE_CODE => {
            TurnFailureCode::ConsoleUnavailable
        }
        gateway_core::advisor::ADVISOR_BLOCKED_CODE => TurnFailureCode::AdvisorBlocked,
        gateway_core::advisor::ADVISOR_UNAVAILABLE_CODE => TurnFailureCode::AdvisorUnavailable,
        crate::mcp::MCP_TOOL_TIMEOUT_CODE => TurnFailureCode::McpToolTimeout,
        code if code == crate::tool_approval::APPROVAL_REQUIRED.code() => {
            TurnFailureCode::ApprovalRequired
        }
        code if crate::routes::chat::model_inputs::MODEL_INPUT_REFUSAL_CODES.contains(&code) => {
            TurnFailureCode::AttachmentRefused
        }
        "attachment_type_not_allowed"
        | crate::routes::chat::ATTACHMENT_LIMIT_EXCEEDED_CODE
        | "attachment_scanner_unavailable"
        | "attachment_scanner_failed"
        | "attachment_infected" => TurnFailureCode::AttachmentRefused,
        _ => TurnFailureCode::TurnFailed,
    }
}

pub(crate) fn gateway_failure_code(error: &GatewayError) -> TurnFailureCode {
    match error {
        GatewayError::ContextWindowExceeded => TurnFailureCode::ContextLengthExceeded,
        GatewayError::ProviderRejected => TurnFailureCode::ProviderRejected,
        GatewayError::ProviderRateLimited(_) => TurnFailureCode::ProviderRateLimited,
        GatewayError::ProviderUnavailable => TurnFailureCode::ProviderUnavailable,
        GatewayError::ProviderTimeout => TurnFailureCode::ProviderTimeout,
        GatewayError::ModelNotAvailable => TurnFailureCode::ModelNotAvailable,
        GatewayError::PromptTooLargeForPolicy => TurnFailureCode::PromptTooLargeForPolicy,
        GatewayError::BudgetExceeded => TurnFailureCode::BudgetExceeded,
        GatewayError::RateLimited => TurnFailureCode::RateLimited,
        GatewayError::McpAuthorizationRequired => TurnFailureCode::McpAuthorizationRequired,
        GatewayError::McpServerUnavailable => TurnFailureCode::McpServerUnavailable,
        GatewayError::AdminConsoleUnavailable => TurnFailureCode::ConsoleUnavailable,
        GatewayError::Unauthenticated | GatewayError::TokenRejected(_) => {
            TurnFailureCode::Unauthorized
        }
        GatewayError::Forbidden(reason) => forbidden_failure_code(reason),
        GatewayError::DeviceRefused(_) => TurnFailureCode::DeviceRefused,
        GatewayError::Refused(refusal) => service_refusal_code(refusal.code()),
        _ => TurnFailureCode::TurnFailed,
    }
}

pub(super) async fn emit_provider_failure(
    sse_tx: Option<&mpsc::Sender<std::result::Result<Event, Infallible>>>,
    wire_mode: WireMode,
    responses_sse: Option<&ResponsesStreamState>,
    err: &ProviderError,
) {
    let Some(sse_tx) = sse_tx else {
        return;
    };
    let payload = provider_failure_payload(err);
    match wire_mode {
        WireMode::Responses => {
            if let Some(state) = responses_sse {
                for event in state.error_events(&payload.message) {
                    let _ = sse_tx.send(Ok(event)).await;
                }
            }
        }
        WireMode::OpenAi => {
            let body = super::super::map_provider_err(err).openai_error_body();
            let _ = sse_tx.send(Ok(compat::openai_stream_error(&body))).await;
        }
        WireMode::Native => emit_native_sse(sse_tx, TurnEvent::Error(payload)).await,
    }
}

pub(super) async fn emit_retry_notice(
    sse_tx: Option<&mpsc::Sender<std::result::Result<Event, Infallible>>>,
    wire_mode: WireMode,
    stage: ProviderRetryStage,
) {
    if wire_mode != WireMode::Native {
        return;
    }
    if let Some(sse_tx) = sse_tx {
        emit_native_sse(sse_tx, TurnEvent::ProviderRetry(ProviderRetried { stage })).await;
    }
}

pub(crate) fn context_overflow_sse_payload() -> TurnFailed {
    TurnFailed::of(TurnFailureCode::ContextLengthExceeded)
}

pub(crate) fn agentic_failure_payload(
    wire_mode: WireMode,
    error: &GatewayError,
) -> Option<TurnFailed> {
    if wire_mode == WireMode::Responses {
        return None;
    }
    Some(TurnFailed::of(gateway_failure_code(error)))
}

pub(crate) fn quota_turn_failure(denial: &crate::quota::QuotaDenial) -> TurnFailed {
    let kind = match denial.kind {
        crate::quota::QuotaLimitKind::Tokens => QuotaLimitKind::Tokens,
        crate::quota::QuotaLimitKind::Cost => QuotaLimitKind::Cost,
    };
    TurnFailed::quota(QuotaLimit {
        name: denial.name.clone(),
        kind,
        blocked_until: denial
            .blocked_until
            .as_deref()
            .and_then(|value| chrono::DateTime::parse_from_rfc3339(value).ok())
            .map(|value| value.with_timezone(&chrono::Utc)),
    })
}

pub(crate) fn quota_exceeded_sse_events(
    wire_mode: WireMode,
    denial: &crate::quota::QuotaDenial,
    responses_meta: &compat::ResponsesSseMeta,
) -> Vec<Event> {
    let code = crate::quota::QUOTA_EXCEEDED_CODE;
    match wire_mode {
        WireMode::Native => turn_sse(&TurnEvent::Error(quota_turn_failure(denial)))
            .into_iter()
            .collect(),
        WireMode::OpenAi => vec![compat::openai_stream_error(&denial.error_body())],
        WireMode::Responses => vec![
            compat::responses_sse_error(responses_meta, code, crate::quota::QUOTA_EXCEEDED_MESSAGE),
            compat::responses_sse_failed(
                responses_meta,
                code,
                crate::quota::QUOTA_EXCEEDED_MESSAGE,
            ),
        ],
    }
}

pub(super) fn agentic_responses_meta(params: &StartStreamParams) -> compat::ResponsesSseMeta {
    compat::ResponsesSseMeta::new(
        Uuid::now_v7(),
        params.request_id,
        params.selected.model_id.clone(),
        params.responses_echo.clone(),
    )
}

pub(super) async fn emit_agentic_failure(
    sse_tx: &mpsc::Sender<std::result::Result<Event, Infallible>>,
    responses_meta: &compat::ResponsesSseMeta,
    wire_mode: WireMode,
    error: &GatewayError,
) {
    if wire_mode == WireMode::OpenAi {
        let body = error.openai_error_body();
        let _ = sse_tx.send(Ok(compat::openai_stream_error(&body))).await;
        return;
    }
    if let GatewayError::Forbidden(ForbiddenReason::Quota(denial)) = error {
        for event in quota_exceeded_sse_events(wire_mode, denial, responses_meta) {
            let _ = sse_tx.send(Ok(event)).await;
        }
        return;
    }
    if let GatewayError::Forbidden(ForbiddenReason::AccountSuspended) = error {
        for event in super::refusal_frames::account_suspended_sse_events(wire_mode, responses_meta)
        {
            let _ = sse_tx.send(Ok(event)).await;
        }
        return;
    }
    if wire_mode == WireMode::Responses && matches!(error, GatewayError::Refused(_)) {
        for event in refusal_sse_events(wire_mode, Some(responses_meta), error) {
            let _ = sse_tx.send(Ok(event)).await;
        }
        return;
    }
    if let Some(payload) = agentic_failure_payload(wire_mode, error) {
        emit_native_sse(sse_tx, TurnEvent::Error(payload)).await;
    }
}

pub(super) async fn emit_context_overflow_error(
    sse_tx: Option<&mpsc::Sender<std::result::Result<Event, Infallible>>>,
    wire_mode: WireMode,
    responses_sse: Option<&ResponsesStreamState>,
) {
    let Some(sse_tx) = sse_tx else {
        return;
    };
    match wire_mode {
        WireMode::Responses => {
            if let Some(state) = responses_sse {
                for event in state.overflow_events() {
                    let _ = sse_tx.send(Ok(event)).await;
                }
            }
        }
        WireMode::OpenAi => {
            let body = GatewayError::ContextWindowExceeded.openai_error_body();
            let _ = sse_tx.send(Ok(compat::openai_stream_error(&body))).await;
        }
        WireMode::Native => {
            emit_native_sse(sse_tx, TurnEvent::Error(context_overflow_sse_payload())).await
        }
    }
}

pub(super) async fn resolve_high_risk(
    advisor: &dyn AdvisorEvaluator,
    authed: &AuthContext,
    cache: &mut Option<crate::advisor::HighRiskTools>,
) -> crate::advisor::HighRiskTools {
    match cache {
        Some(tools) => tools.clone(),
        None => {
            let tools = advisor.high_risk_tools(authed).await;
            *cache = Some(tools.clone());
            tools
        }
    }
}

pub(super) async fn emit_tool_call_deltas(
    ctx: &mut StreamCtx,
    frames: Vec<super::tool_call_hold::ToolCallDeltaFrame>,
) -> bool {
    let Some(sse_tx) = ctx.sse_tx.clone() else {
        return true;
    };
    for frame in frames {
        let events = match ctx.wire_mode {
            WireMode::OpenAi => vec![compat::openai_sse_tool_call_delta(
                &ctx.chunk_meta,
                frame.index,
                frame.id.as_deref(),
                frame.name.as_deref(),
                frame.arguments_delta.as_deref(),
            )],
            WireMode::Responses => ctx
                .responses_sse
                .as_mut()
                .map(|state| {
                    state.function_delta_events(
                        frame.index,
                        frame.id.as_deref(),
                        frame.name.as_deref(),
                        frame.arguments_delta.as_deref(),
                    )
                })
                .unwrap_or_default(),
            WireMode::Native => Vec::new(),
        };
        for event in events {
            if sse_tx.send(Ok(event)).await.is_err() {
                return false;
            }
        }
    }
    true
}

pub(super) async fn emit_accounting_failure(ctx: &mut StreamCtx) {
    let Some(tx) = &ctx.sse_tx else {
        return;
    };
    if ctx.wire_mode == WireMode::Responses {
        if let Some(state) = &ctx.responses_sse {
            for event in state.error_events(ACCOUNTING_FAILURE_MESSAGE) {
                let _ = tx.send(Ok(event)).await;
            }
        }
        return;
    }
    if ctx.wire_mode == WireMode::OpenAi {
        let body = crate::error::openai_error_envelope(
            ACCOUNTING_FAILURE_MESSAGE,
            "server_error",
            None,
            Some(ACCOUNTING_FAILURE_CODE),
        );
        let _ = tx.send(Ok(compat::openai_stream_error(&body))).await;
        return;
    }
    emit_native_sse(
        tx,
        TurnEvent::Error(TurnFailed::of(TurnFailureCode::AccountingUnavailable)),
    )
    .await;
}

pub(super) fn native_finished(
    finish: &str,
    include_id: bool,
    persisted: Option<Uuid>,
) -> TurnFinished {
    let reason = turn_finish_reason(finish);
    let mut finished = TurnFinished::with_reason(reason);
    if include_id
        && matches!(
            reason,
            TurnFinishReason::Stop | TurnFinishReason::Length | TurnFinishReason::ToolCalls
        )
    {
        finished.assistant_message_id = persisted;
    }
    finished
}

pub(super) async fn emit_success_terminal(
    ctx: &mut StreamCtx,
    finish_reason: &str,
    assistant_message_id: Option<Uuid>,
    usage: compat::WireUsage,
) {
    if let Some(ref sse_tx) = ctx.sse_tx
        && ctx.emit_terminal_sse
    {
        match ctx.wire_mode {
            WireMode::Native => {
                emit_native_sse(
                    sse_tx,
                    TurnEvent::Done(native_finished(
                        finish_reason,
                        ctx.caller.include_assistant_message_id,
                        assistant_message_id,
                    )),
                )
                .await;
            }
            WireMode::OpenAi => {
                let finish_reason = if ctx.tool_call_count > 0 {
                    "tool_calls"
                } else {
                    openai_finish_reason(finish_reason)
                };
                for event in compat::openai_terminal_events(&ctx.chunk_meta, finish_reason, &usage)
                {
                    if sse_tx.send(Ok(event)).await.is_err() {
                        return;
                    }
                }
            }
            WireMode::Responses => {
                let events = ctx
                    .responses_sse
                    .as_mut()
                    .map(|state| state.done_events(finish_reason, &usage))
                    .unwrap_or_default();
                for event in events {
                    if sse_tx.send(Ok(event)).await.is_err() {
                        return;
                    }
                }
            }
        }
    }
}

pub(super) struct StreamSummary<'a> {
    pub(super) assistant_text: Option<&'a str>,
    pub(super) tool_calls: &'a [ToolCall],
    pub(super) prompt_tokens: u32,
    pub(super) completion_tokens: u32,
    pub(super) usage_reported: bool,
    pub(super) outcome: AuditOutcome,
    pub(super) duration_ms: u64,
}

pub(super) async fn screen_buffered_reply(
    ctx: &mut StreamCtx,
    text: String,
    tool_calls: &mut Vec<ToolCall>,
) -> String {
    let Some(scanner) = ctx.content_scanner.clone() else {
        return text;
    };
    let scan_context = reply_scan_context(ctx.request_id, ctx.session_id);
    let screened = if text.is_empty() {
        Some(text)
    } else {
        match scanner.process(&ctx.authed, &scan_context, &text).await {
            Ok(outcome) => Some(outcome.text),
            Err(error) => {
                warn!(error = %error, "chat: assistant reply refused by content policy");
                None
            }
        }
    };
    let mut withheld = screened.is_none();
    for call in tool_calls.iter_mut() {
        if withheld || call.function.arguments.is_empty() {
            continue;
        }
        match scanner
            .process(&ctx.authed, &scan_context, &call.function.arguments)
            .await
        {
            Ok(outcome) if arguments_stay_valid(&call.function.arguments, &outcome.text) => {
                call.function.arguments = outcome.text;
            }
            Ok(_) | Err(_) => {
                warn!("chat: tool call arguments in the reply refused by content policy");
                withheld = true;
            }
        }
    }
    match screened {
        Some(text) if !withheld => text,
        _ => {
            tool_calls.clear();
            crate::content_dlp::POLICY_WITHHELD_REPLY.to_string()
        }
    }
}

pub(super) fn enqueue_stream_request_log(ctx: &StreamCtx, summary: &StreamSummary<'_>) {
    if ctx.buffered_tx.is_some() {
        return;
    }
    let request_log_surface = ctx.request_log_surface;
    let (input_tokens, output_tokens) = if summary.usage_reported
        && should_post_chat_usage(
            summary.assistant_text.is_some(),
            summary.prompt_tokens,
            summary.completion_tokens,
        ) {
        super::usage_cost_policy::token_fields_for_safe_request_log(
            &ctx.selected.provider_id,
            request_log_surface,
            summary.prompt_tokens,
            summary.completion_tokens,
        )
    } else {
        (None, None)
    };
    request_log::enqueue_openai_stream_outcome_request_log(
        Arc::clone(&ctx.admin),
        crate::routes::chat::request_log::RequestLogScope {
            authed: &ctx.authed,
            selected: &ctx.selected,
            request_id: ctx.request_id,
            surface: request_log_surface,
        },
        summary.outcome,
        summary.duration_ms,
        (input_tokens, output_tokens),
    );
}

pub(super) async fn publish_wiki_evidence(ctx: &mut StreamCtx, summary: &StreamSummary<'_>) {
    let Some(wiki) = ctx.wiki else {
        return;
    };
    let completed_at = chrono::Utc::now();
    let started_at = completed_at - chrono::Duration::milliseconds(summary.duration_ms as i64);
    wiki.publish_session_evidence(
        &ctx.authed,
        ctx.admin.as_ref(),
        crate::wiki_seam::SessionEvidencePublish {
            session_id: ctx.session_id,
            request_id: ctx.request_id,
            user_content: ctx.user_content.clone(),
            assistant_content: summary.assistant_text.map(str::to_string),
            tool_calls: summary.tool_calls.to_vec(),
            history: ctx.history.clone(),
            model_id: ctx.selected.model_id.clone(),
            provider_id: ctx.selected.provider_id.clone(),
            prompt_tokens: summary.prompt_tokens,
            completion_tokens: summary.completion_tokens,
            duration_ms: summary.duration_ms,
            started_at_ms: started_at.timestamp_millis(),
            completed_at_ms: completed_at.timestamp_millis(),
            injected_wiki: ctx.wiki_injected.clone(),
            retrieval_query: ctx.wiki_retrieval_query.clone(),
            retrieval_audit_id: ctx.wiki_retrieval_audit_id.clone(),
            files: ctx.evidence_files.clone(),
        },
    )
    .await;
}

pub(super) fn post_stream_audit(ctx: &StreamCtx, summary: &StreamSummary<'_>) {
    if !(ctx.chat_audit_enabled || ctx.observability_entitled) {
        return;
    }
    let (integration_key_id, auth_method) = audit_auth_extras(&ctx.authed);
    let llm_tool_call_count = u32::try_from(summary.tool_calls.len()).unwrap_or(u32::MAX);
    let audit = AuditEvent {
        user_id: ctx.authed.user(),
        request_id: ctx.request_id,
        model_id: ctx.selected.model_id.clone(),
        provider_id: ctx.selected.provider_id.clone(),
        prompt_tokens: summary.prompt_tokens,
        completion_tokens: summary.completion_tokens,
        outcome: summary.outcome,
        duration_ms: summary.duration_ms,
        actor_email: (!ctx.authed.is_integration())
            .then(|| ctx.authed.actor_email().map(str::to_string))
            .flatten(),
        ip_address: (!ctx.authed.is_integration())
            .then(|| ctx.caller.ip.clone())
            .flatten(),
        user_agent: (!ctx.authed.is_integration())
            .then(|| ctx.caller.user_agent.clone())
            .flatten(),
        attachment_count: ctx.attachment_count,
        attachment_bytes: ctx.attachment_bytes,
        integration_key_id,
        auth_method,
        wire_user_hash: (!ctx.authed.is_integration())
            .then(|| ctx.wire_user_hash.clone())
            .flatten(),
        session_id: Some(ctx.session_id.to_string()),
        llm_tool_call_count,
        record_metrics: ctx.observability_entitled,
    };
    let audit_admin = ctx.admin.clone();
    ctx.lifecycle.spawn(async move {
        if let Err(e) = audit_admin.post_audit(audit).await {
            tracing::error!(error = %e, "audit post failed");
        }
    });
}
