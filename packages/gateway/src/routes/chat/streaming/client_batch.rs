use super::*;
use secrecy::ExposeSecret;

pub(super) async fn emit_call(ctx: &mut StreamCtx, call: &ToolCall) -> bool {
    let id = &call.id;
    let sse_name = &call.function.name;
    let sse_arguments = &call.function.arguments;
    if ctx.wire_mode == WireMode::OpenAi && !ctx.openai_tool_deltas_sent {
        let tool_index = ctx.tool_call_count;
        ctx.tool_call_count += 1;
        if let Some(ref sse_tx) = ctx.sse_tx {
            let ev = compat::openai_sse_tool_call(
                &ctx.chunk_meta,
                tool_index,
                id,
                sse_name,
                sse_arguments,
            );
            if sse_tx.send(Ok(ev)).await.is_err() {
                debug!(request_id = %ctx.request_id, "client disconnected");
                return false;
            }
        }
    } else if ctx.wire_mode == WireMode::OpenAi {
        ctx.tool_call_count += 1;
    } else if ctx.wire_mode == WireMode::Responses {
        let tool_index = ctx.tool_call_count;
        ctx.tool_call_count += 1;
        let defer_arguments = ctx.client_tool_policy.is_some();
        let events = ctx
            .responses_sse
            .as_mut()
            .map(|state| {
                let mut events = if defer_arguments {
                    state.function_delta_events(
                        tool_index,
                        Some(id),
                        Some(sse_name),
                        Some(sse_arguments),
                    )
                } else {
                    Vec::new()
                };
                events.extend(state.function_done_events(id, sse_name, sse_arguments));
                events
            })
            .unwrap_or_default();
        if let Some(ref sse_tx) = ctx.sse_tx {
            for event in events {
                if sse_tx.send(Ok(event)).await.is_err() {
                    debug!(request_id = %ctx.request_id, "client disconnected");
                    return false;
                }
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
            debug!(request_id = %ctx.request_id, "client disconnected");
            return false;
        }
    }
    true
}

#[derive(Default)]
pub(super) struct Pending {
    limits: crate::client_tools::Limits,
    calls: crate::client_tools::Limits,
    ids: std::collections::HashSet<String>,
    originals: Vec<String>,
    deadline: Option<tokio::time::Instant>,
    pub(super) invalid: bool,
}

impl Pending {
    pub(super) fn new(ctx: &StreamCtx) -> Self {
        let deadline = (ctx.client_tool_policy.is_some() && ctx.retry_chat_req.tools.is_some())
            .then(|| tokio::time::Instant::now() + std::time::Duration::from_secs(600));
        Self {
            deadline,
            ..Self::default()
        }
    }

    pub(super) fn started(&self) -> bool {
        self.limits.started()
    }

    pub(super) fn fragment(&mut self, bytes: usize) -> bool {
        if !self.started() {
            let at = tokio::time::Instant::now() + std::time::Duration::from_secs(120);
            self.deadline = Some(self.deadline.map_or(at, |limit| limit.min(at)));
        }
        self.limits.charge(bytes)
    }

    pub(super) fn observe(&mut self, ctx: &StreamCtx, id: &str, name: &str, args: &str) -> bool {
        self.fragment(0)
            && self.calls.begin()
            && self.calls.charge(id.len() + name.len() + args.len())
            && !id.is_empty()
            && id.len() <= 256
            && id.bytes().all(|b| b.is_ascii_graphic())
            && self.ids.insert(id.to_owned())
            && !ctx.retry_chat_req.messages.iter().any(|m| {
                m.tool_call_id.as_deref() == Some(id)
                    || m.tool_calls.iter().flatten().any(|c| c.id == id)
            })
            && crate::client_tools::valid_arguments(args)
    }

    pub(super) fn remember(&mut self, args: String) {
        self.originals.push(args);
    }

    pub(super) fn intact(&self, calls: &[ToolCall]) -> bool {
        self.originals.len() == calls.len()
            && self
                .originals
                .iter()
                .zip(calls)
                .all(|(raw, c)| *raw == c.function.arguments)
    }

    pub(super) async fn next(
        &self,
        pump: &mut stream_accounting::UpstreamPump,
        ctx: &mut StreamCtx,
    ) -> Option<stream_accounting::UpstreamStep> {
        let next = pump.next(&mut ctx.upstream);
        match self.deadline {
            Some(at) => tokio::time::timeout_at(at, next).await.ok(),
            None => Some(next.await),
        }
    }
}

async fn recheck(ctx: &mut StreamCtx, calls: &mut Vec<ToolCall>) -> Result<bool> {
    let auth = &ctx.authed;
    let (Some(key_id), Some(digest)) = (auth.integration_key_id(), auth.integration_digest())
    else {
        return Ok(false);
    };
    let (blocked, models, key) = tokio::try_join!(
        ctx.admin.fetch_client_tool_blocklist(auth, key_id),
        ctx.admin.allowed_models(auth),
        ctx.admin.validate_integration_key(digest.expose_secret())
    )?;
    let valid = key.key_id == key_id
        && key.tenant_id == auth.tenant().to_string()
        && key.acting_user_id == auth.user().to_string()
        && key.agent_registration_id == auth.integration_agent_id()
        && key.role_ids.as_ref() == auth.acting_role_ids()
        && key.allowed_model_ids.as_ref() == auth.allowed_model_ids()
        && key.ip_allowlist.as_ref() == auth.integration_ip_allowlist()
        && key.plant_canary_tokens == auth.plants_canary_tokens()
        && key.allow_client_declared_tools
        && auth.integration_allows_client_declared_tools()
        && models.contains(&ctx.selected);
    if !valid {
        return Ok(false);
    }
    calls.retain(|call| {
        !blocked.contains(&call.function.name)
            && !key
                .client_execution_rules
                .blocks(&call.function.name, &call.function.arguments)
    });
    Ok(!calls.is_empty())
}

pub(super) async fn release(ctx: &mut StreamCtx, calls: &mut Vec<ToolCall>) -> AuditOutcome {
    let original = calls.len();
    if !matches!(
        tokio::time::timeout(std::time::Duration::from_secs(10), recheck(ctx, calls)).await,
        Ok(Ok(true))
    ) {
        return AuditOutcome::PolicyDenied;
    }
    if calls.len() < original && audit_denial(ctx).await.is_err() {
        return AuditOutcome::Error;
    }
    for call in calls {
        if !emit_call(ctx, call).await {
            return AuditOutcome::Cancelled;
        }
    }
    AuditOutcome::Success
}

pub(super) async fn refuse(ctx: &mut StreamCtx, error: &GatewayError) {
    if ctx.emit_terminal_sse
        && let Some(tx) = &ctx.sse_tx
    {
        let meta = ctx.responses_sse.as_ref().map(|state| &state.meta);
        for event in refusal_sse_events(ctx.wire_mode, meta, error) {
            if tx.send(Ok(event)).await.is_err() {
                break;
            }
        }
    }
}

pub(super) async fn audit_denial(ctx: &mut StreamCtx) -> Result<()> {
    super::pre_dispatch_gates::record_client_tool_policy_denial(
        &ctx.admin,
        &ctx.authed,
        ctx.request_id,
        ctx.session_id,
    )
    .await
}
