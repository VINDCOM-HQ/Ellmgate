use super::*;

pub(crate) async fn start_stream(
    mut params: StartStreamParams,
    permit: Option<tokio::sync::OwnedSemaphorePermit>,
) -> Result<axum::response::Response> {
    let redactions = params.inbound_redactions;
    let provider = params
        .providers
        .get(&params.selected.provider_id)
        .ok_or_else(|| {
            GatewayError::Refused(gateway_core::service_refusal::PROVIDER_NOT_CONFIGURED)
        })?;

    require_client_tool_support(&params, provider.as_ref()).await?;

    let cred = params
        .admin
        .fetch_model_credential(
            params.authed.tenant(),
            &params.selected.provider_id,
            &params.selected.model_id,
        )
        .await?;

    let output_bound = params.max_tokens.unwrap_or_else(|| {
        crate::integration_budget::DEFAULT_BUDGET_OUTPUT_LIMIT
            .max(params.thinking_budget.unwrap_or(0).saturating_add(1024))
    });
    let request_messages = super::organisation_policy::single_system_prompt(
        params.history.clone(),
        params.organisation_policy.as_deref(),
    );
    let estimated_input = crate::integration_budget::estimate_chat_input(
        &request_messages,
        &params.tools,
        request_messages
            .iter()
            .any(|message| !message.attachments.is_empty()),
    );
    let budget_reservation = crate::integration_budget::reserve(
        &params.admin,
        &params.authed,
        &params.selected,
        estimated_input,
        Some(u64::from(output_bound)),
    )
    .await?;
    params.max_tokens = crate::integration_budget::output_limit_after_reservation(
        params.max_tokens,
        output_bound,
        budget_reservation,
    );

    let evidence_history = params.history.clone();
    let client_tool_policy = ClientToolPolicy::for_request(&params);
    let chat_req = ChatRequest {
        model: params.selected.model_id.clone(),
        messages: request_messages,
        temperature: params.temperature,
        max_tokens: params.max_tokens,
        tools: provider_tools(params.tools, client_tool_policy.as_ref()),
        tool_choice: params.tool_choice.clone(),
        top_p: params.top_p,
        store: params.store,
        reasoning_effort: params.reasoning_effort,
        reasoning_model: params.reasoning_model,
        thinking_budget: params.thinking_budget,
        response_format: params.response_format.clone(),
        stop: params.stop.clone(),
        presence_penalty: params.presence_penalty,
        frequency_penalty: params.frequency_penalty,
        seed: params.seed,
    };

    tracing::debug!(
        request_id = %params.request_id,
        correlation_id = crate::request_correlation::current_request_id().unwrap_or_default(),
        session_id = %params.session_id,
        provider = %params.selected.provider_id,
        model = %params.selected.model_id,
        messages = chat_req.messages.len(),
        attachments = chat_req.attachments().count(),
        "chat: opening provider stream"
    );

    let stream_open_started = Instant::now();
    let MeteredOpen {
        provisional,
        upstream,
    } = match stream_open::open_metered(
        MeterScope {
            admin: &params.admin,
            authed: &params.authed,
            selected: &params.selected,
            session_id: params.session_id,
            request_id: params.request_id,
            persona_name: params.usage_persona.as_deref(),
            trace: params.caller.trace.as_ref(),
        },
        &provider,
        &cred,
        &chat_req,
        budget_reservation,
    )
    .await
    {
        Ok(opened) => opened,
        Err(OpenFailure::Refused(error)) => return Err(error),
        Err(OpenFailure::Provider(e)) => {
            warn!(
                request_id = %params.request_id,
                provider = %params.selected.provider_id,
                model = %params.selected.model_id,
                error = %e,
                error_detail = ?e,
                "chat: provider failed to open stream"
            );
            request_log::enqueue_openai_stream_open_failure_request_log(
                Arc::clone(&params.admin),
                &params.authed,
                &params.selected,
                params.request_id,
                params.request_log_surface,
                stream_open_started.elapsed().as_millis() as u64,
            );
            return Err(map_provider_err(&e));
        }
    };

    let (sse_tx, sse_rx) =
        mpsc::channel::<std::result::Result<Event, Infallible>>(SSE_CHANNEL_CAPACITY);
    let compacted = params.compacted;
    emit_compaction_notice(&sse_tx, params.wire_mode, compacted).await;

    let wire_model = match params.selected.provider_id.as_str() {
        "" => params.selected.model_id.clone(),
        _ => format!(
            "{}/{}",
            params.selected.provider_id, params.selected.model_id
        ),
    };
    let chunk_meta = compat::OpenAiChunkMeta::new(params.request_id, wire_model.clone())
        .including_usage(params.stream_include_usage);
    let responses_sse = (params.wire_mode == WireMode::Responses).then(|| {
        ResponsesStreamState::new(responses_meta(
            params.request_id,
            &wire_model,
            &params.responses_echo,
        ))
    });

    let lifecycle = params.lifecycle.clone();
    lifecycle.spawn(stream_and_persist(StreamCtx {
        reply_persona_name: params.reply_persona_name,
        screened_reasoning: None,
        lifecycle: lifecycle.clone(),
        provisional,
        budget_reservation,
        client_tool_policy,
        upstream: crate::language_policy::clean_assistant_text(
            upstream,
            params.prose_cleanup.clone(),
        ),
        sse_tx: Some(sse_tx),
        buffered_tx: None,
        emit_terminal_sse: true,
        _stream_permit: permit,
        db: params.db,
        kek: params.kek,
        admin: params.admin,
        advisor: params.advisor,
        advisor_entitled: params.advisor_entitled,
        observability_entitled: params.observability_entitled,
        chat_audit_enabled: params.chat_audit_enabled,
        reply_masker: params.reply_masker,
        content_scanner: params.content_scanner.clone(),
        authed: params.authed,
        session_id: params.session_id,
        selected: params.selected,
        user_message_id: params.user_message_id,
        request_id: params.request_id,
        caller: params.caller,
        attachment_count: params.attachment_count,
        attachment_bytes: params.attachment_bytes,
        providers: params.providers,
        user_content: params.user_content,
        is_first_user_turn: params.is_first_user_turn,
        title_model: params.title_model,
        start: stream_open_started,
        wire_mode: params.wire_mode,
        request_log_surface: params.request_log_surface,
        wire_model,
        chunk_meta,
        responses_sse,
        tool_call_count: 0,
        openai_role_sent: false,
        openai_tool_deltas_sent: false,
        content_sse_emitted: false,
        wire_user_hash: params.wire_user_hash.clone(),
        wiki: params.wiki,
        wiki_injected: params.wiki_injected.clone(),
        wiki_retrieval_query: params.wiki_retrieval_query.clone(),
        wiki_retrieval_audit_id: params.wiki_retrieval_audit_id.clone(),
        evidence_files: params.evidence_files.clone(),
        history: evidence_history,
        retry_cred: cred,
        retry_chat_req: chat_req,
        rate_limit_retries_remaining: MAX_RATE_LIMIT_RETRIES,
        transient_retries_remaining: MAX_TRANSIENT_RETRIES,
        prose_cleanup: params.prose_cleanup,
    }));

    let sse_stream = ReceiverStream::new(sse_rx).boxed();
    Ok(with_compaction_notice(
        crate::content_dlp::with_redaction_notice(
            turn_sse_response(sse_stream, params.wire_mode),
            redactions,
        ),
        compacted,
    ))
}

pub(crate) async fn start_buffered_stream(
    params: StartStreamParams,
) -> Result<BufferedChatOutcome> {
    start_step_stream(params, None, true).await
}

pub(crate) async fn start_step_stream(
    mut params: StartStreamParams,
    sse_tx: Option<mpsc::Sender<std::result::Result<Event, Infallible>>>,
    emit_terminal_sse: bool,
) -> Result<BufferedChatOutcome> {
    let provider = params
        .providers
        .get(&params.selected.provider_id)
        .ok_or_else(|| {
            GatewayError::Refused(gateway_core::service_refusal::PROVIDER_NOT_CONFIGURED)
        })?;

    require_client_tool_support(&params, provider.as_ref()).await?;

    let cred = params
        .admin
        .fetch_model_credential(
            params.authed.tenant(),
            &params.selected.provider_id,
            &params.selected.model_id,
        )
        .await?;

    let output_bound = params.max_tokens.unwrap_or_else(|| {
        crate::integration_budget::DEFAULT_BUDGET_OUTPUT_LIMIT
            .max(params.thinking_budget.unwrap_or(0).saturating_add(1024))
    });
    let request_messages = super::organisation_policy::single_system_prompt(
        params.history.clone(),
        params.organisation_policy.as_deref(),
    );
    let estimated_input = crate::integration_budget::estimate_chat_input(
        &request_messages,
        &params.tools,
        request_messages
            .iter()
            .any(|message| !message.attachments.is_empty()),
    );
    let budget_reservation = crate::integration_budget::reserve(
        &params.admin,
        &params.authed,
        &params.selected,
        estimated_input,
        Some(u64::from(output_bound)),
    )
    .await?;
    params.max_tokens = crate::integration_budget::output_limit_after_reservation(
        params.max_tokens,
        output_bound,
        budget_reservation,
    );

    let evidence_history = params.history.clone();
    let client_tool_policy = ClientToolPolicy::for_request(&params);
    let chat_req = ChatRequest {
        model: params.selected.model_id.clone(),
        messages: request_messages,
        temperature: params.temperature,
        max_tokens: params.max_tokens,
        tools: provider_tools(params.tools, client_tool_policy.as_ref()),
        tool_choice: params.tool_choice.clone(),
        top_p: params.top_p,
        store: params.store,
        reasoning_effort: params.reasoning_effort,
        reasoning_model: params.reasoning_model,
        thinking_budget: params.thinking_budget,
        response_format: params.response_format.clone(),
        stop: params.stop.clone(),
        presence_penalty: params.presence_penalty,
        frequency_penalty: params.frequency_penalty,
        seed: params.seed,
    };

    let stream_open_started = Instant::now();
    let MeteredOpen {
        provisional,
        upstream,
    } = match stream_open::open_metered(
        MeterScope {
            admin: &params.admin,
            authed: &params.authed,
            selected: &params.selected,
            session_id: params.session_id,
            request_id: params.request_id,
            persona_name: params.usage_persona.as_deref(),
            trace: params.caller.trace.as_ref(),
        },
        &provider,
        &cred,
        &chat_req,
        budget_reservation,
    )
    .await
    {
        Ok(opened) => opened,
        Err(OpenFailure::Refused(error)) => return Err(error),
        Err(OpenFailure::Provider(error)) => return Err(map_provider_err(&error)),
    };

    let wire_model = match params.selected.provider_id.as_str() {
        "" => params.selected.model_id.clone(),
        _ => format!(
            "{}/{}",
            params.selected.provider_id, params.selected.model_id
        ),
    };

    let (buffered_tx, buffered_rx) = oneshot::channel();
    let responses_sse = (params.wire_mode == WireMode::Responses).then(|| {
        ResponsesStreamState::new(responses_meta(
            params.request_id,
            &wire_model,
            &params.responses_echo,
        ))
    });

    let lifecycle = params.lifecycle.clone();
    lifecycle.spawn(stream_and_persist(StreamCtx {
        reply_persona_name: params.reply_persona_name,
        screened_reasoning: None,
        lifecycle: lifecycle.clone(),
        provisional,
        budget_reservation,
        client_tool_policy,
        upstream: crate::language_policy::clean_assistant_text(
            upstream,
            params.prose_cleanup.clone(),
        ),
        sse_tx,
        buffered_tx: Some(buffered_tx),
        emit_terminal_sse,
        _stream_permit: None,
        db: params.db,
        kek: params.kek,
        admin: params.admin,
        advisor: params.advisor,
        advisor_entitled: params.advisor_entitled,
        observability_entitled: params.observability_entitled,
        chat_audit_enabled: params.chat_audit_enabled,
        reply_masker: params.reply_masker,
        content_scanner: params.content_scanner.clone(),
        authed: params.authed,
        session_id: params.session_id,
        selected: params.selected,
        user_message_id: params.user_message_id,
        request_id: params.request_id,
        caller: params.caller,
        attachment_count: params.attachment_count,
        attachment_bytes: params.attachment_bytes,
        providers: params.providers,
        user_content: params.user_content,
        is_first_user_turn: params.is_first_user_turn,
        title_model: params.title_model,
        start: stream_open_started,
        wire_mode: params.wire_mode,
        request_log_surface: params.request_log_surface,
        wire_model: wire_model.clone(),
        chunk_meta: compat::OpenAiChunkMeta::new(params.request_id, wire_model)
            .including_usage(params.stream_include_usage),
        responses_sse,
        tool_call_count: 0,
        openai_role_sent: false,
        openai_tool_deltas_sent: false,
        content_sse_emitted: false,
        wire_user_hash: params.wire_user_hash.clone(),
        wiki: params.wiki,
        wiki_injected: params.wiki_injected.clone(),
        wiki_retrieval_query: params.wiki_retrieval_query.clone(),
        wiki_retrieval_audit_id: params.wiki_retrieval_audit_id.clone(),
        evidence_files: params.evidence_files.clone(),
        history: evidence_history,
        retry_cred: cred,
        retry_chat_req: chat_req,
        rate_limit_retries_remaining: MAX_RATE_LIMIT_RETRIES,
        transient_retries_remaining: MAX_TRANSIENT_RETRIES,
        prose_cleanup: params.prose_cleanup,
    }));

    buffered_rx
        .await
        .map_err(|_| GatewayError::Internal(anyhow::anyhow!("buffered chat channel closed")))
}

async fn require_client_tool_support(
    params: &StartStreamParams,
    provider: &dyn ChatProvider,
) -> Result<()> {
    if params.authed.is_integration()
        && params.agent_tool_registry.is_none()
        && params.tools.as_ref().is_some_and(|tools| !tools.is_empty())
        && !provider.supports_client_tool_batches()
    {
        super::pre_dispatch_gates::record_client_tool_policy_denial(
            &params.admin,
            &params.authed,
            params.request_id,
            params.session_id,
        )
        .await?;
        return Err(GatewayError::Forbidden(ForbiddenReason::ToolNotAllowed));
    }

    Ok(())
}

fn provider_tools(
    tools: Option<Vec<ToolDefinition>>,
    policy: Option<&ClientToolPolicy>,
) -> Option<Vec<ToolDefinition>> {
    tools.filter(|tools| policy.is_none() || !tools.is_empty())
}

pub(crate) fn turn_usage(
    prompt_tokens: u32,
    completion_tokens: u32,
    reasoning_tokens: Option<u32>,
    cache_read_tokens: Option<u32>,
    cache_write_tokens: Option<u32>,
) -> TurnUsage {
    TurnUsage {
        prompt_tokens,
        completion_tokens,
        reasoning_tokens,
        cache_read_tokens,
        cache_write_tokens,
    }
}

pub(crate) fn should_post_chat_usage(
    assistant_persisted: bool,
    prompt_tokens: u32,
    completion_tokens: u32,
) -> bool {
    prompt_tokens > 0 || completion_tokens > 0 || assistant_persisted
}

fn responses_meta(
    request_id: Uuid,
    wire_model: &str,
    echo: &std::sync::Arc<compat::ResponsesEcho>,
) -> compat::ResponsesSseMeta {
    compat::ResponsesSseMeta::new(
        Uuid::now_v7(),
        request_id,
        wire_model.to_string(),
        std::sync::Arc::clone(echo),
    )
}
