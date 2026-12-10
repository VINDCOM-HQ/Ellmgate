use super::*;

pub(super) async fn stream_and_persist(mut ctx: StreamCtx) {
    let mut assistant_buf = String::new();
    let reply_masker = ctx.reply_masker.take();
    let mut tool_calls_buf: Vec<ToolCall> = Vec::new();
    let mut stream_finish_reason = "stop".to_string();
    let mut prompt_tokens = 0u32;
    let mut completion_tokens = 0u32;
    let mut reasoning_tokens = 0u32;
    let mut cache_read_tokens = 0u32;
    let mut cache_write_tokens = 0u32;
    let mut usage_reported = false;
    let mut reasoning_chars = 0usize;
    let mut tool_hold = super::tool_call_hold::ToolCallHold::default();
    let mut tool_indexes: std::collections::HashMap<String, u32> = std::collections::HashMap::new();
    let mut high_risk: Option<crate::advisor::HighRiskTools> = None;
    let mut outcome = AuditOutcome::Success;
    let mut errored = false;
    let mut error_detail: Option<String> = None;
    let mut provider_error: Option<ProviderError> = None;
    let mut context_overflow = false;
    let mut assistant_persist_span: Option<(
        chrono::DateTime<chrono::Utc>,
        chrono::DateTime<chrono::Utc>,
    )> = None;
    let mut title_generate_span: Option<(
        chrono::DateTime<chrono::Utc>,
        chrono::DateTime<chrono::Utc>,
    )> = None;

    if let (Some(state), Some(sse_tx)) = (&ctx.responses_sse, &ctx.sse_tx) {
        for event in state.initial_events() {
            if sse_tx.send(Ok(event)).await.is_err() {
                return;
            }
        }
    }
    let mut egress = match ctx.sse_tx {
        Some(_) => Some(
            ReplyEgress::open(
                ctx.content_scanner.clone(),
                &ctx.authed,
                reply_scan_context(ctx.request_id, ctx.session_id),
                reply_masker.as_ref(),
            )
            .await,
        ),
        None => None,
    };

    let heartbeat = stream_accounting::ProvisionalHeartbeat::start(
        &ctx.lifecycle,
        &ctx.admin,
        &ctx.provisional,
    );
    let mut pump = stream_accounting::UpstreamPump::new(&ctx.lifecycle, ctx.request_id);
    let mut cut_by_shutdown = false;
    loop {
        let result = match pump.next(&mut ctx.upstream).await {
            stream_accounting::UpstreamStep::Item(result) => result,
            stream_accounting::UpstreamStep::Ended => break,
            stream_accounting::UpstreamStep::CutOff => {
                outcome = AuditOutcome::Cancelled;
                cut_by_shutdown = true;
                break;
            }
            stream_accounting::UpstreamStep::Checkpoint => {
                let received = stream_accounting::received_chars(
                    &assistant_buf,
                    &tool_calls_buf,
                    reasoning_chars,
                );
                heartbeat.record(received);
                continue;
            }
        };
        match result {
            Ok(ChatEvent::Delta(chunk)) => {
                if !send_openai_role_if_needed(&mut ctx).await {
                    outcome = AuditOutcome::Cancelled;
                    debug!(request_id = %ctx.request_id, "client disconnected");
                    break;
                }
                assistant_buf.push_str(&chunk);
                if let Some(egress) = egress.as_mut()
                    && let Some(stop) = egress_text(&mut ctx, egress, &chunk).await.stop()
                {
                    outcome = stop;
                    break;
                }
            }
            Ok(ChatEvent::Usage {
                prompt_tokens: p,
                completion_tokens: c,
                reasoning_tokens: r,
                cache_read_tokens: cr,
                cache_write_tokens: cw,
            }) => {
                usage_reported = true;
                prompt_tokens = p;
                completion_tokens = c;
                reasoning_tokens = r.unwrap_or(0);
                cache_read_tokens = cr.unwrap_or(0);
                cache_write_tokens = cw.unwrap_or(0);
                if ctx.wire_mode == WireMode::Native && ctx.emit_terminal_sse {
                    let ev = turn_sse(&TurnEvent::Usage(turn_usage(p, c, r, cr, cw)));
                    if let (Some(sse_tx), Some(ev)) = (&ctx.sse_tx, ev) {
                        let _ = sse_tx.send(Ok(ev)).await;
                    }
                }
            }
            Ok(ChatEvent::ToolCallDelta {
                index,
                id,
                name,
                arguments_delta,
            }) => {
                if !send_openai_role_if_needed(&mut ctx).await {
                    outcome = AuditOutcome::Cancelled;
                    debug!(request_id = %ctx.request_id, "client disconnected");
                    break;
                }
                if ctx.wire_mode == WireMode::OpenAi {
                    ctx.openai_tool_deltas_sent = true;
                }
                if let Some(id) = id.as_ref() {
                    tool_indexes.insert(id.clone(), index);
                }
                let frame = super::tool_call_hold::ToolCallDeltaFrame {
                    index,
                    id,
                    name,
                    arguments_delta,
                };
                let ready = if ctx.advisor_entitled && ctx.wire_mode != WireMode::Native {
                    let tools =
                        resolve_high_risk(ctx.advisor.as_ref(), &ctx.authed, &mut high_risk).await;
                    tool_hold.observe(frame, |tool| tools.contains(tool))
                } else {
                    vec![frame]
                };
                if let Some(stop) = egress_tool_frames(&mut ctx, egress.as_mut(), ready)
                    .await
                    .stop()
                {
                    outcome = stop;
                    break;
                }
            }
            Ok(ChatEvent::ToolCall {
                id,
                name,
                arguments,
            }) => {
                if !send_openai_role_if_needed(&mut ctx).await {
                    outcome = AuditOutcome::Cancelled;
                    debug!(request_id = %ctx.request_id, "client disconnected");
                    break;
                }
                let sse_name = name.clone();
                let reviewed = ctx.advisor_entitled
                    && super::advisor_gate::advisor_reviews(
                        ctx.advisor_entitled,
                        &resolve_high_risk(ctx.advisor.as_ref(), &ctx.authed, &mut high_risk).await,
                        &sse_name,
                    );
                if reviewed
                    && let Err(advisor_err) = ctx
                        .advisor
                        .evaluate(&ctx.authed, &sse_name, &arguments)
                        .await
                {
                    tool_hold.discard(&id, &sse_name);
                    let refusal = super::advisor_gate::advisor_refusal(&advisor_err);
                    if ctx.emit_terminal_sse
                        && let Some(ref sse_tx) = ctx.sse_tx
                    {
                        let meta = ctx.responses_sse.as_ref().map(|state| &state.meta);
                        for event in refusal_sse_events(ctx.wire_mode, meta, &refusal) {
                            if sse_tx.send(Ok(event)).await.is_err() {
                                break;
                            }
                        }
                    }
                    outcome = AuditOutcome::PolicyDenied;
                    break;
                }
                let released = tool_hold.release(&id, &sse_name);
                if let Some(stop) = egress_tool_frames(&mut ctx, egress.as_mut(), released)
                    .await
                    .stop()
                {
                    outcome = stop;
                    break;
                }
                let index = tool_indexes.get(&id).copied();
                let sse_arguments =
                    match egress_tool_call(&mut ctx, egress.as_mut(), index, &arguments).await {
                        Ok(screened) => screened,
                        Err(flow) => {
                            outcome = flow.stop().unwrap_or(AuditOutcome::PolicyDenied);
                            break;
                        }
                    };
                tool_calls_buf.push(ToolCall {
                    id: id.clone(),
                    r#type: "function".to_string(),
                    function: ToolCallFunction {
                        name,
                        arguments: sse_arguments.clone(),
                    },
                });
                if ctx.wire_mode == WireMode::OpenAi && !ctx.openai_tool_deltas_sent {
                    let tool_index = ctx.tool_call_count;
                    ctx.tool_call_count += 1;
                    if let Some(ref sse_tx) = ctx.sse_tx {
                        let ev = compat::openai_sse_tool_call(
                            &ctx.chunk_meta,
                            tool_index,
                            &id,
                            &sse_name,
                            &sse_arguments,
                        );
                        if sse_tx.send(Ok(ev)).await.is_err() {
                            outcome = AuditOutcome::Cancelled;
                            debug!(request_id = %ctx.request_id, "client disconnected");
                            break;
                        }
                    }
                } else if ctx.wire_mode == WireMode::OpenAi {
                    ctx.tool_call_count += 1;
                } else if ctx.wire_mode == WireMode::Responses {
                    ctx.tool_call_count += 1;
                    let events = ctx
                        .responses_sse
                        .as_mut()
                        .map(|state| state.function_done_events(&id, &sse_name, &sse_arguments))
                        .unwrap_or_default();
                    if let Some(ref sse_tx) = ctx.sse_tx {
                        for event in events {
                            if sse_tx.send(Ok(event)).await.is_err() {
                                outcome = AuditOutcome::Cancelled;
                                debug!(request_id = %ctx.request_id, "client disconnected");
                                break;
                            }
                        }
                        if matches!(outcome, AuditOutcome::Cancelled) {
                            break;
                        }
                    }
                } else if ctx.wire_mode == WireMode::Native {
                    let ev = turn_sse(&TurnEvent::ToolCall(ToolCallRequested {
                        id: id.clone(),
                        name: sse_name.clone(),
                        arguments: sse_arguments.clone(),
                    }));
                    if let (Some(sse_tx), Some(ev)) = (&ctx.sse_tx, ev)
                        && sse_tx.send(Ok(ev)).await.is_err()
                    {
                        outcome = AuditOutcome::Cancelled;
                        debug!(request_id = %ctx.request_id, "client disconnected");
                        break;
                    }
                }
            }
            Ok(ChatEvent::RateLimit {
                remaining_tokens,
                limit_tokens,
                reset_tokens_ms,
            }) => {
                if ctx.wire_mode == WireMode::Native
                    && let Some(ref sse_tx) = ctx.sse_tx
                {
                    let ev = turn_sse(&TurnEvent::RateLimit(RateLimitSnapshot {
                        remaining_tokens,
                        limit_tokens,
                        reset_tokens_ms,
                    }));
                    if let Some(ev) = ev {
                        let _ = sse_tx.send(Ok(ev)).await;
                    }
                }
            }
            Ok(ChatEvent::Reasoning { thinking }) => {
                reasoning_chars = reasoning_chars.saturating_add(thinking.chars().count());
                if ctx.wire_mode == WireMode::OpenAi && !send_openai_role_if_needed(&mut ctx).await
                {
                    outcome = AuditOutcome::Cancelled;
                    debug!(request_id = %ctx.request_id, "client disconnected");
                    break;
                }
                if let Some(egress) = egress.as_mut()
                    && let Some(stop) = egress_reasoning(&mut ctx, egress, &thinking).await.stop()
                {
                    outcome = stop;
                    break;
                }
            }
            Ok(ChatEvent::Done { finish_reason: fr }) => {
                stream_finish_reason = fr.clone();
                break;
            }
            Err(e) => {
                if ctx.budget_reservation.is_none()
                    && !usage_reported
                    && reasoning_chars == 0
                    && safe_to_retry_transient_error(
                        &e,
                        &assistant_buf,
                        &tool_calls_buf,
                        ctx.content_sse_emitted,
                        ctx.openai_tool_deltas_sent,
                        ctx.transient_retries_remaining,
                    )
                {
                    ctx.transient_retries_remaining -= 1;
                    let attempt = MAX_TRANSIENT_RETRIES - ctx.transient_retries_remaining;
                    let backoff = transient_retry_backoff(attempt);
                    warn!(
                        request_id = %ctx.request_id,
                        provider = %ctx.selected.provider_id,
                        model = %ctx.selected.model_id,
                        attempt,
                        backoff_ms = backoff.as_millis() as u64,
                        error = %e,
                        "chat: transient network failure mid-stream before any output, retrying"
                    );
                    emit_retry_notice(
                        ctx.sse_tx.as_ref(),
                        ctx.wire_mode,
                        ProviderRetryStage::Waiting,
                    )
                    .await;
                    tokio::time::sleep(backoff).await;
                    let retry_provider = ctx.providers.get(&ctx.selected.provider_id);
                    let retry_result = match retry_provider {
                        Some(provider) => {
                            reopen_upstream_for_retry(
                                provider,
                                ctx.retry_cred.clone(),
                                ctx.retry_chat_req.clone(),
                                crate::trace_context::ChatTraceIds::for_request(
                                    ctx.request_id,
                                    ctx.caller.trace.as_ref(),
                                )
                                .provider_traceparent(),
                            )
                            .await
                        }
                        None => Err(ProviderError::NotConfigured(
                            "provider adapter is not registered",
                        )),
                    };
                    match retry_result {
                        Ok(fresh_upstream) => {
                            ctx.upstream = crate::language_policy::clean_assistant_text(
                                fresh_upstream,
                                ctx.prose_cleanup.clone(),
                            );
                            emit_retry_notice(
                                ctx.sse_tx.as_ref(),
                                ctx.wire_mode,
                                ProviderRetryStage::Reopened,
                            )
                            .await;
                            continue;
                        }
                        Err(reopen_err) => {
                            warn!(
                                request_id = %ctx.request_id,
                                provider = %ctx.selected.provider_id,
                                model = %ctx.selected.model_id,
                                error = %reopen_err,
                                reason = reopen_err.not_configured_reason(),
                                "chat: provider stream reopen failed after transient network failure"
                            );
                            errored = true;
                            outcome = AuditOutcome::Error;
                            error_detail = Some(reopen_err.to_string());
                            emit_provider_failure(
                                ctx.sse_tx.as_ref(),
                                ctx.wire_mode,
                                ctx.responses_sse.as_ref(),
                                &reopen_err,
                            )
                            .await;
                            provider_error = Some(reopen_err);
                            break;
                        }
                    }
                }
                if ctx.budget_reservation.is_none()
                    && !usage_reported
                    && reasoning_chars == 0
                    && safe_to_retry_rate_limit(
                        &e,
                        &assistant_buf,
                        &tool_calls_buf,
                        ctx.content_sse_emitted,
                        ctx.openai_tool_deltas_sent,
                        ctx.rate_limit_retries_remaining,
                        ctx.retry_chat_req.messages.len(),
                    )
                {
                    let retry_after = match &e {
                        ProviderError::RateLimited(retry_after) => *retry_after,
                        _ => None,
                    };
                    ctx.rate_limit_retries_remaining -= 1;
                    let attempt = MAX_RATE_LIMIT_RETRIES - ctx.rate_limit_retries_remaining;
                    let backoff = effective_rate_limit_backoff(attempt, retry_after);
                    warn!(
                        request_id = %ctx.request_id,
                        provider = %ctx.selected.provider_id,
                        model = %ctx.selected.model_id,
                        attempt,
                        backoff_ms = backoff.as_millis() as u64,
                        used_server_retry_after = retry_after.is_some(),
                        "chat: provider rate-limited before any output, retrying"
                    );
                    emit_retry_notice(
                        ctx.sse_tx.as_ref(),
                        ctx.wire_mode,
                        ProviderRetryStage::Waiting,
                    )
                    .await;
                    tokio::time::sleep(backoff).await;
                    let retry_provider = ctx.providers.get(&ctx.selected.provider_id);
                    let retry_result = match retry_provider {
                        Some(provider) => {
                            reopen_upstream_for_retry(
                                provider,
                                ctx.retry_cred.clone(),
                                ctx.retry_chat_req.clone(),
                                crate::trace_context::ChatTraceIds::for_request(
                                    ctx.request_id,
                                    ctx.caller.trace.as_ref(),
                                )
                                .provider_traceparent(),
                            )
                            .await
                        }
                        None => Err(ProviderError::NotConfigured(
                            "provider adapter is not registered",
                        )),
                    };
                    match retry_result {
                        Ok(fresh_upstream) => {
                            ctx.upstream = crate::language_policy::clean_assistant_text(
                                fresh_upstream,
                                ctx.prose_cleanup.clone(),
                            );
                            emit_retry_notice(
                                ctx.sse_tx.as_ref(),
                                ctx.wire_mode,
                                ProviderRetryStage::Reopened,
                            )
                            .await;
                            continue;
                        }
                        Err(reopen_err) => {
                            warn!(
                                request_id = %ctx.request_id,
                                provider = %ctx.selected.provider_id,
                                model = %ctx.selected.model_id,
                                error = %reopen_err,
                                reason = reopen_err.not_configured_reason(),
                                "chat: provider stream reopen failed after rate limit"
                            );
                            errored = true;
                            outcome = AuditOutcome::Error;
                            error_detail = Some(reopen_err.to_string());
                            emit_provider_failure(
                                ctx.sse_tx.as_ref(),
                                ctx.wire_mode,
                                ctx.responses_sse.as_ref(),
                                &reopen_err,
                            )
                            .await;
                            provider_error = Some(reopen_err);
                            break;
                        }
                    }
                }
                if matches!(e, ProviderError::RateLimited(_))
                    && ctx.retry_chat_req.messages.len() >= LARGE_PAYLOAD_RETRY_SKIP_MESSAGE_COUNT
                {
                    warn!(
                        request_id = %ctx.request_id,
                        provider = %ctx.selected.provider_id,
                        model = %ctx.selected.model_id,
                        message_count = ctx.retry_chat_req.messages.len(),
                        "chat: skipping rate-limit retry -- payload too large to usefully resend unchanged"
                    );
                }
                errored = true;
                outcome = AuditOutcome::Error;
                warn!(
                    request_id = %ctx.request_id,
                    provider = %ctx.selected.provider_id,
                    model = %ctx.selected.model_id,
                    error = %e,
                    "chat: provider stream error"
                );
                error_detail = Some(e.to_string());
                if matches!(e, ProviderError::ContextWindowExceeded) {
                    context_overflow = true;
                    emit_context_overflow_error(
                        ctx.sse_tx.as_ref(),
                        ctx.wire_mode,
                        ctx.responses_sse.as_ref(),
                    )
                    .await;
                    break;
                }
                emit_provider_failure(
                    ctx.sse_tx.as_ref(),
                    ctx.wire_mode,
                    ctx.responses_sse.as_ref(),
                    &e,
                )
                .await;
                provider_error = Some(e);
                break;
            }
        }
    }

    if let Some(egress) = egress.as_mut() {
        let delivered = !errored && matches!(outcome, AuditOutcome::Success);
        if delivered && let Some(stop) = end_reasoning(&mut ctx, egress).await.stop() {
            outcome = stop;
        }
        let delivered = delivered && matches!(outcome, AuditOutcome::Success);
        match egress.finish().await {
            EgressStep::Emit(tail) if delivered => {
                if !emit_reply_text(&mut ctx, &tail).await {
                    outcome = AuditOutcome::Cancelled;
                    debug!(request_id = %ctx.request_id, "client disconnected");
                }
            }
            EgressStep::Withheld if delivered => {
                withhold_reply(&mut ctx).await;
                outcome = AuditOutcome::PolicyDenied;
            }
            EgressStep::Emit(_) | EgressStep::Withheld => {}
        }
        if egress.is_withheld() {
            tool_calls_buf.clear();
        }
    }

    let provider_end = chrono::Utc::now();
    let provider_start = provider_end
        - chrono::Duration::milliseconds(
            ctx.start.elapsed().as_millis().min(i64::MAX as u128) as i64
        );
    if tool_hold.withheld_count() > 0 {
        warn!(
            request_id = %ctx.request_id,
            withheld = tool_hold.withheld_count(),
            "chat: high-risk tool call deltas withheld because the advisor never cleared them"
        );
    }

    let received_completion_chars =
        stream_accounting::received_chars(&assistant_buf, &tool_calls_buf, reasoning_chars);
    if let Some(estimate) = super::usage_estimate::estimate_unreported_usage(
        usage_reported,
        &ctx.retry_chat_req,
        received_completion_chars,
    ) {
        warn!(
            request_id = %ctx.request_id,
            provider = %ctx.selected.provider_id,
            model = %ctx.selected.model_id,
            prompt_tokens = estimate.prompt_tokens,
            completion_tokens = estimate.completion_tokens,
            "chat: upstream usage not reported; recording an estimate from request and received output size"
        );
        prompt_tokens = estimate.prompt_tokens;
        completion_tokens = estimate.completion_tokens;
    }

    let assistant_buf = match egress.as_ref() {
        Some(egress) => egress.persisted_text(),
        None => {
            let masked = crate::content_dlp::mask_reply(reply_masker.as_ref(), &assistant_buf);
            screen_buffered_reply(&mut ctx, masked, &mut tool_calls_buf).await
        }
    };
    for report in egress.map(ReplyEgress::into_reports).unwrap_or_default() {
        ctx.lifecycle.spawn(report);
    }

    let mut assistant_persisted = false;
    if !assistant_buf.is_empty() && !errored {
        let persist_start = chrono::Utc::now();
        match persist_message(
            &ctx.db,
            &ctx.authed,
            &ctx.kek,
            crate::routes::chat::NewMessage {
                session_id: ctx.session_id,
                role: MessageRole::Assistant,
                content: &assistant_buf,
                model: &ctx.selected,
                parent_id: ctx.user_message_id,
                tokens_prompt: prompt_tokens as i32,
                tokens_completion: completion_tokens as i32,
                turn_parameters: None,
            },
        )
        .await
        {
            Ok(_) => {
                assistant_persisted = true;
                assistant_persist_span = Some((persist_start, chrono::Utc::now()));
            }
            Err(e) => error!(error = %e, "persist assistant failed"),
        }
    }

    let tally = stream_accounting::UsageTally {
        prompt_tokens,
        completion_tokens,
        reasoning_tokens,
        cache_read_tokens,
        cache_write_tokens,
        usage_reported,
        assistant_persisted,
    };
    let commit = stream_accounting::CommitScope {
        admin: &ctx.admin,
        authed: &ctx.authed,
        selected: &ctx.selected,
        provisional: &ctx.provisional,
        budget_reservation: ctx.budget_reservation,
        session_id: ctx.session_id,
        request_id: ctx.request_id,
        start: ctx.start,
    };
    if !stream_accounting::commit_usage(commit, &tally).await {
        errored = true;
        outcome = AuditOutcome::Error;
        error_detail = Some(ACCOUNTING_FAILURE_MESSAGE.to_string());
        emit_accounting_failure(&mut ctx).await;
    }
    drop(heartbeat);

    if ctx.is_first_user_turn
        && assistant_persisted
        && !cut_by_shutdown
        && let Some(content) = &ctx.user_content
    {
        let title_start = chrono::Utc::now();
        let title_ctx = EnsureTitleCtx {
            db: &ctx.db,
            kek: &ctx.kek,
            admin: &ctx.admin,
            providers: &ctx.providers,
            authed: &ctx.authed,
            session_id: ctx.session_id,
            chat_model: &ctx.selected,
            title_model: ctx.title_model.as_ref(),
        };
        session_title::ensure_after_first_turn(&title_ctx, content).await;
        title_generate_span = Some((title_start, chrono::Utc::now()));
    }

    if !errored && matches!(outcome, AuditOutcome::Success) {
        emit_success_terminal(
            &mut ctx,
            &stream_finish_reason,
            compat::WireUsage {
                prompt_tokens,
                completion_tokens,
                cached_tokens: cache_read_tokens,
                reasoning_tokens,
            },
        )
        .await;
    }

    let duration_ms = ctx.start.elapsed().as_millis() as u64;
    let summary = StreamSummary {
        assistant_text: assistant_persisted.then_some(assistant_buf.as_str()),
        tool_calls: &tool_calls_buf,
        prompt_tokens,
        completion_tokens,
        usage_reported,
        outcome,
        duration_ms,
    };
    enqueue_stream_request_log(&ctx, &summary);
    publish_wiki_evidence(&mut ctx, &summary).await;
    post_stream_audit(&ctx, &summary);

    if let Some(tx) = ctx.buffered_tx.take() {
        let _ = tx.send(BufferedChatOutcome {
            text: assistant_buf,
            tool_calls: tool_calls_buf,
            prompt_tokens,
            completion_tokens,
            cached_tokens: cache_read_tokens,
            reasoning_tokens,
            outcome,
            errored,
            error_detail,
            provider_error: provider_error.map(Arc::new),
            context_overflow,
            wire_model: ctx.wire_model,
            finish_reason: stream_finish_reason,
            text_already_streamed: ctx.content_sse_emitted,
            refusal_class: None,
            policy_hold: None,
        });
    }

    if ctx.observability_entitled {
        emit_chat_trace_spans(
            &ctx.admin,
            &ctx.authed,
            ChatTraceSpans {
                request_id: ctx.request_id,
                session_id: ctx.session_id,
                selected: &ctx.selected,
                attachment_count: ctx.attachment_count,
                outcome,
                prompt_tokens,
                completion_tokens,
                duration_ms,
                assistant_persist_span,
                title_generate_span,
                provider_span: (provider_start, provider_end),
                usage_reported,
                incoming_trace: ctx.caller.trace.as_ref(),
            },
        )
        .await;
    }
}
