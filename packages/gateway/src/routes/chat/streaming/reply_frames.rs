use super::*;

pub(super) async fn emit_reply_text(ctx: &mut StreamCtx, text: &str) -> bool {
    if text.is_empty() {
        return true;
    }
    let Some(sse_tx) = ctx.sse_tx.clone() else {
        return true;
    };
    let events = match ctx.wire_mode {
        WireMode::Native => turn_sse(&TurnEvent::Delta(TextDelta {
            content: text.to_string(),
        }))
        .into_iter()
        .collect(),
        WireMode::OpenAi => vec![compat::openai_sse_delta(&ctx.chunk_meta, text)],
        WireMode::Responses => ctx
            .responses_sse
            .as_mut()
            .map(|state| state.text_delta_events(text))
            .unwrap_or_default(),
    };
    for event in events {
        if sse_tx.send(Ok(event)).await.is_err() {
            return false;
        }
    }
    ctx.content_sse_emitted = true;
    true
}

pub(super) async fn emit_reasoning_text(ctx: &mut StreamCtx, thinking: &str) -> bool {
    if ctx.buffered_tx.is_some() {
        let reasoning = ctx.screened_reasoning.get_or_insert_default();
        if !reasoning.append(thinking) {
            return false;
        }
    }
    if thinking.is_empty() {
        return true;
    }
    let Some(sse_tx) = ctx.sse_tx.clone() else {
        return true;
    };
    let event = match ctx.wire_mode {
        WireMode::OpenAi => Some(compat::openai_sse_reasoning_delta(
            &ctx.chunk_meta,
            thinking,
        )),
        WireMode::Native => turn_sse(&TurnEvent::Reasoning(ReasoningDelta {
            thinking: thinking.to_string(),
        })),
        WireMode::Responses => None,
    };
    match event {
        Some(event) => sse_tx.send(Ok(event)).await.is_ok(),
        None => true,
    }
}

pub(super) enum Screened<T> {
    Ready(T),
    Withheld,
}

pub(super) async fn flush_reasoning(
    ctx: &mut StreamCtx,
    egress: &mut ReplyEgress,
) -> Screened<bool> {
    match egress.finish_reasoning().await {
        EgressStep::Emit(tail) => Screened::Ready(emit_reasoning_text(ctx, &tail).await),
        EgressStep::Withheld => Screened::Withheld,
    }
}

pub(super) async fn screen_tool_frames(
    wire_mode: WireMode,
    egress: &mut ReplyEgress,
    frames: Vec<super::tool_call_hold::ToolCallDeltaFrame>,
) -> Screened<Vec<super::tool_call_hold::ToolCallDeltaFrame>> {
    if wire_mode == WireMode::Native {
        return Screened::Ready(frames);
    }
    let mut screened = Vec::with_capacity(frames.len());
    for frame in frames {
        let arguments_delta = match frame.arguments_delta.as_deref() {
            Some(delta) => match egress.feed_tool_arguments(frame.index, delta).await {
                EgressStep::Emit(text) => (!text.is_empty()).then_some(text),
                EgressStep::Withheld => return Screened::Withheld,
            },
            None => None,
        };
        if frame.id.is_none() && frame.name.is_none() && arguments_delta.is_none() {
            continue;
        }
        screened.push(super::tool_call_hold::ToolCallDeltaFrame {
            arguments_delta,
            ..frame
        });
    }
    Screened::Ready(screened)
}

pub(super) async fn screen_finished_tool_call(
    ctx: &mut StreamCtx,
    egress: &mut ReplyEgress,
    index: Option<u32>,
    arguments: &str,
) -> Screened<String> {
    let streamed = index.filter(|index| egress.streamed_tool_arguments(*index));
    let redacted = match streamed {
        Some(index) => match egress.finish_tool_arguments(index).await {
            Some((tail, released)) => {
                let frame = super::tool_call_hold::ToolCallDeltaFrame {
                    index,
                    id: None,
                    name: None,
                    arguments_delta: Some(tail.clone()),
                };
                if !tail.is_empty() && !emit_tool_call_deltas(ctx, vec![frame]).await {
                    return Screened::Ready(released);
                }
                released
            }
            None => return Screened::Withheld,
        },
        None => match egress.screen_whole(arguments).await {
            Some(released) => released,
            None => return Screened::Withheld,
        },
    };
    if arguments_stay_valid(arguments, &redacted) {
        Screened::Ready(redacted)
    } else {
        warn!(
            "chat: tool call arguments could not be redacted without corrupting them; the reply is withheld"
        );
        Screened::Withheld
    }
}

pub(crate) fn refusal_sse_events(
    wire_mode: WireMode,
    responses_meta: Option<&compat::ResponsesSseMeta>,
    refusal: &GatewayError,
) -> Vec<Event> {
    let message = refusal.client_message();
    match wire_mode {
        WireMode::Native => {
            let failed = match refusal {
                GatewayError::Forbidden(ForbiddenReason::Quota(denial)) => {
                    quota_turn_failure(denial)
                }
                other => TurnFailed {
                    message: message.into_owned(),
                    ..TurnFailed::of(gateway_failure_code(other))
                },
            };
            turn_sse(&TurnEvent::Error(failed)).into_iter().collect()
        }
        WireMode::OpenAi => vec![compat::openai_stream_error(&refusal.openai_error_body())],
        WireMode::Responses => responses_meta
            .map(|meta| {
                let code = refusal.house_code();
                vec![
                    compat::responses_sse_error(meta, code, &message),
                    compat::responses_sse_failed(meta, code, &message),
                ]
            })
            .unwrap_or_default(),
    }
}

pub(crate) fn reply_withheld_sse_events(
    wire_mode: WireMode,
    responses_meta: Option<&compat::ResponsesSseMeta>,
) -> Vec<Event> {
    refusal_sse_events(
        wire_mode,
        responses_meta,
        &GatewayError::Refused(crate::content_dlp::REPLY_WITHHELD),
    )
}

pub(super) async fn withhold_reply(ctx: &mut StreamCtx) {
    if !ctx.emit_terminal_sse {
        return;
    }
    let Some(sse_tx) = ctx.sse_tx.as_ref() else {
        return;
    };
    let meta = ctx.responses_sse.as_ref().map(|state| &state.meta);
    for event in reply_withheld_sse_events(ctx.wire_mode, meta) {
        if sse_tx.send(Ok(event)).await.is_err() {
            return;
        }
    }
}

pub(super) enum Flow {
    Continue,
    Cancelled,
    Withheld,
}

impl Flow {
    pub(super) fn stop(&self) -> Option<AuditOutcome> {
        match self {
            Self::Continue => None,
            Self::Cancelled => Some(AuditOutcome::Cancelled),
            Self::Withheld => Some(AuditOutcome::PolicyDenied),
        }
    }
}

async fn withheld(ctx: &mut StreamCtx) -> Flow {
    withhold_reply(ctx).await;
    Flow::Withheld
}

pub(super) async fn end_reasoning(ctx: &mut StreamCtx, egress: &mut ReplyEgress) -> Flow {
    match flush_reasoning(ctx, egress).await {
        Screened::Ready(true) => Flow::Continue,
        Screened::Ready(false) => Flow::Cancelled,
        Screened::Withheld => withheld(ctx).await,
    }
}

pub(super) async fn egress_text(
    ctx: &mut StreamCtx,
    egress: &mut ReplyEgress,
    chunk: &str,
) -> Flow {
    if let flow @ (Flow::Cancelled | Flow::Withheld) = end_reasoning(ctx, egress).await {
        return flow;
    }
    match egress.feed(chunk) {
        EgressStep::Emit(text) if emit_reply_text(ctx, &text).await => Flow::Continue,
        EgressStep::Emit(_) => Flow::Cancelled,
        EgressStep::Withheld => withheld(ctx).await,
    }
}

pub(super) async fn egress_reasoning(
    ctx: &mut StreamCtx,
    egress: &mut ReplyEgress,
    thinking: &str,
) -> Flow {
    match egress.feed_reasoning(thinking).await {
        EgressStep::Emit(text) if emit_reasoning_text(ctx, &text).await => Flow::Continue,
        EgressStep::Emit(_) => Flow::Cancelled,
        EgressStep::Withheld => withheld(ctx).await,
    }
}

pub(super) async fn egress_tool_frames(
    ctx: &mut StreamCtx,
    egress: Option<&mut ReplyEgress>,
    frames: Vec<super::tool_call_hold::ToolCallDeltaFrame>,
) -> Flow {
    let frames = match egress {
        None => frames,
        Some(egress) => {
            if let flow @ (Flow::Cancelled | Flow::Withheld) = end_reasoning(ctx, egress).await {
                return flow;
            }
            match screen_tool_frames(ctx.wire_mode, egress, frames).await {
                Screened::Ready(frames) => frames,
                Screened::Withheld => return withheld(ctx).await,
            }
        }
    };
    if emit_tool_call_deltas(ctx, frames).await {
        Flow::Continue
    } else {
        Flow::Cancelled
    }
}

pub(super) async fn egress_tool_call(
    ctx: &mut StreamCtx,
    egress: Option<&mut ReplyEgress>,
    index: Option<u32>,
    arguments: &str,
) -> std::result::Result<String, Flow> {
    let Some(egress) = egress else {
        return Ok(arguments.to_string());
    };
    if let flow @ (Flow::Cancelled | Flow::Withheld) = end_reasoning(ctx, egress).await {
        return Err(flow);
    }
    match screen_finished_tool_call(ctx, egress, index, arguments).await {
        Screened::Ready(redacted) => Ok(redacted),
        Screened::Withheld => Err(withheld(ctx).await),
    }
}
