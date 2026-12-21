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

pub(super) use crate::harness::tool_name;
#[cfg(test)]
pub(super) use crate::turn_tools::assembled_tools;
#[cfg(test)]
pub(super) use crate::turn_tools::turn_tools;
pub(super) use crate::turn_tools::{ToolRequest, TurnTools, session_turn_tools};

pub(super) struct TurnPromptScope<'a> {
    pub(super) session_id: &'a str,
    pub(super) model_id: &'a str,
    pub(super) provider_id: &'a str,
    pub(super) directory: &'a str,
    pub(super) cwd: &'a str,
    pub(super) agent: &'a str,
    pub(super) agent_prompt: Option<&'a str>,
    pub(super) offered: &'a std::collections::HashSet<String>,
}

fn with_prompt_sections(system: Vec<String>, sections: Vec<String>) -> Vec<String> {
    sections.into_iter().fold(system, |system, section| {
        crate::system_prompt::with_memory_block(system, Some(section))
    })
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
    let system = with_prompt_sections(
        system,
        crate::harness::prompt::for_agent(scope.agent, scope.offered),
    );
    clock.mark("system_prompt");
    let system = crate::system_prompt::with_memory_block(
        system,
        crate::memory::system_prompt_block(&state.storage, scope.directory),
    );
    clock.mark("memory");
    crate::system_prompt::with_memory_block(
        system,
        crate::lessons::block_for_turn(state, scope.directory, scope.session_id, scope.agent),
    )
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
