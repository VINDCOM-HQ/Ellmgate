use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

use super::checks::{CheckCounts, check_result};
use super::overlay::{self, Overlay};
use super::registry::{self, ProbeMark};
use crate::AppState;

pub(crate) const WHOLE_COPY: &str = "**";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ProbeStatus {
    Finished,
    Failed,
    Stopped,
}

pub(crate) struct ProbePlan<'a> {
    pub root: &'a str,
    pub agent: &'a str,
    pub model: &'a (String, String),
    pub task: &'a str,
    pub overlay: Option<&'a Overlay>,
    pub index: u8,
    pub loop_id: &'a str,
    pub place: &'a str,
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct ProbeRun {
    pub session_id: String,
    pub status: ProbeStatus,
    pub steps: u32,
    pub finish: String,
    pub summary: String,
    pub checks: CheckCounts,
}

fn agent_rules(directory: &str, agent: &str) -> Vec<Value> {
    crate::agent::agent_get(directory, agent)
        .and_then(|value| value.get("permission").and_then(Value::as_array).cloned())
        .unwrap_or_default()
}

fn sealed_child(state: &AppState, directory: &str, plan: &ProbePlan<'_>) -> anyhow::Result<String> {
    let permission = without_git_folder(crate::delegation::scoped(
        crate::delegation::child_restrictions(&agent_rules(directory, plan.agent), false),
        &[String::from(WHOLE_COPY)],
        plan.place,
    ));
    let record = crate::session::create_delegated_session(
        state,
        directory,
        &crate::project::resolve_project_id(directory),
        plan.root,
        format!("Improvement attempt {} (@{} probe)", plan.index, plan.agent),
        permission,
        crate::delegation::delegation_record(
            plan.agent,
            None,
            Some(crate::delegation::Position {
                root: plan.root,
                depth: 1,
            }),
        ),
    );
    record
        .get("id")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
        .map(str::to_string)
        .ok_or_else(|| anyhow::anyhow!("the improvement attempt could not be opened"))
}

fn text_part(session_id: &str, message_id: &str, text: &str, synthetic: bool) -> Value {
    json!({
        "id": crate::id_mint::mint_string(crate::id_mint::EidKind::Block),
        "messageId": message_id,
        "sessionId": session_id,
        "type": "text",
        "text": text,
        "synthetic": synthetic,
    })
}

fn write_prompt(state: &AppState, directory: &str, session_id: &str, plan: &ProbePlan<'_>) {
    let message_id = crate::id_mint::mint_string(crate::id_mint::EidKind::Message);
    crate::session::update_message(
        state,
        directory,
        &json!({
            "id": message_id,
            "sessionId": session_id,
            "role": "user",
            "time": { "created": crate::clock::now_ms() },
            "agent": plan.agent,
            "model": { "providerId": plan.model.0, "modelId": plan.model.1 },
        }),
    );
    let task = text_part(session_id, &message_id, plan.task, false);
    crate::session::update_part(state, directory, &task, None);
    if let Some(found) = plan.overlay {
        let guidance = text_part(session_id, &message_id, &overlay::guidance(found), true);
        crate::session::update_part(state, directory, &guidance, None);
    }
}

pub(crate) fn open(
    state: &AppState,
    directory: &str,
    plan: &ProbePlan<'_>,
) -> anyhow::Result<(String, registry::ProbeGuard)> {
    let session_id = sealed_child(state, directory, plan)?;
    let marked = registry::guarded(
        &session_id,
        ProbeMark {
            loop_id: plan.loop_id.to_string(),
            index: plan.index,
            limits: overlay::limits(plan.overlay),
        },
    );
    crate::abort::link_child(plan.root, &session_id);
    write_prompt(state, directory, &session_id, plan);
    Ok((session_id, marked))
}

fn watch_checks(session_id: &str, stop: CancellationToken) -> tokio::task::JoinHandle<CheckCounts> {
    let mut events = crate::event_hub::subscribe();
    let watched = session_id.to_string();
    tokio::spawn(async move {
        let mut counts = CheckCounts::default();
        loop {
            let notice = tokio::select! {
                biased;
                () = stop.cancelled() => return counts,
                received = events.recv() => received,
            };
            match notice {
                Ok(notice) => {
                    if let Some((session, passed)) = check_result(&notice)
                        && session == watched
                    {
                        counts.record(passed);
                    }
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {}
                Err(tokio::sync::broadcast::error::RecvError::Closed) => return counts,
            }
        }
    })
}

fn assistant_infos(messages: &[Value]) -> impl Iterator<Item = &Value> {
    messages
        .iter()
        .filter_map(|message| message.get("info").map(|info| (info, message)))
        .filter(|(info, _)| info.get("role").and_then(Value::as_str) == Some("assistant"))
        .map(|(_, message)| message)
}

fn parts_of(message: &Value) -> &[Value] {
    message
        .get("parts")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default()
}

const NATIVE_TOOLS: [&str; 26] = [
    "read",
    "write",
    "edit",
    "glob",
    "grep",
    "list",
    "bash",
    "apply_patch",
    "office_write",
    "todowrite",
    "todoread",
    "task",
    "teammate",
    "question",
    "skill",
    "invalid",
    "remember",
    "recall",
    "repository_lookup",
    "session_view",
    "plan_enter",
    "plan_exit",
    "spec_enter",
    "spec_exit",
    "harness_enter",
    "harness_exit",
];

const NETWORK_COMMANDS: [&str; 9] = [
    "curl",
    "wget",
    "invoke-webrequest",
    "invoke-restmethod",
    "iwr",
    "irm",
    "http://",
    "https://",
    "ftp://",
];

fn external_call(part: &Value) -> bool {
    let tool = part.get("tool").and_then(Value::as_str).unwrap_or_default();
    if tool == "bash" {
        let command = part
            .pointer("/state/input/command")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_lowercase();
        return NETWORK_COMMANDS
            .iter()
            .any(|marker| command.contains(marker));
    }
    !NATIVE_TOOLS.contains(&tool)
}

pub(crate) fn ingested_external(messages: &[Value]) -> bool {
    assistant_infos(messages)
        .flat_map(parts_of)
        .filter(|part| part.get("type").and_then(Value::as_str) == Some("tool"))
        .any(external_call)
}

const GIT_FOLDER: &str = "git";
const GIT_FOLDER_SUFFIXES: [&str; 2] = ["/*", "/**"];

fn spellings(word: &str) -> Vec<String> {
    word.chars().fold(vec![String::new()], |found, letter| {
        found
            .iter()
            .flat_map(|prefix| {
                let lower = format!("{prefix}{}", letter.to_ascii_lowercase());
                let upper = format!("{prefix}{}", letter.to_ascii_uppercase());
                if lower == upper {
                    vec![lower]
                } else {
                    vec![lower, upper]
                }
            })
            .collect()
    })
}

fn without_git_folder(permission: Value) -> Value {
    let mut rules = permission.as_array().cloned().unwrap_or_default();
    for spelling in spellings(GIT_FOLDER) {
        for suffix in GIT_FOLDER_SUFFIXES {
            rules.push(json!({
                "permission": "edit",
                "pattern": format!(".{spelling}{suffix}"),
                "action": "deny",
                (crate::delegation::SCOPE_MARKER): true,
            }));
        }
    }
    Value::Array(rules)
}

pub(crate) fn summarised(messages: &[Value]) -> (u32, String, String) {
    let steps = assistant_infos(messages)
        .flat_map(parts_of)
        .filter(|part| part.get("type").and_then(Value::as_str) == Some("step-finish"))
        .count();
    let last = assistant_infos(messages).last();
    let finish = last
        .and_then(|message| message.get("info")?.get("finish")?.as_str())
        .unwrap_or_default()
        .to_string();
    let summary = last
        .map(parts_of)
        .and_then(|parts| {
            parts
                .iter()
                .rev()
                .find(|part| part.get("type").and_then(Value::as_str) == Some("text"))
        })
        .and_then(|part| part.get("text").and_then(Value::as_str))
        .unwrap_or_default()
        .to_string();
    (u32::try_from(steps).unwrap_or(u32::MAX), finish, summary)
}

async fn drive(
    state: &AppState,
    directory: &str,
    session_id: &str,
    plan: &ProbePlan<'_>,
) -> anyhow::Result<Value> {
    let limits = crate::delegation::limits::for_agent(plan.agent);
    let mut admission = crate::delegation::slots::admit(crate::delegation::slots::Admitting {
        root: plan.root,
        session_id: None,
        parent_session_id: plan.root,
        limits,
    })
    .map_err(|refusal| crate::delegation::admission_refusal(directory, plan.root, refusal))?;
    admission
        .bind(session_id)
        .map_err(|refusal| crate::delegation::admission_refusal(directory, plan.root, refusal))?;
    let slot = admission
        .start()
        .await
        .map_err(|_| crate::delegation::stopped_before_start())?;
    let result = Box::pin(crate::prompt::drive_session(
        state, directory, session_id, plan.place, plan.place,
    ))
    .await;
    drop(slot);
    crate::run_usage::settle(state, directory, session_id).await;
    result
}

pub(crate) async fn run(
    state: &AppState,
    directory: &str,
    session_id: &str,
    plan: &ProbePlan<'_>,
) -> ProbeRun {
    let stop = CancellationToken::new();
    let watcher = watch_checks(session_id, stop.clone());
    let driven = drive(state, directory, session_id, plan).await;
    stop.cancel();
    let checks = watcher.await.unwrap_or_default();
    let messages = crate::session::assemble_messages(state, directory, session_id);
    let (steps, finish, summary) = summarised(&messages);
    let stopped = crate::abort::turn_stopped(plan.root)
        || finish == "cancelled"
        || driven.as_ref().err().is_some_and(|error| {
            error.to_string() == crate::delegation::stopped_before_start_message()
        });
    let status = match (&driven, stopped) {
        (_, true) => ProbeStatus::Stopped,
        (Ok(_), false) => ProbeStatus::Finished,
        (Err(_), false) => ProbeStatus::Failed,
    };
    ProbeRun {
        session_id: session_id.to_string(),
        status,
        steps,
        finish,
        summary,
        checks,
    }
}

#[cfg(test)]
#[path = "probe_tests.rs"]
mod tests;
