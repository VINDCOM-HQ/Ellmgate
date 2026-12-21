use serde_json::{Value, json};
use tokio::sync::mpsc;

use crate::AppState;
use crate::clock;
use crate::gateway;
use crate::id_mint;
use crate::messages;
use crate::model_stream;
use crate::session;

#[path = "context_budget.rs"]
mod budget;

#[path = "output_trim.rs"]
mod trim;

#[path = "summary_cutoff.rs"]
mod cutoff;

#[path = "compaction_gate.rs"]
mod gate;

use budget::{ContextBudget, next_prompt_tokens};
pub(crate) use cutoff::since_last_summary;
pub(crate) use gate::*;
pub(crate) use trim::{CLEARED_OUTPUT, trim_stale_outputs};

pub(crate) fn compaction_auto_enabled(directory: &str) -> bool {
    crate::config_get::config_get_internal(directory)
        .get("compaction")
        .and_then(|compaction| compaction.get("auto"))
        .and_then(Value::as_bool)
        != Some(false)
}

const MIN_COMPACTION_THRESHOLD: f64 = 0.5;
const MAX_COMPACTION_THRESHOLD: f64 = 0.95;
const HEADROOM_CEILING: f64 = 0.7;

pub(crate) const OVERFLOW_MESSAGE: &str =
    "This conversation is too long for the selected model. Compact it or start a new session.";
pub(crate) const OVERFLOW_AUTO_OFF_MESSAGE: &str = "This conversation is too long for the selected model. Compact it or start a new session. Automatic compaction is turned off by your organisation.";
pub(crate) const COMPACT_HINT: &str = "Run /compact to summarise it now.";

pub(crate) fn compaction_threshold_from(config: &Value) -> Option<f64> {
    config
        .get("compaction")
        .and_then(|compaction| compaction.get("threshold"))
        .and_then(Value::as_f64)
        .filter(|threshold| threshold.is_finite() && *threshold > 0.0)
        .map(|threshold| threshold.clamp(MIN_COMPACTION_THRESHOLD, MAX_COMPACTION_THRESHOLD))
}

pub(crate) fn compaction_threshold(directory: &str) -> Option<f64> {
    compaction_threshold_from(&crate::config_get::config_get_internal(directory))
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum ContextCheck {
    Real,
    Estimate,
    Headroom,
}

pub(crate) fn trigger_ratio(check: ContextCheck, threshold: Option<f64>) -> f64 {
    match (check, threshold) {
        (ContextCheck::Real, None) => 1.0,
        (ContextCheck::Estimate, None) => 0.9,
        (ContextCheck::Headroom, None) => HEADROOM_CEILING,
        (ContextCheck::Headroom, Some(ratio)) => ratio.min(HEADROOM_CEILING),
        (_, Some(ratio)) => ratio,
    }
}

pub(crate) fn exceeds_window(prompt_tokens: i64, usable: i64, ratio: f64) -> bool {
    usable > 0 && (prompt_tokens as f64) > (usable as f64) * ratio
}

pub(crate) fn below_window(prompt_tokens: i64, usable: i64, ratio: f64) -> bool {
    usable > 0 && (prompt_tokens as f64) < (usable as f64) * ratio
}

pub(crate) fn overflow_message(auto_enabled: bool, disabled_by_organisation: bool) -> String {
    if disabled_by_organisation {
        return format!("{OVERFLOW_AUTO_OFF_MESSAGE} {COMPACT_HINT}");
    }
    if auto_enabled {
        return OVERFLOW_MESSAGE.to_string();
    }
    format!("{OVERFLOW_MESSAGE} {COMPACT_HINT}")
}

pub(crate) const CONTEXT_LIMIT_ERROR_NAME: &str = "ContextLimitExceeded";

pub(crate) fn overflow_error(auto_enabled: bool, disabled_by_organisation: bool) -> Value {
    json!({
        "name": CONTEXT_LIMIT_ERROR_NAME,
        "data": { "message": overflow_message(auto_enabled, disabled_by_organisation) },
    })
}

pub(crate) fn context_exhausted(directory: &str, tokens: &Value, limit: &Value) -> bool {
    if !compaction_auto_enabled(directory) {
        return false;
    }
    real_usage_exceeds(tokens, limit, compaction_threshold(directory))
}

pub(crate) fn overflows_with_auto_off(
    auto_enabled: bool,
    last_finished_is_summary: bool,
    last_finished_tokens: Option<&Value>,
    limit: &Value,
) -> bool {
    !auto_enabled
        && !last_finished_is_summary
        && last_finished_tokens.is_some_and(|tokens| real_usage_exceeds(tokens, limit, None))
}

pub(crate) fn real_usage_exceeds(tokens: &Value, limit: &Value, threshold: Option<f64>) -> bool {
    ContextBudget::declared(limit).is_some_and(|window| {
        exceeds_window(
            next_prompt_tokens(tokens),
            window.prompt_budget(),
            trigger_ratio(ContextCheck::Real, threshold),
        )
    })
}

pub(crate) fn has_headroom(tokens: &Value, limit: &Value, threshold: Option<f64>) -> bool {
    ContextBudget::declared(limit).is_some_and(|window| {
        below_window(
            next_prompt_tokens(tokens),
            window.prompt_budget(),
            trigger_ratio(ContextCheck::Headroom, threshold),
        )
    })
}

pub(crate) fn usable_input(limit: &Value) -> Option<i64> {
    ContextBudget::declared(limit)
        .map(ContextBudget::prompt_budget)
        .filter(|usable| *usable > 0)
}

const CHARS_PER_TOKEN: f64 = 4.0;

pub(crate) fn estimate_messages_tokens(messages: &[Value]) -> i64 {
    let mut total_chars: i64 = 0;
    for message in messages {
        let content = message.get("content");
        let chars = match content {
            Some(Value::String(text)) => text.chars().count() as i64,
            Some(other) => serde_json::to_string(other)
                .map(|text| text.chars().count() as i64)
                .unwrap_or(0),
            None => 0,
        };
        total_chars += chars + 16;
    }
    ((total_chars as f64) / CHARS_PER_TOKEN).round().max(0.0) as i64
}

pub(crate) fn estimate_exceeds_limit(
    directory: &str,
    estimated_tokens: i64,
    limit: &Value,
) -> bool {
    if !compaction_auto_enabled(directory) {
        return false;
    }
    exceeds_window(
        estimated_tokens,
        ContextBudget::declared_or_assumed(limit).prompt_budget(),
        trigger_ratio(ContextCheck::Estimate, compaction_threshold(directory)),
    )
}

fn gateway_endpoint() -> anyhow::Result<(String, String)> {
    let config = crate::prompt::gateway_config()?;
    Ok((config.base_url, config.token))
}

fn default_compaction_prompt() -> String {
    [
        "Summarise this conversation for context compaction. Output ONLY the structured markdown below — no preamble, no closing remarks, no acknowledgement of the task.",
        "",
        "If the conversation above already contains an assistant message starting with `## Compaction Summary` (a previous compaction), TREAT THAT SUMMARY AS GROUND TRUTH. For the append-only sections (Session goal, Decisions and constraints, Files touched, Key references) you MUST reproduce the previous summary's content verbatim, then append any new entries from the messages since. Do NOT paraphrase, condense, or reorder prior content. Only `Most recent state` is replaced fresh each round.",
        "",
        "Use exactly this structure:",
        "",
        "## Compaction Summary",
        "",
        "### Session goal",
        "[The user's overall objective. Copy verbatim from prior summary if present; otherwise infer from the earliest user messages.]",
        "",
        "### Decisions and constraints",
        "[Append-only bulleted list. Durable choices, conventions, constraints, hard requirements. Copy prior list verbatim, then append new entries below.]",
        "",
        "### Files touched",
        "[Append-only bulleted list of files read/modified, with one-line notes on what they're for. Copy prior list verbatim, then append new entries.]",
        "",
        "### Key references",
        "[Append-only list of URLs, tickets, RFCs, commit SHAs, or other external pointers mentioned. Copy prior list verbatim, append new.]",
        "",
        "### Most recent state",
        "[REPLACE this section fresh each round. What was just being worked on, what's still pending, and the next concrete step. 5-10 lines max.]",
        "",
        "If a section has no content, write `- (none)` rather than omitting it.",
    ]
    .join("\n")
}

fn part_type(part: &Value) -> &str {
    part.get("type").and_then(Value::as_str).unwrap_or("")
}

fn has_text_content(parts: &[Value]) -> bool {
    parts.iter().any(|part| {
        part_type(part) == "text"
            && part
                .get("text")
                .and_then(Value::as_str)
                .map(|text| !text.trim().is_empty())
                .unwrap_or(false)
    })
}

fn model_ref(value: &Value) -> Option<Value> {
    let provider_id = value
        .get("providerId")
        .and_then(Value::as_str)
        .filter(|id| !id.trim().is_empty())?;
    let model_id = value
        .get("modelId")
        .and_then(Value::as_str)
        .filter(|id| !id.trim().is_empty())?;
    Some(json!({ "providerId": provider_id, "modelId": model_id }))
}

pub(crate) fn admin_compaction_model_from(config: &Value) -> Option<Value> {
    config
        .get("compaction")
        .and_then(|compaction| compaction.get("model"))
        .and_then(model_ref)
}

#[derive(Debug, PartialEq)]
pub(crate) struct SummaryModels {
    pub primary: Value,
    pub fallback: Option<Value>,
}

pub(crate) fn choose_summary_models(
    admin: Option<Value>,
    agent: Option<Value>,
    user: Value,
) -> SummaryModels {
    match admin {
        Some(admin) => {
            let fallback = (admin != user).then_some(user);
            SummaryModels {
                primary: admin,
                fallback,
            }
        }
        None => SummaryModels {
            primary: agent.unwrap_or(user),
            fallback: None,
        },
    }
}

pub(crate) fn fit_summary_models(
    models: SummaryModels,
    needed_tokens: i64,
    limit_of: impl Fn(&Value) -> Value,
) -> SummaryModels {
    let too_small =
        usable_input(&limit_of(&models.primary)).is_some_and(|usable| usable < needed_tokens);
    match models.fallback {
        Some(fallback) if too_small => SummaryModels {
            primary: fallback,
            fallback: None,
        },
        fallback => SummaryModels {
            primary: models.primary,
            fallback,
        },
    }
}

fn model_ids(model: &Value) -> (String, String) {
    let provider_id = model
        .get("providerId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let model_id = model
        .get("modelId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    (provider_id, model_id)
}

struct CompactingGuard {
    state: AppState,
    directory: String,
    session_id: String,
    armed: bool,
}

impl CompactingGuard {
    fn start(state: &AppState, directory: &str, session_id: &str) -> Self {
        session::set_compacting(state, directory, session_id, Some(clock::now_ms()));
        Self {
            state: state.clone(),
            directory: directory.to_string(),
            session_id: session_id.to_string(),
            armed: true,
        }
    }

    fn clear(&mut self) {
        if self.armed {
            self.armed = false;
            session::set_compacting(&self.state, &self.directory, &self.session_id, None);
        }
    }
}

impl Drop for CompactingGuard {
    fn drop(&mut self) {
        self.clear();
    }
}

struct SummaryTarget<'a> {
    gateway_session_id: &'a str,
    persona_name: Option<&'a str>,
}

fn summary_request(
    target: &SummaryTarget<'_>,
    gateway_messages: &[Value],
    provider_id: &str,
    model_id: &str,
) -> Value {
    let mut request = json!({
        "sessionId": target.gateway_session_id,
        "model": model_id,
        "messages": gateway_messages,
    });
    if let Value::Object(map) = &mut request {
        if !provider_id.is_empty() {
            map.insert(String::from("providerId"), json!(provider_id));
        }
        if let Some(persona) = target.persona_name {
            map.insert(
                String::from(crate::gateway_persona::PERSONA_NAME_FIELD),
                json!(persona),
            );
        }
    }
    request
}

async fn stream_summary(
    state: &AppState,
    directory: &str,
    session_id: &str,
    assistant_id: &str,
    endpoint: &(String, String),
    request: Value,
) -> model_stream::StreamOutcome {
    let (abort_token, owns_token) = crate::abort::join_or_register(session_id);
    if let Some(refusal) = crate::repository_index::index_failure(directory, &abort_token).await {
        if owns_token {
            crate::abort::clear(session_id);
        }
        return refusal;
    }
    let (tx, rx) = mpsc::channel(256);
    let client = state.client.clone();
    let stream_base = endpoint.0.clone();
    let stream_token = endpoint.1.clone();
    let stop = abort_token.clone();
    tokio::spawn(async move {
        tokio::select! {
            biased;
            () = stop.cancelled() => {}
            _ = gateway::stream_turn(&client, &stream_base, &stream_token, &request, tx) => {}
        }
    });
    let outcome =
        model_stream::consume_stream(state, directory, session_id, assistant_id, rx, abort_token)
            .await;
    if owns_token {
        crate::abort::clear(session_id);
    }
    outcome
}

fn discard_parts(state: &AppState, directory: &str, session_id: &str, message_id: &str) {
    for part in session::message_parts(state, directory, message_id) {
        let Some(part_id) = part.get("id").and_then(Value::as_str) else {
            continue;
        };
        session::remove_part(state, directory, message_id, part_id);
        crate::event_hub::publish(
            directory,
            crate::event_kind::EventKind::MessageBlockDeleted,
            json!({ "sessionId": session_id, "messageId": message_id, "partId": part_id }),
        );
    }
}

fn attempt_failed(outcome: &model_stream::StreamOutcome, parts: &[Value]) -> bool {
    !outcome.aborted && (outcome.error.is_some() || !has_text_content(parts))
}

fn retry_on_fallback(outcome: &model_stream::StreamOutcome, parts: &[Value]) -> bool {
    outcome.finish_reason != "repository_index_failed"
        && attempt_failed(outcome, parts)
        && outcome.unauthorized.is_none()
        && !denied_by_policy(outcome)
}

fn denied_by_policy(outcome: &model_stream::StreamOutcome) -> bool {
    outcome.error_code.is_some_and(|code| {
        crate::api_v1::turn_error::is_policy_refusal(code)
            || crate::api_v1::turn_error::is_usage_refusal(code)
    }) || outcome
        .session_error
        .as_ref()
        .is_some_and(crate::quota_error::is_denial_error)
}

fn compaction_error(outcome: &model_stream::StreamOutcome) -> Option<Value> {
    if outcome.aborted {
        return Some(
            json!({ "name": crate::turn_gate::TURN_CANCELLED_ERROR_NAME, "data": { "message": "aborted" } }),
        );
    }
    if let Some(structured) = &outcome.session_error {
        return Some(structured.clone());
    }
    if let Some(rejection) = outcome.unauthorized {
        return Some(crate::gateway_failure::auth_error(rejection));
    }
    outcome.error.as_ref().map(|message| {
        crate::api_v1::turn_error::coded_failure(
            outcome
                .error_code
                .unwrap_or(ellmgate_engine_api::turn_error::TurnErrorCode::TurnFailed),
            message,
        )
    })
}

pub(crate) async fn run_compaction(
    state: &AppState,
    directory: &str,
    session_id: &str,
    worktree: &str,
    cwd: &str,
    parent_message_id: &str,
    is_terminal: bool,
) -> anyhow::Result<Value> {
    let admin_model =
        admin_compaction_model_from(&crate::config_get::config_get_internal(directory));
    run_compaction_using(
        state,
        CompactionRequest {
            directory,
            session_id,
            worktree,
            cwd,
            parent_message_id,
            is_terminal,
        },
        gateway_endpoint(),
        admin_model,
    )
    .await
}

pub(crate) struct CompactionRequest<'a> {
    pub directory: &'a str,
    pub session_id: &'a str,
    pub worktree: &'a str,
    pub cwd: &'a str,
    pub parent_message_id: &'a str,
    pub is_terminal: bool,
}

pub(crate) async fn run_compaction_using(
    state: &AppState,
    request: CompactionRequest<'_>,
    endpoint: anyhow::Result<(String, String)>,
    admin_model: Option<Value>,
) -> anyhow::Result<Value> {
    let CompactionRequest {
        directory,
        session_id,
        worktree,
        cwd,
        parent_message_id,
        is_terminal,
    } = request;
    let mut compacting = CompactingGuard::start(state, directory, session_id);
    let endpoint = endpoint?;

    tracing::info!(
        session_id,
        parent_message_id,
        is_terminal,
        "run_compaction: starting"
    );

    trim_stale_outputs(state, directory, session_id);
    let history = since_last_summary(session::assemble_messages(state, directory, session_id));

    let user_message = history
        .iter()
        .rev()
        .find(|message| {
            message
                .get("info")
                .and_then(|info| info.get("id"))
                .and_then(Value::as_str)
                == Some(parent_message_id)
        })
        .and_then(|message| message.get("info").cloned())
        .ok_or_else(|| anyhow::anyhow!("No compaction parent message found in session"))?;

    let user_model = user_message.get("model").cloned().unwrap_or(Value::Null);
    let variant = user_message
        .get("variant")
        .filter(|value| !value.is_null())
        .cloned();

    let agent_model = crate::agent::agent_get(directory, "compaction")
        .as_ref()
        .and_then(|agent| agent.get("model"))
        .filter(|value| !value.is_null())
        .cloned();
    let mut gateway_messages = messages::to_gateway_messages(&history);
    gateway_messages.push(json!({ "role": "user", "content": default_compaction_prompt() }));
    let needed_tokens = estimate_messages_tokens(&gateway_messages);
    let chosen = choose_summary_models(admin_model, agent_model, user_model);
    let preferred = chosen.primary.clone();
    let models = fit_summary_models(chosen, needed_tokens, |model| {
        let (provider_id, model_id) = model_ids(model);
        crate::providers::model_limit(directory, &provider_id, &model_id)
    });
    if models.primary != preferred {
        tracing::warn!(
            session_id,
            needed_tokens,
            "run_compaction: the organisation's compaction model cannot hold this conversation, using the conversation's model"
        );
    }
    let (provider_id, model_id) = model_ids(&models.primary);

    session::set_status(directory, session_id, "busy");

    let assistant_id = id_mint::mint_string(crate::id_mint::EidKind::Message);
    let mut assistant = json!({
        "id": assistant_id.clone(),
        "role": "assistant",
        "parentId": parent_message_id,
        "sessionId": session_id,
        "mode": "compaction",
        "agent": "compaction",
        "summary": true,
        "path": { "cwd": cwd, "root": worktree },
        "cost": 0,
        "tokens": { "output": 0, "input": 0, "reasoning": 0, "cache": { "read": 0, "write": 0 } },
        "modelId": model_id.clone(),
        "providerId": provider_id.clone(),
        "time": { "created": clock::now_ms() },
    });
    if let Some(variant) = variant
        && let Value::Object(map) = &mut assistant
    {
        map.insert(String::from("variant"), variant);
    }
    session::update_message(state, directory, &assistant);

    let gateway_session_id = id_mint::gateway_compaction_session_id(
        &crate::runtime_auth::gateway_principal(&state.storage)
            .map_err(crate::turn_gate::TurnRefused)?,
        session_id,
    );
    let persona_name = crate::gateway_persona::for_engine_agent();
    let target = SummaryTarget {
        gateway_session_id: &gateway_session_id,
        persona_name: persona_name.as_deref(),
    };
    let mut outcome = stream_summary(
        state,
        directory,
        session_id,
        &assistant_id,
        &endpoint,
        summary_request(&target, &gateway_messages, &provider_id, &model_id),
    )
    .await;
    let mut parts = session::message_parts(state, directory, &assistant_id);

    if let Some(fallback) = &models.fallback
        && retry_on_fallback(&outcome, &parts)
    {
        let (fallback_provider, fallback_model) = model_ids(fallback);
        tracing::warn!(
            session_id,
            admin_model = %model_id,
            fallback_model = %fallback_model,
            "run_compaction: the organisation's compaction model failed, retrying with the conversation's model"
        );
        discard_parts(state, directory, session_id, &assistant_id);
        if let Value::Object(map) = &mut assistant {
            map.insert(String::from("modelId"), json!(fallback_model));
            map.insert(String::from("providerId"), json!(fallback_provider));
        }
        session::update_message(state, directory, &assistant);
        outcome = stream_summary(
            state,
            directory,
            session_id,
            &assistant_id,
            &endpoint,
            summary_request(
                &target,
                &gateway_messages,
                &fallback_provider,
                &fallback_model,
            ),
        )
        .await;
        parts = session::message_parts(state, directory, &assistant_id);
    }

    let created = assistant
        .get("time")
        .and_then(|time| time.get("created"))
        .cloned()
        .unwrap_or(Value::Null);
    if let Value::Object(map) = &mut assistant {
        map.insert(String::from("finish"), json!(outcome.finish_reason));
        map.insert(
            String::from("time"),
            json!({ "created": created, "completed": clock::now_ms() }),
        );
    }

    let error = compaction_error(&outcome);
    let invalid = error.is_some() || !has_text_content(&parts);
    tracing::info!(
        session_id,
        is_terminal,
        invalid,
        aborted = outcome.aborted,
        error = ?error,
        "run_compaction: finished"
    );

    if let Value::Object(map) = &mut assistant {
        if invalid {
            map.insert(String::from("summary"), json!(false));
        }
        if let Some(error) = &error {
            map.insert(String::from("error"), error.clone());
        }
    }
    if let Some(error) = &error {
        crate::event_hub::publish(
            directory,
            crate::event_kind::EventKind::TurnFailed,
            json!({ "sessionId": session_id, "messageId": assistant_id, "error": error }),
        );
    }
    session::update_message(state, directory, &assistant);
    compacting.clear();
    if is_terminal {
        session::set_idle(state, directory, session_id);
    }

    if !invalid {
        mark_compacted(session_id);
        crate::event_hub::publish(
            directory,
            crate::event_kind::EventKind::ContextCompacted,
            json!({ "sessionId": session_id }),
        );
    }

    Ok(json!({ "info": assistant, "parts": parts }))
}

#[cfg(test)]
#[path = "compaction_overflow_tests.rs"]
mod overflow_tests;

#[cfg(test)]
#[path = "compaction_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "compaction_context_policy_tests.rs"]
mod context_policy_tests;

#[cfg(test)]
#[path = "compaction_repeat_compaction_tests.rs"]
mod repeat_compaction_tests;

#[cfg(test)]
#[path = "compaction_summary_model_fit_tests.rs"]
mod summary_model_fit_tests;

#[cfg(test)]
#[path = "compaction_run_compaction_tests.rs"]
mod run_compaction_tests;

#[cfg(test)]
#[path = "compaction_gateway_endpoint_tests.rs"]
mod gateway_endpoint_tests;
