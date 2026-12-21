use std::collections::{HashMap, HashSet};

use futures_util::future::join_all;
use serde_json::{Value, json};

use super::ToolResult;
use crate::AppState;
use crate::{agent, clock, id_mint, permission, project, session};

pub fn is_task_or_teammate(name: &str) -> bool {
    name == "task" || name == "teammate"
}

fn parent_agent(
    state: &AppState,
    directory: &str,
    parent_session_id: &str,
    message_id: &str,
) -> String {
    crate::session::repository(&state.storage, "read_message")
        .and_then(|repository| {
            repository
                .message(
                    &project::resolve_project_id(directory),
                    parent_session_id,
                    message_id,
                )
                .ok()
                .flatten()
        })
        .and_then(|message| {
            message
                .get("agent")
                .and_then(Value::as_str)
                .map(str::to_string)
        })
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| crate::agent_controls::default_for(directory, None))
}

fn agent_rules(agent_value: &Value) -> Vec<Value> {
    agent_value
        .get("permission")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
}

fn resolve_child_model(
    directory: &str,
    agent_value: &Value,
    fallback: &(String, String),
    routing_text: &str,
) -> anyhow::Result<(String, String)> {
    let fallback = crate::turn_gate::ModelRef {
        provider_id: fallback.0.clone(),
        model_id: fallback.1.clone(),
    };
    crate::agent_request::subagent_model(directory, agent_value, &fallback, routing_text)
        .map(|model| (model.provider_id, model.model_id))
        .map_err(|refusal| anyhow::Error::new(crate::turn_gate::TurnRefused(refusal)))
}

async fn ensure_task_allowed(
    directory: &str,
    parent_session_id: &str,
    subagent_type: &str,
    rules: &crate::delegation::SessionRules,
) -> anyhow::Result<()> {
    let patterns = [subagent_type.to_string()];
    let always = [String::from("*")];
    match permission::ask_with_agent_ruleset(permission::AskRequest {
        directory,
        session_id: parent_session_id,
        permission: "task",
        patterns: &patterns,
        always: &always,
        ruleset: &rules.ruleset,
        is_mcp: false,
        agent_ruleset: Some(&rules.agent_ruleset),
        normalised: None,
        severity: permission::AskSeverity::default(),
    })
    .await
    {
        permission::Decision::Allowed => Ok(()),
        permission::Decision::Denied(denial) => {
            Err(crate::tool_refusal::permission_denied_by(&denial))
        }
        permission::Decision::Rejected(message) => {
            Err(crate::tool_refusal::permission_rejected(message.as_deref()))
        }
    }
}

pub(crate) struct Delegator {
    pub depth: usize,
    pub agent: String,
    pub read_only: bool,
    pub root: String,
    pub rules: crate::delegation::SessionRules,
    pub limits: crate::harness::limits::RunLimits,
    pub policy: crate::harness::limits::DelegationPolicy,
}

pub(crate) fn delegator(
    state: &AppState,
    directory: &str,
    parent_session_id: &str,
    message_id: &str,
) -> anyhow::Result<Delegator> {
    let governed = crate::delegation::lineage_checked(state, directory, parent_session_id);
    let agent = parent_agent(state, directory, parent_session_id, message_id);
    let limits = crate::delegation::limits::for_agent(&agent);
    let depth = crate::delegation::depth_of(&governed.lineage);
    let depth_limit = crate::delegation::limits::depth_for_agent(&agent, depth);
    if let Some(refusal) = crate::delegation::delegation_refusal(
        directory,
        parent_session_id,
        &governed.lineage,
        depth_limit,
    ) {
        return Err(refusal);
    }
    let read_only = crate::delegation::delegations_read_only(directory, &agent);
    let rules = crate::delegation::govern_with(directory, parent_session_id, &agent, &governed);
    Ok(Delegator {
        root: crate::delegation::root_in(&governed.lineage, parent_session_id),
        depth,
        policy: crate::harness::limits::delegation(&agent),
        agent,
        read_only,
        rules,
        limits,
    })
}

fn child_permission(child_agent: &Value, delegator: &Delegator) -> Value {
    crate::delegation::child_restrictions(&agent_rules(child_agent), delegator.read_only)
}

fn create_child_session(
    state: &AppState,
    directory: &str,
    parent_session_id: &str,
    title: String,
    permission: Value,
    delegator: &Delegator,
) -> anyhow::Result<String> {
    let record = session::create_delegated_session(
        state,
        directory,
        &project::resolve_project_id(directory),
        parent_session_id,
        title,
        permission,
        crate::delegation::delegation_record(
            &delegator.agent,
            None,
            Some(crate::delegation::Position {
                root: &delegator.root,
                depth: delegator.depth + 1,
            }),
        ),
    );
    record
        .get("id")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
        .map(str::to_string)
        .ok_or_else(|| anyhow::anyhow!("the sub-agent session could not be created"))
}

pub(crate) struct ChildRequest<'a> {
    pub parent_session_id: &'a str,
    pub delegator: &'a Delegator,
    pub agent_value: &'a Value,
    pub title: String,
    pub task_id: Option<&'a str>,
}

#[cfg(test)]
pub(crate) async fn open_child(
    state: &AppState,
    directory: &str,
    request: &ChildRequest<'_>,
) -> anyhow::Result<String> {
    let unscoped = scope::ChildScope {
        globs: &[],
        worktree: directory,
    };
    open_scoped_child(state, directory, request, &unscoped).await
}

pub(crate) async fn open_scoped_child(
    state: &AppState,
    directory: &str,
    request: &ChildRequest<'_>,
    scope: &scope::ChildScope<'_>,
) -> anyhow::Result<String> {
    let subagent_type = request
        .agent_value
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or_default();
    ensure_task_allowed(
        directory,
        request.parent_session_id,
        subagent_type,
        &request.delegator.rules,
    )
    .await?;
    let permission = crate::delegation::scoped(
        child_permission(request.agent_value, request.delegator),
        scope.globs,
        scope.worktree,
    );
    if let Some(task_id) = request.task_id {
        let resumed = scope::Resumed {
            task_id,
            permission: &permission,
            scope: scope.globs,
        };
        return resumed_child(state, directory, request, &resumed);
    }
    create_child_session(
        state,
        directory,
        request.parent_session_id,
        request.title.clone(),
        permission,
        request.delegator,
    )
}

fn check_resumable(
    state: &AppState,
    directory: &str,
    parent_session_id: &str,
    task_id: &str,
) -> anyhow::Result<()> {
    let record = crate::delegation::read_fresh(state, directory, task_id)
        .filter(|(found, _)| crate::delegation::owns_child(found, parent_session_id));
    let Some((record, floor)) = record else {
        return Err(crate::delegation::refuse(
            directory,
            parent_session_id,
            crate::delegation::TASK_PERMISSION,
            crate::delegation::foreign_task_message(),
        ));
    };
    if !crate::delegation::sealed_since(state, &record, floor) {
        return Err(crate::delegation::refuse(
            directory,
            parent_session_id,
            crate::delegation::INTEGRITY_PERMISSION,
            crate::delegation::integrity_message(),
        ));
    }
    Ok(())
}

fn resumed_child(
    state: &AppState,
    directory: &str,
    request: &ChildRequest<'_>,
    resumed: &scope::Resumed<'_>,
) -> anyhow::Result<String> {
    check_resumable(state, directory, request.parent_session_id, resumed.task_id)?;
    scope::keeps_scope(state, directory, request.parent_session_id, resumed)?;
    crate::delegation::redelegate(
        state,
        directory,
        resumed.task_id,
        &request.delegator.agent,
        resumed.permission,
    )?;
    Ok(resumed.task_id.to_string())
}

fn admitted(
    directory: &str,
    request: &ChildRequest<'_>,
) -> anyhow::Result<crate::delegation::slots::Admission> {
    crate::delegation::slots::admit(crate::delegation::slots::Admitting {
        root: &request.delegator.root,
        session_id: request.task_id,
        parent_session_id: request.parent_session_id,
        limits: request.delegator.limits,
    })
    .map_err(|refusal| {
        crate::delegation::admission_refusal(directory, request.parent_session_id, refusal)
    })
}

fn bound(
    directory: &str,
    parent_session_id: &str,
    mut admission: crate::delegation::slots::Admission,
    child_session_id: &str,
) -> anyhow::Result<crate::delegation::slots::Admission> {
    admission.bind(child_session_id).map_err(|refusal| {
        crate::delegation::admission_refusal(directory, parent_session_id, refusal)
    })?;
    Ok(admission)
}

pub(crate) struct ChildPrompt<'a> {
    pub agent: &'a str,
    pub provider_id: &'a str,
    pub model_id: &'a str,
    pub text: &'a str,
}

impl<'a> ChildPrompt<'a> {
    fn of(agent: &'a str, model: &'a (String, String), text: &'a str) -> Self {
        Self {
            agent,
            provider_id: &model.0,
            model_id: &model.1,
            text,
        }
    }
}

fn write_child_prompt(
    state: &AppState,
    directory: &str,
    child_session_id: &str,
    prompt: &ChildPrompt<'_>,
) {
    let ChildPrompt {
        agent: agent_name,
        provider_id,
        model_id,
        text: prompt_text,
    } = *prompt;
    let message_id = id_mint::mint_string(id_mint::EidKind::Message);
    let user_message = json!({
        "id": message_id,
        "sessionId": child_session_id,
        "role": "user",
        "time": { "created": clock::now_ms() },
        "agent": agent_name,
        "model": { "providerId": provider_id, "modelId": model_id },
    });
    session::update_message(state, directory, &user_message);
    let part = json!({
        "id": id_mint::mint_string(id_mint::EidKind::Block),
        "messageId": message_id,
        "sessionId": child_session_id,
        "type": "text",
        "text": prompt_text,
    });
    session::update_part(state, directory, &part, None);
}

fn final_text(result: &Value) -> String {
    result
        .get("parts")
        .and_then(Value::as_array)
        .and_then(|parts| {
            parts
                .iter()
                .rev()
                .find(|part| part.get("type").and_then(Value::as_str) == Some("text"))
        })
        .and_then(|part| part.get("text").and_then(Value::as_str))
        .unwrap_or("")
        .to_string()
}

fn unknown_agent_message(subagent_type: &str, available: &str) -> String {
    format!(
        "Unknown agent type: {subagent_type} is not a valid agent type. Available agents: {available}"
    )
}

fn build_task_prompt(prompt: &str, scope: &[String], acceptance: Option<&str>) -> String {
    let mut sections: Vec<String> = Vec::new();
    if !scope.is_empty() {
        sections.push(String::new());
        sections.push(String::from("## Scope"));
        sections.push(String::from(
            "You may only modify these files or paths (relative to the project root):",
        ));
        for entry in scope {
            sections.push(format!("- {entry}"));
        }
        sections.push(String::from("Do not modify files outside this scope."));
    }
    if let Some(criteria) = acceptance {
        sections.push(String::new());
        sections.push(String::from("## Acceptance criteria"));
        sections.push(criteria.to_string());
    }
    if sections.is_empty() {
        return prompt.to_string();
    }
    let mut all = vec![prompt.to_string()];
    all.extend(sections);
    all.join("\n")
}

mod definitions;
mod launch;
mod run;
mod scope;
pub use definitions::definitions;
use definitions::render_agents;
pub use definitions::with_targets;
use launch::{Finish, Launch, finish_task, scope_of, task_metadata, unavailable_agent};
use run::{ChildRun, run_governed_child};

struct TaskInput<'a> {
    subagent_type: &'a str,
    prompt: &'a str,
    description: &'a str,
}

fn task_input(input: &Value) -> anyhow::Result<TaskInput<'_>> {
    crate::ids::optional_field(input, "task_id", crate::ids::IdKind::Session)?;
    let subagent_type = input
        .get("subagent_type")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow::anyhow!("subagent_type is required"))?;
    let prompt = input
        .get("prompt")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow::anyhow!("prompt is required"))?;
    let description = input
        .get("description")
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .unwrap_or(subagent_type);
    Ok(TaskInput {
        subagent_type,
        prompt,
        description,
    })
}

async fn open_admitted_child(
    state: &AppState,
    directory: &str,
    request: &ChildRequest<'_>,
    scope: &scope::ChildScope<'_>,
) -> anyhow::Result<(String, crate::delegation::slots::Admission)> {
    let parent_session_id = request.parent_session_id;
    let admission = admitted(directory, request)?;
    let child_session_id = open_scoped_child(state, directory, request, scope).await?;
    let admission = bound(directory, parent_session_id, admission, &child_session_id)?;
    Ok((child_session_id, admission))
}

fn agent_name(agent_value: &Value, fallback: &str) -> String {
    agent_value
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or(fallback)
        .to_string()
}

fn task_prompt(input: &Value, prompt: &str) -> anyhow::Result<(Vec<String>, String)> {
    let scope = scope::requested(input)?;
    let acceptance = input.get("acceptance_criteria").and_then(Value::as_str);
    let full_prompt = build_task_prompt(prompt, &scope, acceptance);
    Ok((scope, full_prompt))
}

fn resumed_task<'a>(
    state: &AppState,
    directory: &str,
    parent_session_id: &str,
    input: &'a Value,
    scope: &[String],
) -> anyhow::Result<Option<&'a str>> {
    let task_id = input.get("task_id").and_then(Value::as_str);
    if let Some(existing) = task_id {
        check_resumable(state, directory, parent_session_id, existing)?;
        let resumed = scope::Resumed {
            task_id: existing,
            permission: &Value::Null,
            scope,
        };
        scope::keeps_scope(state, directory, parent_session_id, &resumed)?;
    }
    Ok(task_id)
}

struct Opened {
    child_session_id: String,
    child_run: ChildRun,
    metadata: Option<crate::tools::ToolMetadata>,
}

async fn opened_task(
    state: &AppState,
    directory: &str,
    request: &ChildRequest<'_>,
    planned: &PlannedTask<'_>,
) -> anyhow::Result<Opened> {
    let writer = scope::writes_files(request.delegator, request.agent_value);
    let checked = scope::scope_to_check(state, directory, request.task_id, planned.scope);
    scope::refuse_unscoped(
        directory,
        request.parent_session_id,
        request.delegator,
        writer,
        &checked,
    )?;
    let (child_session_id, admission) =
        open_admitted_child(state, directory, request, &planned.child_scope()).await?;
    write_child_prompt(state, directory, &child_session_id, &planned.prompt);
    let writes = scope::writes(state, directory, request, writer, &child_session_id);
    Ok(Opened {
        metadata: task_metadata(
            &child_session_id,
            planned.prompt.provider_id,
            planned.prompt.model_id,
        ),
        child_session_id,
        child_run: ChildRun { admission, writes },
    })
}

struct PlannedTask<'a> {
    prompt: ChildPrompt<'a>,
    scope: &'a [String],
    worktree: &'a str,
}

impl<'a> PlannedTask<'a> {
    fn new(prompt: ChildPrompt<'a>, scope: &'a [String], worktree: &'a str) -> Self {
        Self {
            prompt,
            scope,
            worktree,
        }
    }

    fn child_scope(&self) -> scope::ChildScope<'_> {
        scope::ChildScope {
            globs: self.scope,
            worktree: self.worktree,
        }
    }
}

pub async fn execute_task(
    state: &AppState,
    directory: &str,
    parent_session_id: &str,
    worktree: &str,
    cwd: &str,
    message_id: &str,
    input: &Value,
) -> anyhow::Result<ToolResult> {
    let task = task_input(input)?;
    let (scope, full_prompt) = task_prompt(input, task.prompt)?;
    let delegator = delegator(state, directory, parent_session_id, message_id)?;
    let agent_value = agent::agent_get(directory, task.subagent_type)
        .ok_or_else(|| unavailable_agent(directory, parent_session_id, task.subagent_type))?;
    let agent_name = agent_name(&agent_value, task.subagent_type);
    let task_id = resumed_task(state, directory, parent_session_id, input, &scope)?;
    let model = task_model(
        state,
        (directory, parent_session_id),
        &agent_value,
        &full_prompt,
    )?;
    let request = ChildRequest {
        parent_session_id,
        delegator: &delegator,
        agent_value: &agent_value,
        title: format!("{} (@{agent_name} subagent)", task.description),
        task_id,
    };
    let prompt = ChildPrompt::of(&agent_name, &model, &full_prompt);
    let planned = PlannedTask::new(prompt, &scope, worktree);
    let opened = opened_task(state, directory, &request, &planned).await?;
    let launch = Launch {
        state,
        directory,
        parent_session_id,
        worktree,
        cwd,
        child_session_id: opened.child_session_id,
        description: task.description.to_string(),
    };
    let finish = Finish {
        root: &delegator.root,
        background: input.get("background").and_then(Value::as_bool) == Some(true),
        metadata: opened.metadata,
    };
    finish_task(launch, opened.child_run, finish).await
}

fn task_model(
    state: &AppState,
    place: (&str, &str),
    agent_value: &Value,
    prompt: &str,
) -> anyhow::Result<(String, String)> {
    let (directory, parent_session_id) = place;
    let fallback_model = session::last_model(state, directory, parent_session_id);
    resolve_child_model(directory, agent_value, &fallback_model, prompt)
}

mod team;

pub use team::execute_teammate;
#[cfg(test)]
use team::*;

#[cfg(test)]
mod tests;

#[cfg(test)]
#[path = "task_teammate/governance/tests.rs"]
mod governance;
