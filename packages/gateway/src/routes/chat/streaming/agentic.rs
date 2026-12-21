use super::*;

type SseSender = mpsc::Sender<std::result::Result<Event, Infallible>>;

#[derive(Clone, Copy)]
pub(super) struct ToolEventSink<'a> {
    native: Option<&'a SseSender>,
    streaming: bool,
    screen: Option<&'a ReplyScreenScope>,
}

impl<'a> ToolEventSink<'a> {
    pub(super) fn for_wire(sse_tx: Option<&'a SseSender>, wire_mode: WireMode) -> Self {
        Self {
            native: sse_tx.filter(|_| wire_mode == WireMode::Native),
            streaming: sse_tx.is_some(),
            screen: None,
        }
    }

    pub(super) fn screened(self, screen: &'a ReplyScreenScope) -> Self {
        Self {
            screen: Some(screen),
            ..self
        }
    }

    async fn emit(&self, event: TurnEvent) {
        if let Some(tx) = self.native {
            emit_native_sse(tx, event).await;
        }
    }
}

struct NativeApprovalChannel<'a> {
    native: Option<&'a SseSender>,
}

#[async_trait::async_trait]
impl crate::tool_approval::gate::ApprovalChannel for NativeApprovalChannel<'_> {
    async fn emit(&self, event: TurnEvent) {
        if let Some(tx) = self.native {
            emit_native_sse(tx, event).await;
        }
    }

    fn closed(&self) -> bool {
        self.native.is_none_or(|tx| tx.is_closed())
    }
}

pub(super) async fn execute_agentic_tool_batch(
    registry: &Arc<AgentToolRegistry>,
    tool_calls: &[ToolCall],
    sink: ToolEventSink<'_>,
) -> Vec<ToolTurnRecord> {
    if tool_calls.is_empty() {
        return Vec::new();
    }
    if tool_calls.len() == 1 {
        return vec![execute_tool_call_with_subagent_events(registry, &tool_calls[0], sink).await];
    }
    let native = sink.native.cloned();
    let streaming = sink.streaming;
    let screen = sink.screen.cloned();
    let futures = tool_calls.iter().map(|tc| {
        let registry = Arc::clone(registry);
        let tc = tc.clone();
        let native = native.clone();
        let screen = screen.clone();
        async move {
            let sink = ToolEventSink {
                native: native.as_ref(),
                streaming,
                screen: screen.as_ref(),
            };
            execute_tool_call_with_subagent_events(&registry, &tc, sink).await
        }
    });
    join_all(futures).await
}

async fn run_task_tool(
    registry: &Arc<AgentToolRegistry>,
    tc: &ToolCall,
    args: TaskToolArgs,
    sink: ToolEventSink<'_>,
) -> ToolTurnRecord {
    sink.emit(TurnEvent::SubagentStart(SubagentStarted {
        id: tc.id.clone(),
        subagent_type: args.subagent_type.clone(),
        description: args.description.clone(),
        prompt: args.prompt.clone(),
    }))
    .await;
    let (delta_tx, delta_rx) = mpsc::unbounded_channel::<String>();
    let forward = tokio::spawn(forward_subagent_deltas(
        delta_rx,
        sink.native.cloned(),
        tc.id.clone(),
        sink.screen.cloned(),
    ));
    let channel = sink
        .native
        .map(|tx| NativeApprovalChannel { native: Some(tx) });
    let result = registry
        .call_task_tool_streaming(
            &tc.function.arguments,
            delta_tx,
            channel
                .as_ref()
                .map(|channel| channel as &dyn crate::tool_approval::gate::ApprovalChannel),
        )
        .await;
    let _ = forward.await;
    let approval_required = result
        .as_ref()
        .err()
        .is_some_and(crate::tool_approval::requires_approval);
    let policy_block = result
        .as_ref()
        .err()
        .and_then(crate::tool_policy::policy_refusal_of)
        .cloned();
    let (content, status) = match result {
        Ok(text) => {
            sink.emit(TurnEvent::SubagentDone(SubagentDone {
                id: tc.id.clone(),
                status: ToolRunStatus::Done,
            }))
            .await;
            (text, "done")
        }
        Err(error) => {
            let message = agent_tool_error_message(&error);
            sink.emit(TurnEvent::SubagentError(SubagentFailed::of(
                tc.id.clone(),
                crate::agent_tool_error::subagent_failure_code(&error),
            )))
            .await;
            (format!("Tool failed: {message}"), "error")
        }
    };
    ToolTurnRecord {
        tool_name: tc.function.name.clone(),
        tool_call_id: tc.id.clone(),
        subagent_type: Some(args.subagent_type.clone()),
        description: Some(args.description.clone()),
        prompt: Some(args.prompt.clone()),
        arguments: tc.function.arguments.clone(),
        content,
        status: status.to_string(),
        is_mcp: false,
        mcp_transport_failure: None,
        approval_required,
        policy_block,
    }
}

pub(super) async fn execute_tool_call_with_subagent_events(
    registry: &Arc<AgentToolRegistry>,
    tc: &ToolCall,
    sink: ToolEventSink<'_>,
) -> ToolTurnRecord {
    let task_args = if tc.function.name == "task" {
        parse_task_tool_args(&tc.function.arguments)
    } else {
        None
    };

    if tc.function.name == "task" && sink.streaming {
        let Some(args) = task_args else {
            let message = task_tool_parse_error_message(&tc.function.arguments);
            sink.emit(TurnEvent::SubagentError(SubagentFailed::invalid_arguments(
                tc.id.clone(),
                task_tool_missing_fields(&tc.function.arguments),
            )))
            .await;
            return task_tool_error_record(tc, message, None, None, None);
        };
        return run_task_tool(registry, tc, args, sink).await;
    }

    if tc.function.name == "task" {
        return task_tool_error_record(
            tc,
            "Sub-agent task requires a streaming chat session".to_string(),
            task_args.as_ref().map(|a| a.subagent_type.clone()),
            task_args.as_ref().map(|a| a.description.clone()),
            task_args.as_ref().map(|a| a.prompt.clone()),
        );
    }

    sink.emit(TurnEvent::ToolStart(ToolStarted {
        id: tc.id.clone(),
        tool_name: tc.function.name.clone(),
    }))
    .await;

    let channel = sink
        .native
        .map(|tx| NativeApprovalChannel { native: Some(tx) });
    let outcome = registry
        .call_tool(
            &tc.function.name,
            &tc.function.arguments,
            channel
                .as_ref()
                .map(|channel| channel as &dyn crate::tool_approval::gate::ApprovalChannel),
        )
        .await;
    let approval_required = outcome
        .as_ref()
        .err()
        .is_some_and(crate::tool_approval::requires_approval);
    let policy_block = outcome
        .as_ref()
        .err()
        .and_then(crate::tool_policy::policy_refusal_of)
        .cloned();
    let mcp_transport_failure = outcome
        .as_ref()
        .err()
        .and_then(crate::mcp::McpToolError::from_anyhow)
        .filter(crate::mcp::McpToolError::is_transport_level);
    let content =
        outcome.unwrap_or_else(|e| format!("Tool failed: {}", agent_tool_error_message(&e)));
    let status = if content.starts_with("Tool failed:") {
        ToolRunStatus::Error
    } else {
        ToolRunStatus::Done
    };
    let is_mcp = registry.is_mcp_tool(&tc.function.name);

    sink.emit(TurnEvent::ToolEnd(ToolEnded {
        id: tc.id.clone(),
        tool_name: tc.function.name.clone(),
        status,
    }))
    .await;

    ToolTurnRecord {
        tool_name: tc.function.name.clone(),
        tool_call_id: tc.id.clone(),
        subagent_type: task_args.as_ref().map(|a| a.subagent_type.clone()),
        description: task_args.as_ref().map(|a| a.description.clone()),
        prompt: task_args.as_ref().map(|a| a.prompt.clone()),
        arguments: tc.function.arguments.clone(),
        content,
        status: status.as_str().to_string(),
        is_mcp,
        mcp_transport_failure,
        approval_required,
        policy_block,
    }
}

pub(super) async fn run_agentic_loop(
    params: StartStreamParams,
    registry: Arc<AgentToolRegistry>,
    sse_tx: Option<mpsc::Sender<std::result::Result<Event, Infallible>>>,
) -> Result<BufferedChatOutcome> {
    let tools = registry.tool_definitions();
    let mut history = params.history.clone();
    let mut final_outcome: Option<BufferedChatOutcome> = None;
    let user_message_id = params.user_message_id;
    let stream_live = sse_tx.is_some();
    let advisor_review = super::advisor_gate::AdvisorReview::default();
    let mut policy_blocks =
        crate::policy_block::PolicyBlockTurn::new(registry.policy_block_settings());
    let params = if stream_live {
        advisor_review.watch(params)
    } else {
        params
    };

    for step_index in 0..agent_tools::max_agentic_steps() {
        if sse_tx.as_ref().is_some_and(|tx| tx.is_closed()) {
            debug!("client disconnected; aborting agentic loop");
            break;
        }
        if params.lifecycle.stream_cutoff().is_cancelled() {
            warn!("gateway shutdown cut off the agentic loop before its next step");
            break;
        }
        if step_index > 0 {
            super::quota_gate::enforce_quota_mid_turn(
                params.admin.as_ref(),
                &params.authed,
                &params.selected.model_id,
            )
            .await?;
        }
        let mut step = params.clone();
        step.history = history.clone();
        step.tools = Some(tools.clone());
        step.agent_tool_registry = Some(Arc::clone(&registry));

        let mut outcome = start_step_stream(
            step,
            sse_tx.clone(),
            agentic_live_emit_terminal_sse(stream_live),
        )
        .await?;
        if let Some(refusal) = advisor_review.take_refusal() {
            return Err(refusal);
        }
        if outcome.context_overflow {
            return Err(GatewayError::ContextWindowExceeded);
        }
        if outcome.errored {
            return Err(buffered_failure(&outcome));
        }
        if matches!(outcome.outcome, AuditOutcome::PolicyDenied) {
            final_outcome = Some(outcome);
            break;
        }

        let tool_turn = agentic_step_is_tool_turn(&outcome.finish_reason, &outcome.tool_calls);

        if !tool_turn {
            final_outcome = Some(outcome);
            break;
        }

        history.push(ChatMessage {
            reasoning: params
                .providers
                .get(&params.selected.provider_id)
                .filter(|provider| provider.supports_reasoning_history())
                .and(outcome.reasoning.clone()),
            role: MessageRole::Assistant,
            content: outcome.text.clone(),
            tool_calls: Some(outcome.tool_calls.clone()),
            tool_call_id: None,
            attachments: Vec::new(),
        });

        if let Some(scanner) = params.content_scanner.as_ref() {
            for call in outcome.tool_calls.iter_mut() {
                if registry.runs_managed_web_tool(&call.function.name) {
                    continue;
                }
                call.function.arguments = crate::content_dlp::scan_outbound_tool_arguments(
                    scanner.as_ref(),
                    &params.authed,
                    &gateway_core::content_dlp::DlpScanContext::surface(
                        gateway_core::content_dlp::DLP_SURFACE_TOOL_ARGUMENTS,
                    )
                    .with_request(params.request_id)
                    .with_session(params.session_id),
                    &call.function.arguments,
                )
                .await?;
            }
        }
        let screen_scope = ReplyScreenScope {
            scanner: params.content_scanner.clone(),
            authed: params.authed.clone(),
            scan_context: reply_scan_context(params.request_id, params.session_id),
        };
        let records = execute_agentic_tool_batch(
            &registry,
            &outcome.tool_calls,
            ToolEventSink::for_wire(sse_tx.as_ref(), params.wire_mode).screened(&screen_scope),
        )
        .await;
        if let Some(transport) = records
            .iter()
            .find_map(|record| record.mcp_transport_failure.as_ref())
            .and_then(crate::mcp::McpToolError::to_gateway_error)
        {
            return Err(transport);
        }
        if records.iter().any(|record| record.approval_required) {
            return Err(GatewayError::Refused(
                crate::tool_approval::APPROVAL_REQUIRED,
            ));
        }
        let policy_end =
            observe_policy_blocks(&mut policy_blocks, &registry, params.session_id, &records).await;
        for (tc, record) in outcome.tool_calls.iter().zip(records) {
            let tool_content = match params.content_scanner.as_ref() {
                Some(scanner) => {
                    let outcome = scanner
                        .process(
                            &params.authed,
                            &gateway_core::content_dlp::DlpScanContext::surface(
                                gateway_core::content_dlp::DLP_SURFACE_TOOL_RESULT,
                            )
                            .with_request(params.request_id)
                            .with_session(params.session_id),
                            &record.content,
                        )
                        .await?;
                    outcome.text
                }
                None => record.content.clone(),
            };
            if let Some(user_message_id) = user_message_id
                && let Err(e) = tool_events::persist_tool_event(
                    &params.db,
                    &params.authed,
                    &params.kek,
                    PersistToolEventInput {
                        session_id: params.session_id,
                        user_message_id,
                        tool_call_id: &record.tool_call_id,
                        tool_name: &record.tool_name,
                        subagent_type: record.subagent_type.as_deref(),
                        description: record.description.as_deref(),
                        prompt: record.prompt.as_deref(),
                        content: &tool_content,
                        status: &record.status,
                    },
                )
                .await
            {
                warn!(error = %e, tool_call_id = %record.tool_call_id, "persist tool event failed");
            }
            history.push(ChatMessage {
                reasoning: None,
                role: MessageRole::Tool,
                content: tool_content,
                tool_calls: None,
                tool_call_id: Some(tc.id.clone()),
                attachments: Vec::new(),
            });
        }
        if let Some(end) = policy_end {
            let hold = settle_policy_end(&params, &registry, &end).await;
            final_outcome = Some(policy_ended_outcome(outcome, &end, hold));
            break;
        }
    }

    final_outcome.ok_or_else(|| GatewayError::BadRequest("agent exceeded max tool steps".into()))
}

async fn observe_policy_blocks(
    turn: &mut crate::policy_block::PolicyBlockTurn,
    registry: &AgentToolRegistry,
    session_id: Uuid,
    records: &[ToolTurnRecord],
) -> Option<crate::policy_block::TurnPolicyEnd> {
    let refusals: Vec<&crate::tool_policy::ToolPolicyRefusal> = records
        .iter()
        .filter_map(|record| record.policy_block.as_ref())
        .collect();
    if refusals.is_empty() {
        return None;
    }
    let added = u32::try_from(refusals.len()).unwrap_or(u32::MAX);
    let session_blocks = registry
        .count_session_policy_blocks(session_id, added)
        .await;
    turn.observe(&refusals, session_blocks)
}

async fn settle_policy_end(
    params: &StartStreamParams,
    registry: &AgentToolRegistry,
    end: &crate::policy_block::TurnPolicyEnd,
) -> Option<ellmgate_gateway_api::sessions::PolicyHold> {
    if let Some(repeated) = end.repeated {
        registry.audit_repeated_block(end, repeated).await;
    }
    if !crate::routes::chat::tool_approvals::caller_can_ask(&params.authed, params.wire_mode) {
        return None;
    }
    let hold = end.hold(crate::clock::now());
    match crate::policy_hold::record(&params.db, &params.authed, params.session_id, &hold).await {
        Ok(true) => Some(hold),
        Ok(false) => None,
        Err(error) => {
            warn!(
                error = %error,
                reason = hold.reason.as_str(),
                "the session's policy hold could not be recorded"
            );
            None
        }
    }
}

pub(crate) fn policy_ended_outcome(
    outcome: BufferedChatOutcome,
    end: &crate::policy_block::TurnPolicyEnd,
    policy_hold: Option<ellmgate_gateway_api::sessions::PolicyHold>,
) -> BufferedChatOutcome {
    BufferedChatOutcome {
        assistant_message_id: None,
        reasoning: None,
        tool_calls: Vec::new(),
        finish_reason: end.finish_reason().to_string(),
        refusal_class: Some(
            crate::tool_policy::contract_refusal_class(end.refusal_class()).to_string(),
        ),
        policy_hold,
        ..outcome
    }
}

pub(crate) fn agentic_step_is_tool_turn(_finish_reason: &str, tool_calls: &[ToolCall]) -> bool {
    !tool_calls.is_empty()
}

pub(crate) fn should_resend_agentic_text(text_already_streamed: bool, text: &str) -> bool {
    !text_already_streamed && !text.is_empty()
}

pub(crate) fn agentic_live_emit_terminal_sse(stream_live: bool) -> bool {
    !stream_live
}

pub(super) async fn finish_agentic_sse(
    sse_tx: &mpsc::Sender<std::result::Result<Event, Infallible>>,
    params: &StartStreamParams,
    outcome: &BufferedChatOutcome,
    wire_mode: WireMode,
    stream_include_usage: bool,
) {
    let wire_model = match params.selected.provider_id.as_str() {
        "" => params.selected.model_id.clone(),
        _ => format!(
            "{}/{}",
            params.selected.provider_id, params.selected.model_id
        ),
    };
    let chunk_meta = compat::OpenAiChunkMeta::new(params.request_id, wire_model)
        .including_usage(stream_include_usage);

    if matches!(outcome.outcome, AuditOutcome::PolicyDenied) {
        let responses_meta = agentic_responses_meta(params);
        for event in reply_withheld_sse_events(wire_mode, Some(&responses_meta)) {
            if sse_tx.send(Ok(event)).await.is_err() {
                return;
            }
        }
        return;
    }

    if should_resend_agentic_text(outcome.text_already_streamed, &outcome.text) {
        let ev = match wire_mode {
            WireMode::Native => turn_sse(&TurnEvent::Delta(TextDelta {
                content: outcome.text.clone(),
            })),
            WireMode::OpenAi => Some(compat::openai_sse_delta(&chunk_meta, &outcome.text)),
            WireMode::Responses => return,
        };
        if let Some(ev) = ev {
            let _ = sse_tx.send(Ok(ev)).await;
        }
    }

    match wire_mode {
        WireMode::Native => {
            emit_native_sse(
                sse_tx,
                TurnEvent::Done(TurnFinished {
                    refusal_class: outcome.refusal_class.clone(),
                    policy_hold: outcome.policy_hold.clone(),
                    ..native_finished(
                        &outcome.finish_reason,
                        params.caller.include_assistant_message_id
                            && !outcome.errored
                            && outcome.refusal_class.is_none()
                            && matches!(outcome.outcome, AuditOutcome::Success),
                        outcome.assistant_message_id,
                    )
                }),
            )
            .await;
            if outcome.prompt_tokens > 0 || outcome.completion_tokens > 0 {
                emit_native_sse(
                    sse_tx,
                    TurnEvent::Usage(turn_usage(
                        outcome.prompt_tokens,
                        outcome.completion_tokens,
                        None,
                        None,
                        None,
                    )),
                )
                .await;
            }
        }
        WireMode::OpenAi => {
            let finish_reason = openai_finish_reason_static(&outcome.finish_reason);
            for event in
                compat::openai_terminal_events(&chunk_meta, finish_reason, &outcome.wire_usage())
            {
                let _ = sse_tx.send(Ok(event)).await;
            }
        }
        WireMode::Responses => {}
    }
}

pub(super) fn native_budget_notices(
    sse_tx: &SseSender,
    wire_mode: WireMode,
) -> Option<crate::budget_warning::StreamNotice> {
    if wire_mode != WireMode::Native {
        return None;
    }
    let tx = sse_tx.clone();
    Some(Arc::new(move |warned| {
        let Some(frame) = turn_sse(&TurnEvent::BudgetWarning(warned)) else {
            return;
        };
        if let Err(mpsc::error::TrySendError::Full(frame)) = tx.try_send(Ok(frame)) {
            let tx = tx.clone();
            tokio::spawn(async move {
                let _ = tx.send(frame).await;
            });
        }
    }))
}

pub(crate) async fn run_agentic_response(
    params: StartStreamParams,
    wire_mode: WireMode,
    stream: bool,
    stream_include_usage: bool,
    permit: Option<tokio::sync::OwnedSemaphorePermit>,
) -> Result<axum::response::Response> {
    let registry = params
        .agent_tool_registry
        .clone()
        .ok_or_else(|| GatewayError::Internal(anyhow::anyhow!("agent tool registry missing")))?;

    if wire_mode == WireMode::OpenAi && !stream {
        let outcome = run_agentic_loop(params.clone(), registry.clone(), None).await?;
        let meta = compat::OpenAiChunkMeta::new(params.request_id, outcome.wire_model.clone());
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
        return Ok(with_compaction_notice(
            crate::content_dlp::with_redaction_notice(
                Json(json).into_response(),
                params.inbound_redactions,
            ),
            params.compacted,
        ));
    }

    let (sse_tx, sse_rx) =
        mpsc::channel::<std::result::Result<Event, Infallible>>(SSE_CHANNEL_CAPACITY);
    let redactions = params.inbound_redactions;
    let compacted = params.compacted;
    let params_for_task = params.clone();
    let wire_mode_task = wire_mode;
    let stream_include_usage_task = stream_include_usage;
    let lifecycle = params.lifecycle.clone();

    lifecycle.spawn(async move {
        let _stream_permit = permit;
        emit_compaction_notice(&sse_tx, wire_mode_task, params_for_task.compacted).await;
        let agent_loop = run_agentic_loop(params_for_task.clone(), registry, Some(sse_tx.clone()));
        let looped = match native_budget_notices(&sse_tx, wire_mode_task) {
            Some(notify) => crate::budget_warning::with_stream_notices(notify, agent_loop).await,
            None => agent_loop.await,
        };
        match looped {
            Ok(outcome) => {
                finish_agentic_sse(
                    &sse_tx,
                    &params_for_task,
                    &outcome,
                    wire_mode_task,
                    stream_include_usage_task,
                )
                .await;
                drop(sse_tx);
            }
            Err(error) => {
                emit_agentic_failure(
                    &sse_tx,
                    &agentic_responses_meta(&params_for_task),
                    wire_mode_task,
                    &error,
                )
                .await;
                drop(sse_tx);
            }
        }
    });

    let sse_stream = ReceiverStream::new(sse_rx).boxed();
    Ok(with_compaction_notice(
        crate::content_dlp::with_redaction_notice(
            turn_sse_response(sse_stream, wire_mode),
            redactions,
        ),
        compacted,
    ))
}

#[cfg(test)]
#[path = "agentic_wire_tests.rs"]
mod wire_tests;

#[cfg(test)]
#[path = "agentic_budget_tests.rs"]
mod budget_tests;
