use super::*;

pub(super) async fn run_tool(
    name: &str,
    input: &Value,
    ctx: ToolContext,
) -> anyhow::Result<tools::ToolResult> {
    let name = name.to_string();
    let input = input.clone();
    crate::blocking::spawn_blocking(move || {
        crate::bot_seam::hooks().guarded(&name, &input, &ctx.directory, &|| {
            tools::dispatch(&name, &input, &ctx)
        })
    })
    .await
    .unwrap_or_else(|error| Err(anyhow::anyhow!("tool task failed: {error}")))
}

pub(crate) fn is_interaction_tool(name: &str) -> bool {
    tools::question_tool::is_question(name) || crate::mode_switch::is_mode_switch(name)
}

pub(crate) async fn interaction_refusal(
    gate: &GateContext<'_>,
    name: &str,
) -> Option<anyhow::Error> {
    if !crate::mode_switch::is_mode_switch(name) {
        return None;
    }
    let decided = crate::permission::decide_for_session(
        crate::permission::TargetKind::Text,
        name,
        "*",
        gate.ruleset,
        gate.session_id,
    );
    if decided == "allow" {
        return None;
    }
    let every_use = [String::from("*")];
    let decision = crate::permission::ask_with_agent_ruleset(crate::permission::AskRequest {
        directory: gate.directory,
        session_id: gate.session_id,
        permission: name,
        patterns: &every_use,
        always: &every_use,
        ruleset: gate.ruleset,
        is_mcp: false,
        agent_ruleset: Some(gate.agent_ruleset),
        normalised: None,
        severity: crate::permission::AskSeverity::default(),
    })
    .await;
    let refused = crate::tool_refusal::from_decision(decision);
    if decided == "deny" {
        return refused.or_else(|| Some(anyhow::anyhow!("Agent Permission Denied")));
    }
    refused
}

pub(crate) struct ToolScreen<'a> {
    pub(crate) directory: &'a str,
    pub(crate) session_id: &'a str,
    pub(crate) name: &'a str,
    pub(crate) input: &'a Value,
    pub(crate) mcp_server: Option<&'a str>,
    pub(crate) gateway_tool: bool,
}

pub(crate) async fn screen_tool(screen: &ToolScreen<'_>) -> Option<anyhow::Error> {
    screen_tool_with(crate::bot_seam::hooks(), screen).await
}

pub(crate) async fn screen_tool_with(
    hooks: &dyn crate::bot_seam::BotWorkerHooks,
    screen: &ToolScreen<'_>,
) -> Option<anyhow::Error> {
    if let Some(refusal) = hooks.refuse_tool(
        screen.name,
        screen.input,
        screen.mcp_server,
        screen.directory,
    ) {
        return Some(anyhow::anyhow!(refusal));
    }
    if let Some(refusal) = crate::harness_triggers::label::background_refusal(
        screen.directory,
        screen.session_id,
        screen.name,
        screen.input,
    ) {
        return Some(refusal);
    }
    crate::elevated_execution::screen(
        screen.directory,
        screen.session_id,
        screen.name,
        screen.gateway_tool,
    )
    .await
}

pub(super) fn derive_arg_shape_key(tool: &str, args: &Value) -> String {
    ellmgate_engine_config::tool_argument_key::argument_key(tool, args)
}

pub(crate) struct McpCall<'a> {
    pub client: &'a reqwest::Client,
    pub endpoint: Option<&'a crate::gateway::Endpoint>,
    pub inventory: &'a crate::mcp_client::Inventory,
    pub directory: &'a str,
    pub session_id: &'a str,
    pub ruleset: &'a [Value],
    pub agent_ruleset: &'a [Value],
}

pub(super) async fn dispatch_mcp_tool(
    call: McpCall<'_>,
    tool_name: &str,
    args: &Value,
) -> (anyhow::Result<tools::ToolResult>, bool) {
    let Some(tool) = call.inventory.tool(tool_name) else {
        let failure = match call.inventory.freshness() {
            Err(stale) => stale,
            Ok(()) => crate::mcp_client::DispatchFailure::UnknownTool {
                wire_name: tool_name.to_string(),
            },
        };
        return (
            report_mcp_failure(call.directory, call.session_id, tool_name, failure),
            false,
        );
    };
    if let Err(failure) = call.inventory.freshness() {
        return (
            report_mcp_failure(call.directory, call.session_id, tool_name, failure),
            false,
        );
    }
    let severity = tool.ask_severity();
    let pattern = derive_arg_shape_key(tool_name, args);
    let effect = crate::tool_defaults::mcp_effect(
        tool.severity,
        tool.requires_human_gate(),
        crate::tool_defaults::listed_read_only(call.session_id, tool_name),
    );
    let ruleset = crate::tool_defaults::with_default(
        call.ruleset,
        crate::tool_defaults::default_rule(tool_name, crate::tool_defaults::ToolKind::Mcp, effect),
    );
    let decision = crate::permission::ask_with_agent_ruleset(crate::permission::AskRequest {
        directory: call.directory,
        session_id: call.session_id,
        permission: tool_name,
        patterns: std::slice::from_ref(&pattern),
        always: std::slice::from_ref(&pattern),
        ruleset: &ruleset,
        is_mcp: true,
        agent_ruleset: Some(call.agent_ruleset),
        normalised: None,
        severity,
    })
    .await;
    match decision {
        crate::permission::Decision::Allowed => {
            let outcome = crate::mcp_client::mcp_dispatch(
                call.client,
                call.endpoint,
                call.inventory,
                tool_name,
                args,
            )
            .await;
            match outcome {
                Ok(result) => (Ok(result), false),
                Err(failure) => (
                    report_mcp_failure(call.directory, call.session_id, tool_name, failure),
                    false,
                ),
            }
        }
        crate::permission::Decision::Denied(denial) => (
            Err(crate::tool_refusal::permission_denied_by(&denial)),
            false,
        ),
        crate::permission::Decision::Rejected(message) => {
            let halt = message.is_none();
            (
                Err(crate::tool_refusal::permission_rejected(message.as_deref())),
                halt,
            )
        }
    }
}

pub(super) fn report_mcp_failure(
    directory: &str,
    session_id: &str,
    tool_name: &str,
    failure: crate::mcp_client::DispatchFailure,
) -> anyhow::Result<tools::ToolResult> {
    use crate::mcp_client::DispatchFailure;
    match &failure {
        DispatchFailure::AuthRequired(requirement) => {
            crate::event_hub::publish(
                directory,
                crate::event_kind::EventKind::McpAuthorizationRequired,
                json!({
                    "sessionId": session_id,
                    "toolName": tool_name,
                    "serverName": requirement.server_name,
                    "credentialMode": requirement.credential_mode,
                    "reason": requirement.reason,
                }),
            );
        }
        DispatchFailure::Denied
        | DispatchFailure::DefinitionDrift { .. }
        | DispatchFailure::GateRequired { .. }
        | DispatchFailure::PolicyStale { .. }
        | DispatchFailure::UnknownTool { .. } => {
            crate::denial_tracker::track(crate::denial_tracker::TrackInput {
                session_id,
                kind: crate::denial_tracker::DenialType::Policy,
                permission: tool_name,
                pattern: failure.safe_code(),
                message: Some(failure.model_message()),
            });
            crate::event_hub::publish(
                directory,
                crate::event_kind::EventKind::EnterprisePermissionDenied,
                json!({
                    "sessionId": session_id,
                    "toolName": tool_name,
                    "safeCode": failure.safe_code(),
                }),
            );
        }
        DispatchFailure::UpstreamError { .. } | DispatchFailure::Unavailable => {}
    }
    Err(anyhow::Error::new(failure))
}

pub(super) async fn dispatch_declarative_tool(
    directory: &str,
    session_id: &str,
    tool_name: &str,
    args: &Value,
    ruleset: &[Value],
    agent_ruleset: &[Value],
) -> (anyhow::Result<tools::ToolResult>, bool) {
    let pattern = derive_arg_shape_key(tool_name, args);
    let effect = crate::tool_defaults::plugin_effect(crate::tool_defaults::listed_read_only(
        session_id, tool_name,
    ));
    let ruleset = crate::tool_defaults::with_default(
        ruleset,
        crate::tool_defaults::default_rule(
            tool_name,
            crate::tool_defaults::ToolKind::Plugin,
            effect,
        ),
    );
    let decision = crate::permission::ask_with_agent_ruleset(crate::permission::AskRequest {
        directory,
        session_id,
        permission: tool_name,
        patterns: std::slice::from_ref(&pattern),
        always: std::slice::from_ref(&pattern),
        ruleset: &ruleset,
        is_mcp: true,
        agent_ruleset: Some(agent_ruleset),
        normalised: None,
        severity: crate::permission::AskSeverity {
            forced: false,
            destructive: true,
        },
    })
    .await;
    match decision {
        crate::permission::Decision::Allowed => (
            Ok(crate::declarative::plugins::dispatch(directory, tool_name, args).await),
            false,
        ),
        crate::permission::Decision::Denied(denial) => (
            Err(crate::tool_refusal::permission_denied_by(&denial)),
            false,
        ),
        crate::permission::Decision::Rejected(message) => {
            let halt = message.is_none();
            (
                Err(crate::tool_refusal::permission_rejected(message.as_deref())),
                halt,
            )
        }
    }
}

pub(super) fn session_rulesets(
    state: &AppState,
    directory: &str,
    session_id: &str,
    agent: &str,
) -> (Vec<Value>, Vec<Value>) {
    let governed = crate::delegation::govern(state, directory, session_id, agent);
    (governed.ruleset, governed.agent_ruleset)
}

pub(crate) const BASH_NEEDS_COMMAND: &str = "The bash tool needs a command to run";

pub(crate) type GateRefusal = (anyhow::Error, bool);

pub(crate) fn refusal_from(decision: crate::permission::Decision) -> Result<(), GateRefusal> {
    match decision {
        crate::permission::Decision::Allowed => Ok(()),
        crate::permission::Decision::Denied(denial) => {
            Err((crate::tool_refusal::permission_denied_by(&denial), false))
        }
        crate::permission::Decision::Rejected(message) => {
            let halt = message.is_none();
            Err((
                crate::tool_refusal::permission_rejected(message.as_deref()),
                halt,
            ))
        }
    }
}

pub(crate) struct GateContext<'a> {
    pub directory: &'a str,
    pub session_id: &'a str,
    pub ruleset: &'a [Value],
    pub agent_ruleset: &'a [Value],
}

pub(crate) async fn authorise_bash_command(
    gate: &GateContext<'_>,
    command: &str,
    shell: &str,
    cwd: &str,
) -> Result<(), GateRefusal> {
    let call_gate = crate::capability::gate::CallGate {
        directory: gate.directory,
        session_id: gate.session_id,
        ruleset: gate.ruleset,
        agent_ruleset: gate.agent_ruleset,
    };
    refusal_from(crate::capability::gate::authorise_shell(&call_gate, command, shell, cwd).await)
}

pub(crate) async fn authorise_external_directory(
    gate: &GateContext<'_>,
    tool: &str,
    input: &Value,
    ctx: &ToolContext,
) -> Result<Value, GateRefusal> {
    let call_gate = crate::capability::gate::CallGate {
        directory: gate.directory,
        session_id: gate.session_id,
        ruleset: gate.ruleset,
        agent_ruleset: gate.agent_ruleset,
    };
    if let Some(denial) =
        crate::capability::gate::protected_tool_target(&call_gate, tool, input, ctx)
    {
        return Err((crate::tool_refusal::permission_denied_by(&denial), false));
    }
    let check = tools::external_directory::external_directory_check(tool, input, ctx)
        .map_err(|reason| (anyhow::anyhow!(reason), false))?;
    let Some((permission, patterns, always)) = check.request else {
        return Ok(check.args);
    };
    let decision = crate::permission::ask_with_agent_ruleset(crate::permission::AskRequest {
        directory: gate.directory,
        session_id: gate.session_id,
        permission: &permission,
        patterns: &patterns,
        always: &always,
        ruleset: gate.ruleset,
        is_mcp: false,
        agent_ruleset: Some(gate.agent_ruleset),
        normalised: None,
        severity: crate::permission::AskSeverity::default(),
    })
    .await;
    refusal_from(decision).map(|()| check.args)
}

pub(super) async fn dispatch_bash_tool(
    directory: &str,
    session_id: &str,
    input: &Value,
    ruleset: &[Value],
    agent_ruleset: &[Value],
    ctx: ToolContext,
) -> (anyhow::Result<tools::ToolResult>, bool) {
    let Some(command) = input
        .get("command")
        .and_then(Value::as_str)
        .map(str::to_string)
    else {
        return (
            Err(crate::delegation::refuse(
                directory,
                session_id,
                "bash",
                String::from(BASH_NEEDS_COMMAND),
            )),
            false,
        );
    };
    let gate = GateContext {
        directory,
        session_id,
        ruleset,
        agent_ruleset,
    };
    let shell = crate::tools::bash::shell(directory);
    let cwd = tools::bash::run_folder(input, &ctx).unwrap_or_else(|_| ctx.cwd.clone());
    if let Err((error, halt)) = authorise_bash_command(&gate, &command, &shell, &cwd).await {
        return (Err(error), halt);
    }
    let canonical = match authorise_external_directory(&gate, "bash", input, &ctx).await {
        Ok(canonical) => canonical,
        Err((error, halt)) => return (Err(error), halt),
    };
    (run_bash(&canonical, ctx, shell).await, false)
}

pub(super) async fn run_bash(
    input: &Value,
    ctx: ToolContext,
    shell: String,
) -> anyhow::Result<tools::ToolResult> {
    let input = input.clone();
    crate::blocking::spawn_blocking(move || {
        crate::bot_seam::hooks().guarded("bash", &input, &ctx.directory, &|| {
            tools::bash::execute_with_shell(&input, &ctx, &shell)
        })
    })
    .await
    .unwrap_or_else(|error| Err(anyhow::anyhow!("tool task failed: {error}")))
}

pub(super) fn finish_tool_part(
    state: &AppState,
    directory: &str,
    session_id: &str,
    assistant_id: &str,
    invocation: &ToolInvocation,
    result: anyhow::Result<tools::ToolResult>,
) {
    let start = session::stored_part(state, directory, &invocation.part_id)
        .filter(|part| part.get("messageId").and_then(Value::as_str) == Some(assistant_id))
        .and_then(|part| part.get("state")?.get("time")?.get("start").cloned())
        .unwrap_or_else(|| json!(clock::now_ms()));
    crate::policy_block::observe_result(session_id, &result);
    let latency_ms = crate::tool_execution_audit::elapsed_ms(start.as_u64(), clock::now_ms());
    crate::tool_execution_audit::record(
        directory,
        session_id,
        &invocation.name,
        &result,
        latency_ms,
    );

    let state_value = match result {
        Ok(tool_result) => {
            let redacted = crate::security_seam::hooks().redact_tool_output(tool_result.output);
            if redacted.len() > tools::output_cap::MAX_TOOL_OUTPUT_BYTES {
                tracing::warn!(
                    session_id,
                    tool = %invocation.name,
                    output_bytes = redacted.len(),
                    cap_bytes = tools::output_cap::MAX_TOOL_OUTPUT_BYTES,
                    "a tool output was over the cap and was cut before it reached the model"
                );
            }
            let output = tools::output_cap::cap_tool_output(redacted);
            json!({
                "status": "completed",
                "input": invocation.input,
                "output": output,
                "metadata": tool_result.metadata,
                "title": tool_result.title,
                "time": { "start": start, "end": clock::now_ms() },
            })
        }
        Err(error) => {
            crate::tool_refusal::failed_state(&invocation.input, &error, start, clock::now_ms())
        }
    };

    let part = json!({
        "id": invocation.part_id,
        "messageId": assistant_id,
        "sessionId": session_id,
        "type": "tool",
        "tool": invocation.name,
        "callId": invocation.call_id,
        "state": state_value,
    });
    session::update_part(state, directory, &part, None);
}

pub(super) async fn run_gateway_step(
    state: &AppState,
    directory: &str,
    session_id: &str,
    assistant_id: &str,
    config: &GatewayConfig,
    request: &Value,
    abort_token: tokio_util::sync::CancellationToken,
) -> model_stream::StreamOutcome {
    if let Some(refusal) = crate::repository_index::index_failure(directory, &abort_token).await {
        return refusal;
    }
    let (tx, rx) = mpsc::channel(256);
    let client = state.client.clone();
    let base_url = config.base_url.clone();
    let token = config.token.clone();
    let body = request.clone();
    let stop = abort_token.clone();
    tokio::spawn(async move {
        tokio::select! {
            biased;
            () = stop.cancelled() => {}
            _ = gateway::stream_turn(&client, &base_url, &token, &body, tx) => {}
        }
    });
    model_stream::consume_stream(state, directory, session_id, assistant_id, rx, abort_token).await
}

#[cfg(test)]
#[path = "interaction_gate_tests.rs"]
mod interaction_gate_tests;
