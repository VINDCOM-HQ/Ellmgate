use crate::prompt_gate::CommandFailure;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use axum::response::{IntoResponse, Json, Response};
use ellmgate_gateway_api::turn_events::{RateLimitSnapshot, TurnUsage};
use serde_json::{Map, Value, json};
use tokio::sync::mpsc;

use crate::AppState;
use crate::clock;
use crate::config;
use crate::gateway;
use crate::id_mint;
use crate::messages;
use crate::model_stream::{self, ToolInvocation};
use crate::session;
use crate::tools::{self, ToolContext};

pub(crate) struct GatewayConfig {
    pub(crate) base_url: String,
    pub(crate) token: String,
}

pub(crate) fn gateway_config() -> anyhow::Result<GatewayConfig> {
    let configured = crate::bot_seam::hooks()
        .gateway_url()
        .or_else(crate::config_get::gateway_url);
    let base_url = configured
        .or_else(|| {
            crate::config::development_env("ELLMGATE_GATEWAY_URL")
                .filter(|url| !url.trim().is_empty())
        })
        .ok_or_else(|| {
            anyhow::anyhow!(
                "No gateway is configured. The admin console must provision a gateway URL."
            )
        })?;
    let token = crate::provision::read_bearer()
        .filter(|token| !token.trim().is_empty())
        .or_else(|| {
            crate::config::development_env("ELLMGATE_GATEWAY_TOKEN")
                .filter(|token| !token.trim().is_empty() && !crate::bot_mode::current().is_bot())
        })
        .ok_or_else(|| {
            anyhow::anyhow!("No session token available for the gateway. Sign in again.")
        })?;
    Ok(GatewayConfig {
        base_url: base_url.trim().trim_end_matches('/').to_string(),
        token,
    })
}

pub(crate) fn with_resolved_agent(directory: &str, headers: &HeaderMap, input: Value) -> Value {
    let agent = crate::agent_controls::requested_or_default(
        directory,
        input.get("agent").and_then(Value::as_str),
        crate::agent_controls::request_client(headers),
    );
    match input {
        Value::Object(map) => Value::Object(
            map.into_iter()
                .filter(|(key, _)| key != "agent")
                .chain(std::iter::once((String::from("agent"), json!(agent))))
                .collect(),
        ),
        other => other,
    }
}

pub(crate) fn resolve_session_cwd(directory: &str, worktree: &str, session_id: &str) -> String {
    let default_cwd = if directory.is_empty() {
        worktree.to_string()
    } else {
        directory.to_string()
    };
    crate::session_cwd::get(session_id, &default_cwd)
}

fn create_user_message(
    state: &AppState,
    directory: &str,
    session_id: &str,
    input: &Value,
) -> Value {
    let message_id = input
        .get("messageId")
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or_else(|| id_mint::mint_string(crate::id_mint::EidKind::Message));
    let agent = crate::agent_controls::requested_or_default(
        directory,
        input.get("agent").and_then(Value::as_str),
        None,
    );

    let mut info = Map::new();
    info.insert(String::from("id"), json!(message_id));
    info.insert(String::from("role"), json!("user"));
    info.insert(String::from("sessionId"), json!(session_id));
    info.insert(String::from("time"), json!({ "created": clock::now_ms() }));
    info.insert(String::from("agent"), json!(agent));
    if let Some(model) = input.get("model").filter(|value| !value.is_null()) {
        info.insert(String::from("model"), model.clone());
    }
    if let Some(system) = input.get("system") {
        info.insert(String::from("system"), system.clone());
    }
    if let Some(tools) = input.get("tools") {
        info.insert(String::from("tools"), tools.clone());
    }
    let info = Value::Object(info);
    session::update_message(state, directory, &info);

    if let Some(parts) = input.get("parts").and_then(Value::as_array) {
        for part in parts {
            let part_id = part
                .get("id")
                .and_then(Value::as_str)
                .map(str::to_string)
                .unwrap_or_else(|| id_mint::mint_string(crate::id_mint::EidKind::Block));
            let mut built = Map::new();
            built.insert(String::from("id"), json!(part_id));
            built.insert(String::from("messageId"), json!(message_id));
            built.insert(String::from("sessionId"), json!(session_id));
            if let Some(fields) = part.as_object() {
                for (key, value) in fields {
                    if key != "id" {
                        built.insert(key.clone(), value.clone());
                    }
                }
            }
            session::update_part(state, directory, &Value::Object(built), None);
        }
    }

    info
}

struct AssistantSeed<'a> {
    session_id: &'a str,
    worktree: &'a str,
    cwd: &'a str,
    parent_id: &'a str,
    agent: &'a str,
    model: &'a Value,
}

fn create_assistant_message(state: &AppState, directory: &str, seed: &AssistantSeed) -> Value {
    let AssistantSeed {
        session_id,
        worktree,
        cwd,
        parent_id,
        agent,
        model,
    } = *seed;
    let provider_id = model
        .get("providerId")
        .and_then(Value::as_str)
        .unwrap_or("");
    let model_id = model.get("modelId").and_then(Value::as_str).unwrap_or("");
    let info = json!({
        "id": id_mint::mint_string(crate::id_mint::EidKind::Message),
        "parentId": parent_id,
        "role": "assistant",
        "mode": agent,
        "agent": agent,
        "path": { "cwd": cwd, "root": worktree },
        "cost": 0,
        "tokens": { "input": 0, "output": 0, "reasoning": 0, "cache": { "read": 0, "write": 0 } },
        "modelId": model_id,
        "providerId": provider_id,
        "time": { "created": clock::now_ms() },
        "sessionId": session_id,
    });
    session::update_message(state, directory, &info);
    info
}

fn last_finished_assistant<'a>(
    history: &'a [Value],
    current_assistant_id: &str,
) -> Option<&'a Value> {
    history.iter().rev().find(|message| {
        let Some(info) = message.get("info") else {
            return false;
        };
        if info.get("role").and_then(Value::as_str) != Some("assistant") {
            return false;
        }
        info.get("id").and_then(Value::as_str) != Some(current_assistant_id)
            || info.get("finish").is_some_and(|finish| !finish.is_null())
    })
}

fn is_summary_message(message: Option<&Value>) -> bool {
    message
        .and_then(|message| message.get("info")?.get("summary")?.as_bool())
        .unwrap_or(false)
}

fn auto_off_overflow_error(
    history: &[Value],
    current_assistant_id: &str,
    auto_enabled: bool,
    disabled_by_organisation: bool,
    limit: &Value,
) -> Option<Value> {
    let last_finished = last_finished_assistant(history, current_assistant_id);
    crate::compaction::overflows_with_auto_off(
        auto_enabled,
        is_summary_message(last_finished),
        last_finished.and_then(|message| message.get("info")?.get("tokens")),
        limit,
    )
    .then(|| crate::compaction::overflow_error(false, disabled_by_organisation))
}

fn fail_turn(
    directory: &str,
    session_id: &str,
    assistant_id: &str,
    assistant: &mut Value,
    error: Value,
) {
    if let Value::Object(map) = assistant {
        map.insert(String::from("error"), error.clone());
    }
    crate::event_hub::publish(
        directory,
        crate::event_kind::EventKind::TurnFailed,
        json!({ "sessionId": session_id, "messageId": assistant_id, "error": error }),
    );
}

struct AutoCompactionTarget<'a> {
    directory: &'a str,
    session_id: &'a str,
    worktree: &'a str,
    cwd: &'a str,
    agent: &'a str,
    provider_id: &'a str,
    model_id: &'a str,
}

async fn start_auto_compaction(
    state: &AppState,
    target: AutoCompactionTarget<'_>,
) -> anyhow::Result<()> {
    let compaction_parent = create_user_message(
        state,
        target.directory,
        target.session_id,
        &json!({
            "agent": target.agent,
            "model": { "providerId": target.provider_id, "modelId": target.model_id },
            "parts": [{ "type": "compaction", "auto": true }],
        }),
    );
    let compaction_parent_id = compaction_parent
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    crate::compaction::run_compaction(
        state,
        target.directory,
        target.session_id,
        target.worktree,
        target.cwd,
        &compaction_parent_id,
        false,
    )
    .await?;
    Ok(())
}

fn safety_valve_error() -> Value {
    json!({
        "name": crate::compaction::CONTEXT_LIMIT_ERROR_NAME,
        "data": {
            "message": "Context too large even after compaction. Try starting a new session or switching to a model with a larger context window.",
        },
    })
}

async fn pace_for_rate_limit(
    directory: &str,
    session_id: &str,
    step: i64,
    last_rate_limit: &Option<RateLimitSnapshot>,
    upcoming_estimated_tokens: i64,
) {
    let Some(snapshot) = last_rate_limit else {
        return;
    };
    let Some(remaining) = snapshot
        .remaining_tokens
        .and_then(|tokens| i64::try_from(tokens).ok())
    else {
        return;
    };
    let Some(reset_ms) = snapshot
        .reset_tokens_ms
        .and_then(|millis| i64::try_from(millis).ok())
    else {
        return;
    };
    let safety_margin = ((upcoming_estimated_tokens as f64) * 1.5) as i64;
    if remaining >= safety_margin {
        return;
    }
    let wait_ms = reset_ms.clamp(0, 65_000) as u64;
    if wait_ms == 0 {
        return;
    }
    tracing::warn!(
        session_id,
        step,
        remaining_tokens = remaining,
        upcoming_estimated_tokens,
        wait_ms,
        "engine: pacing next step -- remaining rate-limit budget is below the next request's estimated size"
    );
    crate::event_hub::publish(
        directory,
        crate::event_kind::EventKind::SessionActivityChanged,
        json!({
            "sessionId": session_id,
            "status": {
                "type": "retry",
                "attempt": step as u64,
                "message": "pacing for rate-limit budget",
                "next": clock::now_ms() + wait_ms,
            }
        }),
    );
    tokio::time::sleep(std::time::Duration::from_millis(wait_ms)).await;
}

async fn track_snapshot(state: &AppState, worktree: &str, directory: &str) -> Option<String> {
    let root = crate::tree_capture::root_for(&state.storage)?;
    let worktree = worktree.to_string();
    let directory = directory.to_string();
    crate::blocking::spawn_blocking(move || {
        crate::tree_capture::capture(&root, &worktree, &directory)
    })
    .await
    .ok()
    .flatten()
}

async fn patch_snapshot(
    state: &AppState,
    worktree: &str,
    directory: &str,
    hash: &str,
) -> crate::tree_capture::ChangedFiles {
    let unchanged = crate::tree_capture::ChangedFiles {
        hash: hash.to_string(),
        files: Vec::new(),
    };
    let Some(root) = crate::tree_capture::root_for(&state.storage) else {
        return unchanged;
    };
    let worktree = worktree.to_string();
    let directory = directory.to_string();
    let hash_owned = hash.to_string();
    crate::blocking::spawn_blocking(move || {
        crate::tree_capture::changes_since(&root, &worktree, &directory, &hash_owned)
    })
    .await
    .unwrap_or(unchanged)
}

fn usage_tokens(usage: &TurnUsage) -> Value {
    json!({
        "input": usage.prompt_tokens,
        "output": usage.completion_tokens,
        "reasoning": usage.reasoning_tokens.unwrap_or(0),
        "cache": {
            "read": usage.cache_read_tokens.unwrap_or(0),
            "write": usage.cache_write_tokens.unwrap_or(0),
        },
    })
}

fn zero_tokens() -> Value {
    json!({ "input": 0, "output": 0, "reasoning": 0, "cache": { "read": 0, "write": 0 } })
}

fn compute_cost(cost: &Value, tokens: &Value) -> f64 {
    let rate = |key: &str| cost.get(key).and_then(Value::as_f64).unwrap_or(0.0);
    let count = |key: &str| tokens.get(key).and_then(Value::as_f64).unwrap_or(0.0);
    let cache = |key: &str| {
        tokens
            .get("cache")
            .and_then(|value| value.get(key))
            .and_then(Value::as_f64)
            .unwrap_or(0.0)
    };
    let uncached_input = (count("input") - cache("read")).max(0.0);
    (uncached_input * rate("input")
        + count("output") * rate("output")
        + cache("read") * rate("cache_read")
        + cache("write") * rate("cache_write"))
        / 1_000_000.0
}

pub(crate) fn begin_turn(
    state: &AppState,
    directory: &str,
    session_id: &str,
) -> crate::store::RepoResult<crate::store::turn_lease::TurnGuard> {
    crate::store::turn_lease::begin(
        &state.storage,
        &crate::store::workspace_of(directory),
        session_id,
    )
}

pub(crate) fn proposed_id_refusal(state: &AppState, input: &Value) -> Option<Response> {
    let proposed = crate::ids::proposed_ids(input);
    if proposed.is_empty() {
        return None;
    }
    let repository = match state.storage.repository() {
        Ok(repository) => repository,
        Err(error) => return Some(error.into_response()),
    };
    for id in &proposed {
        match repository.id_in_use(id) {
            Ok(false) => {}
            Ok(true) => return Some(crate::ids::InvalidId::new("messageId").into_response()),
            Err(error) => return Some(error.into_response()),
        }
    }
    None
}

mod dispatch;
pub(crate) use dispatch::*;

#[path = "prompt_template.rs"]
mod template;

#[path = "prompt_subtask_command.rs"]
mod subtask_command;

mod agent_cycle;
pub(crate) use agent_cycle::*;

mod gate_step;

mod turn;
use turn::*;

mod commands;
pub use commands::*;

pub async fn session_prompt(
    State(state): State<AppState>,
    Path(session_id): Path<String>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Response {
    let directory = config::request_directory(&headers);
    let worktree = crate::project::worktree(&directory);
    let cwd = resolve_session_cwd(&directory, &worktree, &session_id);

    let input: Value = if body.is_empty() {
        json!({})
    } else {
        serde_json::from_slice(&body).unwrap_or_else(|_| json!({}))
    };
    if let Err(rejection) = crate::ids::message_input(&input) {
        return rejection.into_response();
    }
    let input = with_resolved_agent(&directory, &headers, input);

    if let Some(refusal) = crate::prompt_gate::prompt_refusal(&directory, &input).await {
        return refusal.into_response();
    }

    if let crate::PromptPreflight::Block(block) =
        crate::security_seam::hooks().prompt_preflight(&directory, &session_id, &input)
    {
        return block.api_error().into_response();
    }

    if let Some(rejection) = proposed_id_refusal(&state, &input) {
        return rejection;
    }
    let _lease = match begin_turn(&state, &directory, &session_id) {
        Ok(lease) => lease,
        Err(refusal) => return refusal.into_response(),
    };

    session::cleanup_revert(&state, &directory, &session_id);
    create_user_message(&state, &directory, &session_id, &input);
    session::touch(&state, &directory, &session_id);

    if input.get("noReply").and_then(Value::as_bool) == Some(true) {
        let messages = session::assemble_messages(&state, &directory, &session_id);
        let last = messages.into_iter().next_back().unwrap_or(Value::Null);
        return Json(last).into_response();
    }

    match drive_session(&state, &directory, &session_id, &worktree, &cwd).await {
        Ok(result) => Json(result).into_response(),
        Err(error) => CommandFailure::from(error).into_response(),
    }
}

#[cfg(test)]
#[path = "prompt_command_tests.rs"]
mod command_tests;

#[cfg(test)]
#[path = "prompt/rate_limit_pacing_tests.rs"]
mod rate_limit_pacing_tests;

#[cfg(any(test, feature = "testing"))]
pub struct McpGateProbe<'a> {
    pub client: &'a reqwest::Client,
    pub endpoint: Option<&'a crate::gateway::Endpoint>,
    pub inventory: &'a crate::mcp_client::Inventory,
    pub directory: &'a str,
    pub session_id: &'a str,
    pub ruleset: &'a [Value],
    pub agent_ruleset: &'a [Value],
    pub tool_name: &'a str,
    pub args: &'a Value,
}

#[cfg(any(test, feature = "testing"))]
pub async fn dispatch_mcp_tool_through_the_gate(
    probe: McpGateProbe<'_>,
) -> (anyhow::Result<tools::ToolResult>, bool) {
    dispatch_mcp_tool(
        McpCall {
            client: probe.client,
            endpoint: probe.endpoint,
            inventory: probe.inventory,
            directory: probe.directory,
            session_id: probe.session_id,
            ruleset: probe.ruleset,
            agent_ruleset: probe.agent_ruleset,
        },
        probe.tool_name,
        probe.args,
    )
    .await
}

#[cfg(test)]
#[path = "prompt/mcp_support_tests.rs"]
mod mcp_test_support;

#[cfg(test)]
#[path = "prompt/mcp_dispatch_tests.rs"]
mod mcp_dispatch_tests;

#[cfg(test)]
#[path = "prompt/mcp_permission_gate_guard_tests.rs"]
mod mcp_permission_gate_guard;

#[cfg(test)]
#[path = "prompt/declarative_dispatch_tests.rs"]
mod declarative_dispatch_tests;

#[cfg(test)]
#[path = "prompt/bash_dispatch_tests.rs"]
mod bash_dispatch_tests;

#[cfg(test)]
#[path = "prompt/overflow_on_first_step_tests.rs"]
mod overflow_on_first_step_tests;
