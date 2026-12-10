use super::*;

pub(super) fn last_user_message(history: &[Value]) -> anyhow::Result<Value> {
    history
        .iter()
        .rev()
        .find(|message| {
            message
                .get("info")
                .and_then(|info| info.get("role"))
                .and_then(Value::as_str)
                == Some("user")
        })
        .cloned()
        .ok_or_else(|| anyhow::anyhow!("No user message found in session"))
}

pub(super) fn is_compaction_request(message: &Value) -> bool {
    message
        .get("parts")
        .and_then(Value::as_array)
        .is_some_and(|parts| {
            parts
                .iter()
                .any(|part| part.get("type").and_then(Value::as_str) == Some("compaction"))
        })
}

pub(super) fn turn_routing(
    state: &AppState,
    directory: &str,
    session_id: &str,
    last_user: &Value,
) -> crate::persona_routing::RoutingRequest {
    let is_child = session::session_record(state, directory, session_id)
        .and_then(|record| record.get("parentId").cloned())
        .is_some_and(|parent| !parent.is_null());
    let mode = if is_child {
        crate::persona_routing::RunMode::Subagent
    } else {
        crate::persona_routing::RunMode::Primary
    };
    let parts = last_user
        .get("parts")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default();
    crate::persona_routing::RoutingRequest::from_parts(parts, mode)
}

pub(super) fn resolve_model_ids(model: &Value) -> (String, String) {
    let field = |key: &str| {
        model
            .get(key)
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string()
    };
    let provider_id = field("providerId");
    let model_id = field("modelId");
    if model_id.is_empty() {
        crate::config_get::default_model().unwrap_or((provider_id, model_id))
    } else {
        (provider_id, model_id)
    }
}

pub(super) struct TurnTools {
    pub(super) tool_defs: Vec<Value>,
    pub(super) declarative_keys: std::collections::HashSet<String>,
    pub(super) mcp_keys: std::collections::HashSet<String>,
}

fn tool_name(definition: &Value) -> &str {
    definition
        .get("function")
        .and_then(|function| function.get("name"))
        .or_else(|| definition.get("name"))
        .and_then(Value::as_str)
        .unwrap_or_default()
}

pub(super) fn turn_tools(
    directory: &str,
    mcp_inventory: &crate::mcp_client::Inventory,
) -> TurnTools {
    let mut tool_defs = tools::definitions();
    tool_defs.push(tools::question_tool::definition());
    tool_defs.extend(crate::mode_switch::definitions());
    tool_defs.extend(crate::tools::task_teammate::definitions(directory));
    tool_defs.extend(crate::tools::memory_tool::definitions(directory));
    tool_defs.extend(
        crate::tool_seam::definitions(&crate::config_get::config_get_internal(directory))
            .iter()
            .map(crate::tool_seam::ExtensionToolDefinition::function),
    );
    tool_defs.extend(crate::declarative::plugins::definitions(directory));
    tool_defs.extend(mcp_inventory.definitions());
    let tool_defs = crate::bot_seam::hooks().narrow_tools(tool_defs, &|name| {
        mcp_inventory
            .tool(name)
            .map(|tool| tool.server_name.clone())
    });
    let declarative_keys: std::collections::HashSet<String> =
        crate::declarative::plugins::keys(directory)
            .into_iter()
            .collect();
    let mcp_keys: std::collections::HashSet<String> = mcp_inventory.keys().into_iter().collect();
    let elevated = crate::elevated_execution::assess();
    let tool_defs: Vec<Value> = tool_defs
        .into_iter()
        .filter(|definition| {
            let name = tool_name(definition);
            crate::elevated_execution::offered(&elevated, name, mcp_keys.contains(name))
        })
        .collect();
    let controls = crate::capability::controls::active();
    let tool_defs = if controls.is_empty() {
        tool_defs
    } else {
        tool_defs
            .into_iter()
            .filter(|definition| {
                let name = tool_name(definition);
                let external = mcp_keys.contains(name) || declarative_keys.contains(name);
                controls.offers(name, external)
            })
            .collect()
    };
    TurnTools {
        tool_defs,
        declarative_keys,
        mcp_keys,
    }
}

pub(super) struct TurnPromptScope<'a> {
    pub(super) session_id: &'a str,
    pub(super) model_id: &'a str,
    pub(super) provider_id: &'a str,
    pub(super) directory: &'a str,
    pub(super) cwd: &'a str,
    pub(super) agent_prompt: Option<&'a str>,
}

pub(super) fn turn_system_prompt(
    state: &AppState,
    scope: TurnPromptScope<'_>,
    clock: &mut crate::turn_timing::PhaseClock,
) -> Vec<String> {
    let is_git = crate::project::is_git(scope.directory);
    let system = crate::system_prompt::build(
        scope.session_id,
        scope.model_id,
        scope.provider_id,
        scope.directory,
        scope.cwd,
        is_git,
        scope.agent_prompt,
    );
    clock.mark("system_prompt");
    let system = crate::system_prompt::with_memory_block(
        system,
        crate::memory::system_prompt_block(&state.storage, scope.directory),
    );
    clock.mark("memory");
    system
}

pub(super) struct TurnTotals<'a> {
    pub(super) steps: i64,
    pub(super) cost: f64,
    pub(super) tokens: &'a Value,
}

pub(super) fn finish_turn(
    state: &AppState,
    directory: &str,
    session_id: &str,
    mut assistant: Value,
    assistant_id: &str,
    totals: TurnTotals<'_>,
) -> Value {
    if let Value::Object(map) = &mut assistant {
        let created = map
            .get("time")
            .and_then(|time| time.get("created"))
            .cloned()
            .unwrap_or(Value::Null);
        map.insert(
            String::from("time"),
            json!({ "created": created, "completed": clock::now_ms() }),
        );
    }
    session::update_message(state, directory, &assistant);
    let finish_reason = assistant.get("finish").cloned().unwrap_or(Value::Null);
    let turn_error = assistant.get("error").cloned().unwrap_or(Value::Null);
    tracing::info!(
        session_id,
        steps = totals.steps,
        finish = %finish_reason,
        error = %turn_error,
        cost = totals.cost,
        tokens = %totals.tokens,
        "engine: turn finished"
    );
    crate::compaction::trim_stale_outputs(state, directory, session_id);
    session::set_idle(state, directory, session_id);

    let parts = session::message_parts(state, directory, assistant_id);

    json!({ "info": assistant, "parts": parts })
}
