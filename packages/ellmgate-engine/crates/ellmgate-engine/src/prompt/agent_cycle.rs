use super::gate_step::{CompactionContext, GateStep, apply_gate};
use super::*;

fn publish_turn_cancelled(
    directory: &str,
    session_id: &str,
    assistant_id: &str,
    assistant: &mut Value,
) {
    let error = json!({ "name": crate::turn_gate::TURN_CANCELLED_ERROR_NAME, "data": { "message": "aborted" } });
    if let Value::Object(map) = assistant {
        map.insert(String::from("error"), error.clone());
    }
    crate::event_hub::publish(
        directory,
        crate::event_kind::EventKind::TurnFailed,
        json!({ "sessionId": session_id, "messageId": assistant_id, "error": error }),
    );
}

pub(crate) async fn drive_session(
    state: &AppState,
    directory: &str,
    session_id: &str,
    worktree: &str,
    cwd: &str,
) -> anyhow::Result<Value> {
    drive_session_for_client(state, directory, session_id, worktree, cwd, None).await
}

#[cfg(test)]
pub(crate) async fn drive_session_with_limits(
    state: &AppState,
    directory: &str,
    session_id: &str,
    worktree: &str,
    cwd: &str,
    limits: crate::delegation::TurnLimits,
) -> anyhow::Result<Value> {
    drive_limited(state, directory, (session_id, worktree, cwd), None, limits).await
}

pub(super) async fn drive_session_for_client(
    state: &AppState,
    directory: &str,
    session_id: &str,
    worktree: &str,
    cwd: &str,
    client: Option<ellmgate_engine_config::ClientApp>,
) -> anyhow::Result<Value> {
    drive_limited(
        state,
        directory,
        (session_id, worktree, cwd),
        client,
        crate::delegation::TurnLimits::default(),
    )
    .await
}

async fn drive_limited(
    state: &AppState,
    directory: &str,
    place: (&str, &str, &str),
    client: Option<ellmgate_engine_config::ClientApp>,
    limits: crate::delegation::TurnLimits,
) -> anyhow::Result<Value> {
    let (session_id, worktree, cwd) = place;
    let mut clock = crate::turn_timing::PhaseClock::start("turn", session_id);
    let history = session::assemble_messages(state, directory, session_id);
    clock.mark("history");
    let last_user = last_user_message(&history)?;
    let last_info = last_user.get("info").cloned().unwrap_or(Value::Null);
    let agent = crate::agent_controls::requested_or_default(
        directory,
        last_info.get("agent").and_then(Value::as_str),
        None,
    );
    let resolved_agent = Some(crate::turn_gate::gate_agent_available(
        directory, session_id, &agent,
    )?);
    let limits = harness_step::turn_limits(session_id, &agent, limits);
    let routing = turn_routing(state, directory, session_id, &last_user);
    let agent_settings = crate::agent_request::gated_settings(
        directory,
        session_id,
        resolved_agent.as_ref(),
        &last_info,
        &routing,
    )
    .await?;
    clock.mark("agent_settings");
    let config = gateway_config()?;
    clock.mark("gateway_config");
    let model =
        agent_settings.effective_model(last_info.get("model").cloned().unwrap_or(Value::Null));
    let parent_id = last_info
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();

    let _lease = crate::store::turn_lease::begin(
        &state.storage,
        &crate::store::workspace_of(directory),
        session_id,
    )?;
    if let Some(ran) =
        crate::improvement::run_instead(state, directory, session_id, &agent, (worktree, cwd)).await
    {
        return ran;
    }

    crate::policy_block::begin_turn(state, directory, session_id);

    if is_compaction_request(&last_user) {
        return crate::compaction::run_compaction(
            state, directory, session_id, worktree, cwd, &parent_id, true,
        )
        .await;
    }

    session::ensure_fallback_title(state, directory, session_id, &history);
    clock.mark("fallback_title");

    let (provider_id, model_id) = resolve_model_ids(&model);
    let agent_settings = agent_settings.for_model(directory, &provider_id, &model_id);
    let turn_effort =
        crate::agent_controls::turn_effort_for(directory, &provider_id, &model_id, &last_info);
    clock.mark("model_settings");

    let mut assistant = create_assistant_message(
        state,
        directory,
        &AssistantSeed {
            session_id,
            worktree,
            cwd,
            parent_id: &parent_id,
            agent: &agent,
            model: &model,
        },
    );
    let assistant_id = assistant
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();

    let gateway_session_id = id_mint::gateway_session_id(
        &crate::runtime_auth::gateway_principal(&state.storage)
            .map_err(crate::turn_gate::TurnRefused)?,
        session_id,
    );
    clock.mark("assistant_message");
    let mcp_inventory =
        crate::mcp_client::inventory_for(&state.client, crate::gateway_persona::for_agent(&agent))
            .await;
    clock.mark("mcp_inventory");
    let mcp_endpoint = crate::gateway::endpoint();
    let mut tree_watch = crate::delegation::TreeWatch::start();
    let (ruleset, agent_only_ruleset) = session_rulesets(state, directory, session_id, &agent);
    let _scope = crate::delegation::ScopeLease::new(session_id);
    let TurnTools {
        tool_defs,
        declarative_keys,
        mcp_keys,
    } = session_turn_tools(
        &ToolRequest {
            directory,
            session_id,
            agent: &agent,
        },
        &mcp_inventory,
        client,
    );
    let offered = unoffered_tools::OfferedTools::of(&tool_defs);
    let offers_session_view = tool_defs.iter().any(|definition| {
        definition.pointer("/function/name").and_then(Value::as_str)
            == Some(tools::session_view::NAME)
    });
    crate::protected_locations::begin_turn(session_id);
    let mut policy_blocks = crate::policy_block::TurnBlocks::begin(
        crate::policy_block::BlockSettings::current(),
        directory,
        session_id,
        crate::policy_block::root_session(state, directory, session_id),
    );
    clock.mark("tools_and_rules");
    crate::agents_md::sync_before_turn(directory).await;
    clock.mark("agents_md");
    let system = turn_system_prompt(
        state,
        TurnPromptScope {
            session_id,
            model_id: &model_id,
            provider_id: &provider_id,
            directory,
            cwd,
            agent: &agent,
            agent_prompt: resolved_agent
                .as_ref()
                .and_then(|value| value.get("prompt"))
                .and_then(Value::as_str),
            offered: &crate::turn_tools::names(&tool_defs),
        },
        &mut clock,
    );
    let preview_scope = crate::office_preview::Scope {
        directory: directory.to_string(),
        session_id: session_id.to_string(),
        cwd: cwd.to_string(),
        agent: agent.to_string(),
        provider_id: provider_id.clone(),
        model_id: model_id.clone(),
    };
    let mut abort_token = crate::abort::register(session_id);
    let cost_table = crate::providers::model_cost(directory, &provider_id, &model_id);
    let model_limit = crate::providers::model_limit(directory, &provider_id, &model_id);
    clock.mark("model_catalog");
    let snapshots = step_snapshot::StepSnapshots::open(state, worktree, directory).await;
    clock.mark("snapshot_store");
    let mut usage = step_usage::StepUsage::default();

    let mut step: i64 = 0;
    let mut last_compaction_step: i64 = -10;
    let mut last_rate_limit: Option<ellmgate_gateway_api::turn_events::RateLimitSnapshot> = None;
    let mut repeat_tracker = crate::repeat_guard::RepeatTracker::default();
    let repeat_gate = crate::repeat_guard::RepeatGate {
        directory,
        session_id,
        ruleset: &ruleset,
        agent_ruleset: &agent_only_ruleset,
    };

    session::set_status(directory, session_id, "busy");
    let step_place = harness_step::StepPlace {
        state,
        directory,
        session_id,
        agent: &agent,
        worktree,
        cwd,
        assistant_id: &assistant_id,
        offered: &offered,
    };

    loop {
        step += 1;
        if harness_step::out_of_steps(&step_place, &mut tree_watch, &limits, step, &mut assistant) {
            break;
        }
        if step > 1 {
            clock = crate::turn_timing::PhaseClock::start("step", session_id);
        }

        if let Some(reason) = crate::heartbeat::block_reason() {
            let payload = crate::api_v1::turn_error::license_blocked(reason);
            crate::event_hub::publish(
                directory,
                crate::event_kind::EventKind::TurnFailed,
                json!({ "sessionId": session_id, "error": payload }),
            );
            break;
        }

        let history = crate::compaction::since_last_summary(session::assemble_messages(
            state, directory, session_id,
        ));
        clock.mark("step_history");
        let last_finished = last_finished_assistant(&history, &assistant_id);
        let last_finished_tokens =
            last_finished.and_then(|message| message.get("info")?.get("tokens"));
        let last_finished_is_summary = is_summary_message(last_finished);

        if let Some(error) = auto_off_overflow_error(
            &history,
            &assistant_id,
            crate::compaction::compaction_auto_enabled(directory),
            crate::config_get::compaction_auto_disabled_by_organisation(),
            &model_limit,
        ) {
            tracing::info!(
                session_id,
                step,
                model = %model_id,
                provider = %provider_id,
                limit = %model_limit,
                "context overflow with automatic compaction turned off"
            );
            if let Value::Object(map) = &mut assistant {
                map.insert(String::from("error"), error.clone());
            }
            crate::event_hub::publish(
                directory,
                crate::event_kind::EventKind::TurnFailed,
                json!({ "sessionId": session_id, "messageId": assistant_id, "error": error }),
            );
            break;
        }

        let threshold = crate::compaction::compaction_threshold(directory);
        if !last_finished_is_summary
            && step - last_compaction_step > 2
            && last_finished_tokens.is_some_and(|tokens| {
                crate::compaction::context_exhausted(directory, tokens, &model_limit)
            })
        {
            let gate = crate::compaction::session_auto_compaction_gate(
                session_id,
                last_finished_tokens,
                &model_limit,
                crate::compaction::ContextCheck::Real,
                threshold,
            );
            let real_tokens = last_finished_tokens.cloned().unwrap_or(Value::Null);
            tracing::info!(
                session_id,
                step,
                model = %model_id,
                provider = %provider_id,
                tokens = %real_tokens,
                limit = %model_limit,
                gate = ?gate,
                "auto-compaction: check 1 (real usage overflow) fired"
            );
            match apply_gate(
                gate,
                CompactionContext {
                    state,
                    target: AutoCompactionTarget {
                        directory,
                        session_id,
                        worktree,
                        cwd,
                        agent: &agent,
                        provider_id: &provider_id,
                        model_id: &model_id,
                    },
                    assistant_id: &assistant_id,
                    step,
                },
                &mut assistant,
            )
            .await?
            {
                GateStep::Stop => break,
                GateStep::Proceed => {}
                GateStep::Compacted => {
                    last_compaction_step = step;
                    continue;
                }
            }
        }

        clock.mark("step_checks");
        let step_start = json!({
            "id": id_mint::mint_string(crate::id_mint::EidKind::Block),
            "messageId": assistant_id,
            "sessionId": session_id,
            "type": "step-start",
        });
        session::update_part(state, directory, &step_start, None);
        let step_capture = snapshots.begin(&step_start);
        clock.mark("snapshot");

        let mut gateway_messages: Vec<Value> = system
            .iter()
            .map(|content| json!({ "role": "system", "content": content }))
            .collect();
        gateway_messages.extend(messages::to_gateway_messages(&history));

        let has_headroom = last_finished_tokens
            .map(|tokens| crate::compaction::has_headroom(tokens, &model_limit, threshold))
            .unwrap_or(false);
        if !last_finished_is_summary && !has_headroom && step - last_compaction_step > 2 {
            let estimated = crate::compaction::estimate_messages_tokens(&gateway_messages);
            if crate::compaction::estimate_exceeds_limit(directory, estimated, &model_limit) {
                let gate = crate::compaction::session_auto_compaction_gate(
                    session_id,
                    last_finished_tokens,
                    &model_limit,
                    crate::compaction::ContextCheck::Estimate,
                    threshold,
                );
                tracing::info!(
                    session_id,
                    step,
                    model = %model_id,
                    provider = %provider_id,
                    message_count = gateway_messages.len(),
                    estimated_tokens = estimated,
                    limit = %model_limit,
                    gate = ?gate,
                    "auto-compaction: check 2 (pre-flight estimate) fired"
                );
                match apply_gate(
                    gate,
                    CompactionContext {
                        state,
                        target: AutoCompactionTarget {
                            directory,
                            session_id,
                            worktree,
                            cwd,
                            agent: &agent,
                            provider_id: &provider_id,
                            model_id: &model_id,
                        },
                        assistant_id: &assistant_id,
                        step,
                    },
                    &mut assistant,
                )
                .await?
                {
                    GateStep::Stop => break,
                    GateStep::Proceed => {}
                    GateStep::Compacted => {
                        last_compaction_step = step;
                        continue;
                    }
                }
            }
        }

        let estimated_tokens = crate::compaction::estimate_messages_tokens(&gateway_messages);
        pace_for_rate_limit(
            directory,
            session_id,
            step,
            &last_rate_limit,
            estimated_tokens,
        )
        .await;
        clock.mark("request_ready");

        tracing::info!(
            session_id,
            step,
            model = %model_id,
            provider = %provider_id,
            message_count = gateway_messages.len(),
            estimated_tokens,
            "engine: sending turn to gateway"
        );

        let files = match crate::turn_attachments::turn_files(&history) {
            Ok(files) => files,
            Err(refusal) => {
                let error = crate::api_v1::turn_error::stream_failure(
                    Some(ellmgate_engine_api::turn_error::TurnErrorCode::AttachmentRefused),
                    refusal.message(),
                    directory,
                );
                if let Value::Object(map) = &mut assistant {
                    map.insert(String::from("error"), error.clone());
                }
                crate::event_hub::publish(
                    directory,
                    crate::event_kind::EventKind::TurnFailed,
                    json!({ "sessionId": session_id, "messageId": assistant_id, "error": error }),
                );
                break;
            }
        };

        let mut request = Map::new();
        request.insert(
            String::from(crate::gateway::TURN_SESSION_FIELD),
            json!(gateway_session_id),
        );
        request.insert(String::from("model"), json!(model_id));
        if !provider_id.is_empty() {
            request.insert(String::from("providerId"), json!(provider_id));
        }
        if let Some(persona) = crate::gateway_persona::for_agent(&agent) {
            request.insert(
                String::from(crate::gateway_persona::PERSONA_NAME_FIELD),
                json!(persona),
            );
        }
        let request_messages: Vec<Value> = system
            .iter()
            .map(|content| json!({ "role": "system", "content": content }))
            .chain(messages::to_gateway_messages_with_files(
                &history,
                &files.by_message,
            ))
            .collect();
        request.insert(String::from("messages"), Value::Array(request_messages));
        if files.omitted > 0 {
            request.insert(String::from("omittedAttachments"), json!(files.omitted));
        }
        if !tool_defs.is_empty() {
            request.insert(String::from("tools"), Value::Array(tool_defs.clone()));
            request.insert(String::from("toolChoice"), json!("auto"));
        }
        if let Some(effort) = turn_effort.as_deref() {
            request.insert(String::from("reasoningEffort"), json!(effort));
        }
        let request = Value::Object(agent_settings.with_sampling(request));

        let mut outcome = run_gateway_step(
            state,
            directory,
            session_id,
            &assistant_id,
            &config,
            &request,
            abort_token.clone(),
        )
        .await;

        if outcome.unauthorized.is_some() {
            match gateway_config() {
                Ok(fresh_config) if fresh_config.token != config.token => {
                    tracing::warn!(
                        session_id,
                        step,
                        "gateway rejected the request as unauthorized -- retrying once with a freshly read session token"
                    );
                    outcome = run_gateway_step(
                        state,
                        directory,
                        session_id,
                        &assistant_id,
                        &fresh_config,
                        &request,
                        abort_token.clone(),
                    )
                    .await;
                }
                _ => {}
            }
        }
        last_rate_limit = outcome.rate_limit;
        crate::office_preview::retire(state, directory, session_id);

        if outcome.aborted {
            if let Some(fresh) = crate::abort::take_steer(session_id) {
                abort_token = fresh;
                continue;
            }
            publish_turn_cancelled(directory, session_id, &assistant_id, &mut assistant);
            break;
        }

        if let Some(rejection) = outcome.unauthorized {
            let error = crate::gateway_failure::auth_error(rejection);
            if let Value::Object(map) = &mut assistant {
                map.insert(String::from("error"), error.clone());
            }
            crate::event_hub::publish(
                directory,
                crate::event_kind::EventKind::TurnFailed,
                json!({ "sessionId": session_id, "messageId": assistant_id, "error": error }),
            );
            break;
        }

        if let Some(message) = &outcome.error {
            let error = if let Some(structured) = &outcome.session_error {
                structured.clone()
            } else {
                crate::api_v1::turn_error::stream_failure(outcome.error_code, message, directory)
            };
            if let Value::Object(map) = &mut assistant {
                map.insert(String::from("error"), error.clone());
            }
            crate::event_hub::publish(
                directory,
                crate::event_kind::EventKind::TurnFailed,
                json!({ "sessionId": session_id, "messageId": assistant_id, "error": error }),
            );
            break;
        }

        let tokens = outcome.usage.as_ref().map(usage_tokens);
        if let Some(step_tokens) = &tokens {
            crate::compaction::record_step_usage(session_id, step_tokens, &model_limit, threshold);
        }
        let step_cost = tokens
            .as_ref()
            .map_or(0.0, |step| usage.record(&cost_table, step));
        let (turn_cost, turn_tokens) = usage.totals();
        if let Value::Object(map) = &mut assistant {
            map.insert(String::from("finish"), json!(outcome.finish_reason));
            map.insert(String::from("tokens"), turn_tokens.clone());
            map.insert(String::from("cost"), json!(turn_cost));
        }
        session::update_message(state, directory, &assistant);

        let mut halt_after_reject = false;
        let mut step_changes_files = false;

        for invocation in &outcome.tool_calls {
            if policy_blocks.absorb(&ruleset).is_some() {
                finish_tool_part(
                    state,
                    directory,
                    session_id,
                    &assistant_id,
                    invocation,
                    Err(crate::tool_refusal::not_run_by_policy()),
                );
                continue;
            }
            if invocation.name == tools::session_view::NAME && !offers_session_view {
                finish_tool_part(
                    state,
                    directory,
                    session_id,
                    &assistant_id,
                    invocation,
                    Err(anyhow::anyhow!("The session view tool is unavailable")),
                );
                continue;
            }
            step_changes_files |= step_snapshot::changes_files(&invocation.name);
            if crate::abort::stop_requested(&abort_token, session_id)
                || !snapshots
                    .ready_for_tool(&step_capture, &invocation.name, &abort_token, session_id)
                    .await
            {
                finish_tool_part(
                    state,
                    directory,
                    session_id,
                    &assistant_id,
                    invocation,
                    Err(crate::tool_execution_audit::stopped_before_run()),
                );
                continue;
            }
            let ctx = ToolContext {
                session_id: session_id.to_string(),
                message_id: assistant_id.clone(),
                worktree: worktree.to_string(),
                cwd: crate::session_cwd::get(session_id, cwd),
                directory: directory.to_string(),
            };
            let (tracker, screened) = crate::repeat_guard::screen(
                &repeat_gate,
                repeat_tracker,
                &invocation.name,
                &invocation.input,
            )
            .await;
            repeat_tracker = tracker;
            if let Err((error, halt)) = screened {
                halt_after_reject |= halt;
                finish_tool_part(
                    state,
                    directory,
                    session_id,
                    &assistant_id,
                    invocation,
                    Err(error),
                );
                continue;
            }
            let mcp_server = mcp_inventory
                .tool(&invocation.name)
                .map(|tool| tool.server_name.as_str());
            let gateway_tool = mcp_keys.contains(&invocation.name);
            if let Some(refused) =
                harness_step::refused_call(&step_place, invocation, mcp_server, gateway_tool).await
            {
                finish_tool_part(
                    state,
                    directory,
                    session_id,
                    &assistant_id,
                    invocation,
                    Err(refused),
                );
                continue;
            }
            let interaction_gate = GateContext {
                directory,
                session_id,
                ruleset: &ruleset,
                agent_ruleset: &agent_only_ruleset,
            };
            if is_interaction_tool(&invocation.name)
                && let Some(denied) = interaction_refusal(&interaction_gate, &invocation.name).await
            {
                finish_tool_part(
                    state,
                    directory,
                    session_id,
                    &assistant_id,
                    invocation,
                    Err(denied),
                );
                continue;
            }
            if tools::question_tool::is_question(&invocation.name) {
                let result = tools::question_tool::execute(
                    directory,
                    session_id,
                    &assistant_id,
                    &invocation.call_id,
                    &invocation.input,
                )
                .await;
                finish_tool_part(
                    state,
                    directory,
                    session_id,
                    &assistant_id,
                    invocation,
                    result,
                );
                continue;
            }
            if crate::mode_switch::is_mode_switch(&invocation.name) {
                let result = crate::mode_switch::execute(
                    state,
                    directory,
                    session_id,
                    &assistant_id,
                    &invocation.call_id,
                    &invocation.name,
                )
                .await;
                finish_tool_part(
                    state,
                    directory,
                    session_id,
                    &assistant_id,
                    invocation,
                    result,
                );
                continue;
            }
            if crate::tools::task_teammate::is_task_or_teammate(&invocation.name) {
                type ToolFuture<'a> = std::pin::Pin<
                    Box<
                        dyn std::future::Future<Output = anyhow::Result<tools::ToolResult>>
                            + Send
                            + 'a,
                    >,
                >;
                let future: ToolFuture<'_> = if invocation.name == "teammate" {
                    Box::pin(crate::tools::task_teammate::execute_teammate(
                        state,
                        directory,
                        session_id,
                        worktree,
                        cwd,
                        &assistant_id,
                        &invocation.input,
                    ))
                } else {
                    Box::pin(crate::tools::task_teammate::execute_task(
                        state,
                        directory,
                        session_id,
                        worktree,
                        cwd,
                        &assistant_id,
                        &invocation.input,
                    ))
                };
                let result = future.await;
                finish_tool_part(
                    state,
                    directory,
                    session_id,
                    &assistant_id,
                    invocation,
                    result,
                );
                continue;
            }
            if declarative_keys.contains(&invocation.name) {
                let (result, halt) = dispatch_declarative_tool(
                    directory,
                    session_id,
                    &invocation.name,
                    &invocation.input,
                    &ruleset,
                    &agent_only_ruleset,
                )
                .await;
                halt_after_reject |= halt;
                finish_tool_part(
                    state,
                    directory,
                    session_id,
                    &assistant_id,
                    invocation,
                    result,
                );
                continue;
            }
            if mcp_keys.contains(&invocation.name) {
                let (result, halt) = tokio::select! {
                    biased;
                    () = crate::abort::stopped(&abort_token, session_id) => {
                        (Err(crate::tool_execution_audit::stopped_while_running()), false)
                    }
                    dispatched = dispatch_mcp_tool(
                        McpCall {
                            client: &state.client,
                            endpoint: mcp_endpoint.as_ref(),
                            inventory: &mcp_inventory,
                            directory,
                            session_id,
                            ruleset: &ruleset,
                            agent_ruleset: &agent_only_ruleset,
                        },
                        &invocation.name,
                        &invocation.input,
                    ) => dispatched,
                };
                halt_after_reject |= halt;
                finish_tool_part(
                    state,
                    directory,
                    session_id,
                    &assistant_id,
                    invocation,
                    result,
                );
                continue;
            }
            if invocation.name == "bash" {
                let (result, halt) = dispatch_bash_tool(
                    directory,
                    session_id,
                    &invocation.input,
                    &ruleset,
                    &agent_only_ruleset,
                    ctx,
                )
                .await;
                halt_after_reject |= halt;
                finish_tool_part(
                    state,
                    directory,
                    session_id,
                    &assistant_id,
                    invocation,
                    result,
                );
                continue;
            }
            let external_gate = GateContext {
                directory,
                session_id,
                ruleset: &ruleset,
                agent_ruleset: &agent_only_ruleset,
            };
            let canonical_input = match authorise_external_directory(
                &external_gate,
                &invocation.name,
                &invocation.input,
                &ctx,
            )
            .await
            {
                Ok(canonical) => canonical,
                Err((error, halt)) => {
                    halt_after_reject |= halt;
                    finish_tool_part(
                        state,
                        directory,
                        session_id,
                        &assistant_id,
                        invocation,
                        Err(error),
                    );
                    continue;
                }
            };
            let call_gate = crate::capability::gate::CallGate {
                directory,
                session_id,
                ruleset: &ruleset,
                agent_ruleset: &agent_only_ruleset,
            };
            let shell = if invocation.name == "bash" {
                tools::bash::shell(directory)
            } else {
                String::new()
            };
            let decision = crate::capability::gate::authorise_call(
                &call_gate,
                &invocation.name,
                &canonical_input,
                &ctx,
                &shell,
            )
            .await;
            let result = match decision {
                Some(crate::permission::Decision::Allowed)
                    if invocation.name == crate::repository_index::NAME =>
                {
                    crate::repository_index::lookup(
                        directory,
                        &agent,
                        &canonical_input,
                        &abort_token,
                    )
                    .await
                }
                None if invocation.name == crate::repository_index::NAME => {
                    Err(anyhow::anyhow!("Invalid repository lookup query"))
                }
                None | Some(crate::permission::Decision::Allowed) => {
                    run_tool(&invocation.name, &canonical_input, ctx).await
                }
                Some(crate::permission::Decision::Denied(denial)) => {
                    Err(crate::tool_refusal::permission_denied_by(&denial))
                }
                Some(crate::permission::Decision::Rejected(message)) => {
                    halt_after_reject |= message.is_none();
                    Err(crate::tool_refusal::permission_rejected(message.as_deref()))
                }
            };
            let (result, preview) = crate::office_preview::after_tool(
                &preview_scope,
                &invocation.name,
                &canonical_input,
                result,
            )
            .await;
            finish_tool_part(
                state,
                directory,
                session_id,
                &assistant_id,
                invocation,
                result,
            );
            if let Some(prepared) = preview {
                crate::office_preview::post(state, &preview_scope, &prepared);
            }
        }

        let policy_end = policy_blocks.absorb(&ruleset);

        if crate::abort::stop_requested(&abort_token, session_id) {
            publish_turn_cancelled(directory, session_id, &assistant_id, &mut assistant);
            break;
        }

        let step_reason = policy_end.map_or_else(
            || outcome.finish_reason.clone(),
            |end| end.finish_reason().to_string(),
        );
        if policy_end.is_some()
            && let Value::Object(map) = &mut assistant
        {
            map.insert(String::from("finish"), json!(step_reason));
        }

        let step_finish = json!({
            "id": id_mint::mint_string(crate::id_mint::EidKind::Block),
            "messageId": assistant_id,
            "sessionId": session_id,
            "type": "step-finish",
            "reason": step_reason,
            "tokens": tokens.unwrap_or_else(|| json!({ "input": 0, "output": 0, "reasoning": 0, "cache": { "read": 0, "write": 0 } })),
            "cost": step_cost,
        });
        session::update_part(state, directory, &step_finish, None);

        let last_step =
            halt_after_reject || policy_end.is_some() || outcome.finish_reason != "tool_calls";
        let settles_in_background = last_step
            && policy_end.is_none()
            && !step_changes_files
            && step_capture.settled().is_none();
        let step_end = if settles_in_background {
            snapshots.finish_unchanged(&step_capture, &step_finish)
        } else {
            snapshots.finish(&step_capture, &step_finish)
        };
        if !settles_in_background
            && !step_snapshot::settled_unless_stopped(&step_end, &abort_token, session_id).await
        {
            publish_turn_cancelled(directory, session_id, &assistant_id, &mut assistant);
            break;
        }
        let step_end = harness_step::StepEnd {
            last_step,
            halted: halt_after_reject || policy_end.is_some(),
            files_changed: step_changes_files,
            calls: &outcome.tool_calls,
        };
        if harness_step::ends_turn(&step_place, &abort_token, step_end).await {
            break;
        }
    }

    if let Some(end) = policy_blocks.ended()
        && !crate::abort::stop_requested(&abort_token, session_id)
    {
        crate::policy_block::finish(state, directory, session_id, &assistant_id, end);
    }
    crate::abort::clear(session_id);
    let (cost, tokens) = usage.totals();
    let finished = finish_turn(
        state,
        directory,
        session_id,
        assistant,
        &assistant_id,
        TurnTotals {
            steps: step,
            cost,
            tokens,
        },
    );
    crate::run_usage::settle(state, directory, session_id).await;
    Ok(finished)
}
