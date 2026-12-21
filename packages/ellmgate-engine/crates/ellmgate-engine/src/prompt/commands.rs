use super::*;

pub async fn session_prompt_async(
    State(state): State<AppState>,
    Path(session_id): Path<String>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Response {
    let mut clock = crate::turn_timing::PhaseClock::start("prompt", &session_id);
    let directory = config::request_directory(&headers);
    crate::project::warm_project_id(&directory).await;
    let worktree = crate::project::worktree_off_runtime(&directory).await;
    let cwd = resolve_session_cwd(&directory, &worktree, &session_id);
    clock.mark("worktree");
    let input: Value = if body.is_empty() {
        json!({})
    } else {
        serde_json::from_slice(&body).unwrap_or_else(|_| json!({}))
    };
    if let Err(rejection) = crate::ids::message_input(&input) {
        return rejection.into_response();
    }
    let input = with_resolved_agent(&directory, &headers, input).await;

    if let Some(refusal) = crate::prompt_gate::prompt_refusal(&directory, &input).await {
        return refusal.into_response();
    }
    clock.mark("turn_gate");

    if let crate::PromptPreflight::Block(block) =
        crate::security_seam::hooks().prompt_preflight(&directory, &session_id, &input)
    {
        return block.api_error().into_response();
    }
    clock.mark("security_preflight");

    if let Some(rejection) = proposed_id_refusal(&state, &input) {
        return rejection;
    }
    let lease = match begin_turn(&state, &directory, &session_id) {
        Ok(lease) => lease,
        Err(refusal) => return refusal.into_response(),
    };
    session::cleanup_revert(&state, &directory, &session_id);
    clock.mark("cleanup_revert");
    let message = create_user_message(&state, &directory, &session_id, &input);
    session::touch(&state, &directory, &session_id);
    clock.mark("user_message");

    if input.get("noReply").and_then(Value::as_bool) != Some(true) {
        let state = state.clone();
        let client = crate::agent_controls::request_client(&headers);
        tokio::spawn(async move {
            let _lease = lease;
            if let Err(error) =
                drive_session_for_client(&state, &directory, &session_id, &worktree, &cwd, client)
                    .await
            {
                if crate::turn_gate::refusal_of(&error).is_none() {
                    tracing::warn!(error = %error, "a turn failed while it ran");
                    let payload = json!({ "name": "TurnFailed", "data": {} });
                    crate::event_hub::publish(
                        &directory,
                        crate::event_kind::EventKind::TurnFailed,
                        json!({ "sessionId": session_id, "error": payload }),
                    );
                }
                session::set_idle(&state, &directory, &session_id);
            }
        });
    }

    Json(message).into_response()
}

pub async fn session_steer(
    State(state): State<AppState>,
    Path(session_id): Path<String>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Response {
    let directory = config::request_directory(&headers);
    let input: Value = if body.is_empty() {
        json!({})
    } else {
        serde_json::from_slice(&body).unwrap_or_else(|_| json!({}))
    };
    if let Err(rejection) = crate::ids::message_input(&input) {
        return rejection.into_response();
    }

    if let Some(refusal) = crate::prompt_gate::steer_refusal(&directory, &input).await {
        return refusal.into_response();
    }

    if let crate::PromptPreflight::Block(block) =
        crate::security_seam::hooks().prompt_preflight(&directory, &session_id, &input)
    {
        return block.api_error().into_response();
    }

    let message = create_user_message(&state, &directory, &session_id, &input);
    session::touch(&state, &directory, &session_id);
    crate::abort::steer(&session_id);
    Json(message).into_response()
}

pub(super) fn command_invocation(command: &str, arguments: &str) -> String {
    let trimmed = arguments.trim();
    if trimmed.is_empty() {
        format!("/{command}")
    } else {
        format!("/{command} {trimmed}")
    }
}

fn planned_prompt(cmd: &Value, arguments: &str) -> String {
    let template = cmd.get("template").and_then(Value::as_str).unwrap_or("");
    template::substitute_placeholders(
        template,
        &template::parse_command_args(arguments),
        arguments,
    )
    .trim()
    .to_string()
}

pub(super) fn command_preflight_input(
    command_name: &str,
    arguments: &str,
    prompt: &str,
    input: &Value,
) -> Value {
    let mut parts = vec![
        json!({ "type": "text", "text": command_invocation(command_name, arguments) }),
        json!({ "type": "text", "text": prompt }),
    ];
    if let Some(attachments) = input.get("parts").and_then(Value::as_array) {
        parts.extend(attachments.iter().cloned());
    }
    json!({ "parts": parts })
}

pub(crate) fn rendered_command_refusal(
    directory: &str,
    session_id: &str,
    planned: &str,
    rendered: &str,
    rendered_input: &Value,
) -> Option<crate::security_seam::PreflightBlock> {
    if planned == rendered {
        return None;
    }
    match crate::security_seam::hooks().prompt_preflight(directory, session_id, rendered_input) {
        crate::PromptPreflight::Block(block) => Some(block),
        crate::PromptPreflight::Proceed => None,
    }
}

pub(crate) fn command_turn_error(failure: &CommandFailure) -> Option<Value> {
    match failure {
        CommandFailure::Failed(_) => Some(json!({ "name": "TurnFailed", "data": {} })),
        CommandFailure::DlpBlocked(block) => Some(json!({
            "name": "DlpBlocked",
            "data": { "reason": block.reason() }
        })),
        CommandFailure::NotFound(_) | CommandFailure::Refused(_) => None,
    }
}

pub(super) fn split_model(spec: &str) -> (String, String) {
    match spec.split_once('/') {
        Some((provider, model)) => (provider.to_string(), model.to_string()),
        None => (String::new(), spec.to_string()),
    }
}

pub(super) struct CommandPlan {
    command_name: String,
    arguments: String,
    planned_prompt: String,
    cmd: Value,
    input_agent: String,
    agent_name: String,
    is_subtask: bool,
    user_provider: String,
    user_model: String,
}

pub(super) async fn plan_command(
    state: &AppState,
    directory: &str,
    session_id: &str,
    input: &Value,
) -> Result<CommandPlan, CommandFailure> {
    let command_name = input
        .get("command")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let arguments = input
        .get("arguments")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();

    let Some(cmd) = crate::command::command_get(directory, &command_name) else {
        return Err(CommandFailure::NotFound(command_name));
    };

    let input_agent = crate::agent_controls::requested_or_default(
        directory,
        input.get("agent").and_then(Value::as_str),
        None,
    );
    let agent_name = cmd
        .get("agent")
        .and_then(Value::as_str)
        .filter(|name| !name.trim().is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| input_agent.clone());
    if crate::agent::agent_get(directory, &agent_name).is_none() {
        return Err(CommandFailure::Refused(
            crate::turn_gate::Refusal::AgentNotAvailable,
        ));
    }
    if !crate::agent_controls::variant_permitted(
        crate::agent_controls::managed_effort_policy().as_ref(),
        crate::agent_controls::requested_variant(input),
    ) {
        return Err(CommandFailure::Refused(
            crate::turn_gate::Refusal::EffortNotPermitted,
        ));
    }

    let (task_provider, task_model) = if let Some(model) = cmd.get("model").and_then(Value::as_str)
    {
        split_model(model)
    } else if let Some(model) = input.get("model").and_then(Value::as_str) {
        split_model(model)
    } else {
        session::last_model(state, directory, session_id)
    };

    let is_subtask = cmd.get("subtask").and_then(Value::as_bool).unwrap_or(false);
    let (user_provider, user_model) = if is_subtask {
        match input.get("model").and_then(Value::as_str) {
            Some(model) => split_model(model),
            None => session::last_model(state, directory, session_id),
        }
    } else {
        (task_provider.clone(), task_model.clone())
    };
    if let Some(refusal) = crate::prompt_gate::command_refusal(
        directory,
        (&task_provider, &task_model),
        (&user_provider, &user_model),
    )
    .await
    {
        return Err(CommandFailure::Refused(refusal));
    }

    let planned_prompt = planned_prompt(&cmd, &arguments);
    Ok(CommandPlan {
        command_name,
        arguments,
        planned_prompt,
        cmd,
        input_agent,
        agent_name,
        is_subtask,
        user_provider,
        user_model,
    })
}

pub(super) async fn run_command(
    state: &AppState,
    directory: &str,
    worktree: &str,
    cwd: &str,
    session_id: &str,
    input: &Value,
    plan: CommandPlan,
) -> Result<Value, CommandFailure> {
    let CommandPlan {
        command_name,
        arguments,
        planned_prompt,
        cmd,
        input_agent,
        agent_name,
        is_subtask,
        user_provider,
        user_model,
    } = plan;
    let template_command = cmd.get("template").and_then(Value::as_str).unwrap_or("");
    let (ruleset, agent_ruleset) = session_rulesets(state, directory, session_id, &agent_name);
    let _scope = crate::delegation::ScopeLease::new(session_id);
    crate::protected_locations::begin_turn(session_id);
    let block_context = template::BlockContext {
        gate: GateContext {
            directory,
            session_id,
            ruleset: &ruleset,
            agent_ruleset: &agent_ruleset,
        },
        worktree,
        cwd,
    };
    let expanded = template::render(template_command, &arguments, &block_context).await;
    let template = expanded.trim().to_string();
    let rendered_input = command_preflight_input(&command_name, &arguments, &template, input);
    if let Some(block) = rendered_command_refusal(
        directory,
        session_id,
        &planned_prompt,
        &template,
        &rendered_input,
    ) {
        return Err(CommandFailure::DlpBlocked(block));
    }

    if is_subtask {
        let command = subtask_command::SubtaskCommand {
            name: command_name,
            arguments,
            agent: agent_name,
            description: cmd
                .get("description")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            prompt: template,
        };
        let turn = subtask_command::SubtaskTurn {
            directory,
            worktree,
            cwd,
            session_id,
            user_agent: &input_agent,
            user_model: json!({ "providerId": user_provider, "modelId": user_model }),
            input,
        };
        return subtask_command::run_subtask_command(state, &command, &turn).await;
    }

    let parts: Vec<Value> = {
        let mut invocation = json!({
            "type": "text",
            "text": command_invocation(&command_name, &arguments),
            "ignored": true,
        });
        if let Some(part_id) = input.get("invocationPartID").and_then(Value::as_str)
            && let Value::Object(map) = &mut invocation
        {
            map.insert(String::from("id"), Value::String(part_id.to_string()));
        }
        let mut built = vec![
            invocation,
            json!({ "type": "text", "text": template, "synthetic": true }),
        ];
        if let Some(attachments) = input.get("parts").and_then(Value::as_array) {
            built.extend(attachments.iter().cloned());
        }
        built
    };

    let user_agent = agent_name.clone();
    let mut message_input = json!({
        "agent": user_agent,
        "model": { "providerId": user_provider, "modelId": user_model },
        "parts": parts,
    });
    if let Some(message_id) = input.get("messageId").and_then(Value::as_str)
        && let Value::Object(map) = &mut message_input
    {
        map.insert(
            String::from("messageId"),
            Value::String(message_id.to_string()),
        );
    }
    if let Some(variant) = input.get("variant").filter(|value| !value.is_null())
        && let Value::Object(map) = &mut message_input
    {
        map.insert(String::from("variant"), variant.clone());
    }

    session::cleanup_revert(state, directory, session_id);
    create_user_message(state, directory, session_id, &message_input);
    session::touch(state, directory, session_id);

    drive_session(state, directory, session_id, worktree, cwd)
        .await
        .map_err(CommandFailure::from)
}

pub async fn session_command(
    State(state): State<AppState>,
    Path(session_id): Path<String>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Response {
    let directory = config::request_directory(&headers);
    crate::project::warm_project_id(&directory).await;
    let worktree = crate::project::worktree_off_runtime(&directory).await;
    let cwd = resolve_session_cwd(&directory, &worktree, &session_id);
    let input: Value = if body.is_empty() {
        json!({})
    } else {
        serde_json::from_slice(&body).unwrap_or_else(|_| json!({}))
    };
    if let Err(rejection) = crate::ids::message_input(&input) {
        return rejection.into_response();
    }
    let input = with_turn_message_id(with_resolved_agent(&directory, &headers, input).await);
    let plan = match plan_command(&state, &directory, &session_id, &input).await {
        Ok(plan) => plan,
        Err(failure) => return failure.into_response(),
    };
    let planned_input = command_preflight_input(
        &plan.command_name,
        &plan.arguments,
        &plan.planned_prompt,
        &input,
    );
    if let crate::PromptPreflight::Block(block) =
        crate::security_seam::hooks().prompt_preflight(&directory, &session_id, &planned_input)
    {
        return block.api_error().into_response();
    }
    if let Some(rejection) = proposed_id_refusal(&state, &input) {
        return rejection;
    }
    let lease = match begin_turn(&state, &directory, &session_id) {
        Ok(lease) => lease,
        Err(refusal) => return refusal.into_response(),
    };
    let message_id = input.get("messageId").cloned().unwrap_or(Value::Null);
    tokio::spawn(async move {
        let _lease = lease;
        let outcome = run_command(
            &state,
            &directory,
            &worktree,
            &cwd,
            &session_id,
            &input,
            plan,
        )
        .await;
        if let Err(failure) = outcome {
            if let CommandFailure::Failed(error) = &failure {
                tracing::warn!(error = %error, "a slash command failed while it ran");
            }
            if let Some(payload) = command_turn_error(&failure) {
                crate::event_hub::publish(
                    &directory,
                    crate::event_kind::EventKind::TurnFailed,
                    json!({ "sessionId": session_id, "error": payload }),
                );
            }
            session::set_idle(&state, &directory, &session_id);
        }
    });
    Json(json!({ "id": message_id })).into_response()
}

fn with_turn_message_id(input: Value) -> Value {
    match input {
        Value::Object(mut map) if map.get("messageId").and_then(Value::as_str).is_none() => {
            map.insert(
                String::from("messageId"),
                Value::String(id_mint::mint_string(crate::id_mint::EidKind::Message)),
            );
            Value::Object(map)
        }
        other => other,
    }
}

pub(crate) struct CompactionRequest {
    pub(crate) provider_id: String,
    pub(crate) model_id: String,
    pub(crate) automatic: bool,
}

pub(crate) async fn session_summarize(
    state: AppState,
    session_id: String,
    headers: HeaderMap,
    request: CompactionRequest,
) -> Response {
    let directory = config::request_directory(&headers);
    crate::project::warm_project_id(&directory).await;
    let worktree = crate::project::worktree_off_runtime(&directory).await;
    let cwd = resolve_session_cwd(&directory, &worktree, &session_id);

    if let Some(refusal) =
        crate::prompt_gate::model_refusal(&directory, &request.provider_id, &request.model_id).await
    {
        return refusal.into_response();
    }
    let lease = match begin_turn(&state, &directory, &session_id) {
        Ok(lease) => lease,
        Err(refusal) => return refusal.into_response(),
    };

    session::cleanup_revert(&state, &directory, &session_id);

    let messages = session::assemble_messages(&state, &directory, &session_id);
    let last_user_agent = messages
        .iter()
        .rev()
        .map(|message| message.get("info").unwrap_or(&Value::Null))
        .find(|info| info.get("role").and_then(Value::as_str) == Some("user"))
        .and_then(|info| info.get("agent").and_then(Value::as_str));
    let current_agent = crate::agent_controls::requested_or_default_off_runtime(
        &directory,
        last_user_agent,
        crate::agent_controls::request_client(&headers),
    )
    .await;

    let message_id = id_mint::mint_string(crate::id_mint::EidKind::Message);
    let user_message = json!({
        "id": message_id,
        "role": "user",
        "model": { "providerId": request.provider_id, "modelId": request.model_id },
        "sessionId": session_id,
        "agent": current_agent,
        "time": { "created": clock::now_ms() },
    });
    session::update_message(&state, &directory, &user_message);
    let compaction_part = json!({
        "id": id_mint::mint_string(crate::id_mint::EidKind::Block),
        "messageId": message_id,
        "sessionId": session_id,
        "type": "compaction",
        "auto": request.automatic,
    });
    session::update_part(&state, &directory, &compaction_part, None);
    session::touch(&state, &directory, &session_id);

    tokio::spawn(async move {
        let _lease = lease;
        if let Err(error) = drive_session(&state, &directory, &session_id, &worktree, &cwd).await {
            if crate::turn_gate::refusal_of(&error).is_none() {
                tracing::warn!(error = %error, "a turn failed while it ran");
                let payload = json!({ "name": "TurnFailed", "data": {} });
                crate::event_hub::publish(
                    &directory,
                    crate::event_kind::EventKind::TurnFailed,
                    json!({ "sessionId": session_id, "error": payload }),
                );
            }
            session::set_idle(&state, &directory, &session_id);
        }
    });

    Json(json!({ "id": message_id })).into_response()
}
