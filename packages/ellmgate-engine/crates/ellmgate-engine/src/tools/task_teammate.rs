use std::collections::{HashMap, HashSet};

use futures_util::future::join_all;
use serde_json::{Value, json};

use super::ToolResult;
use crate::AppState;
use crate::{agent, clock, id_mint, permission, project, session};

const TASK_DESC: &str = include_str!("../../assets/tools/task.txt");
const TEAMMATE_DESC: &str = include_str!("../../assets/tools/teammate.txt");

fn run_child_loop<'a>(
    state: &'a AppState,
    directory: &'a str,
    session_id: &'a str,
    worktree: &'a str,
    cwd: &'a str,
) -> std::pin::Pin<Box<dyn std::future::Future<Output = anyhow::Result<Value>> + Send + 'a>> {
    Box::pin(crate::prompt::drive_session(
        state, directory, session_id, worktree, cwd,
    ))
}

pub fn is_task_or_teammate(name: &str) -> bool {
    name == "task" || name == "teammate"
}

fn dispatchable(agent_value: &Value) -> bool {
    agent_value.get("mode").and_then(Value::as_str) != Some("primary")
        && agent_value.get("hidden").and_then(Value::as_bool) != Some(true)
}

fn render_agents(directory: &str) -> Vec<Value> {
    agent::agents_all(directory)
        .into_iter()
        .filter(dispatchable)
        .collect()
}

fn agent_line(agent_value: &Value) -> String {
    let name = agent_value
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("");
    let description = agent_value
        .get("description")
        .and_then(Value::as_str)
        .unwrap_or("Dispatch this agent only when the user names it.");
    format!("- {name}: {description}")
}

fn description_with_agents(template: &str, directory: &str) -> String {
    let list = render_agents(directory)
        .iter()
        .map(agent_line)
        .collect::<Vec<_>>()
        .join("\n");
    template.replace("{agents}", &list)
}

pub fn definitions(directory: &str) -> Vec<Value> {
    vec![
        json!({
            "type": "function",
            "function": {
                "name": "task",
                "description": description_with_agents(TASK_DESC, directory),
                "parameters": {
                    "type": "object",
                    "properties": {
                        "description": { "type": "string", "description": "Three-to-five word label shown while the sub-agent works" },
                        "prompt": { "type": "string", "description": "Everything the sub-agent needs to do the work: goal, context, files and expected output" },
                        "subagent_type": { "type": "string", "description": "Name of the listed agent that takes the work" },
                        "task_id": { "type": "string", "description": "Id returned by an earlier task call; pass it to carry on in that sub-agent session, or leave it out to open a new session" },
                        "command": { "type": "string", "description": "Slash command that led to this call, when there was one" },
                        "background": { "type": "boolean", "description": "Hand back a task_id at once and keep the sub-agent working detached; /tasks reports progress and /kill stops it" },
                        "scope": { "type": "array", "items": { "type": "string" }, "description": "Project-relative paths or globs the sub-agent is allowed to change; edits elsewhere are reported as out of scope" },
                        "acceptance_criteria": { "type": "string", "description": "Conditions the finished work must meet; the sub-agent is told to meet each one before it reports back" }
                    },
                    "required": ["description", "prompt", "subagent_type"],
                    "additionalProperties": false
                }
            }
        }),
        json!({
            "type": "function",
            "function": {
                "name": "teammate",
                "description": description_with_agents(TEAMMATE_DESC, directory),
                "parameters": {
                    "type": "object",
                    "properties": {
                        "tasks": {
                            "type": "array",
                            "minItems": 2,
                            "description": "Two or more pieces of work for teammates; entries without dependsOn start together, and dependsOn orders the rest into waves that receive earlier results",
                            "items": {
                                "type": "object",
                                "properties": {
                                    "id": { "type": "string", "description": "Label other entries use in dependsOn; the entry's index when omitted" },
                                    "description": { "type": "string", "description": "Three-to-five word label for this teammate" },
                                    "prompt": { "type": "string", "description": "Full brief for this teammate, written so it can work without asking" },
                                    "subagent_type": { "type": "string", "description": "Name of the listed agent this teammate runs as" },
                                    "dependsOn": { "type": "array", "items": { "type": "string" }, "description": "Entry ids to wait for; their results arrive with this brief. Leave it out to start straight away" }
                                },
                                "required": ["description", "prompt", "subagent_type"],
                                "additionalProperties": false
                            }
                        }
                    },
                    "required": ["tasks"],
                    "additionalProperties": false
                }
            }
        }),
    ]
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

fn agent_has_task_permission(agent_value: &Value) -> bool {
    agent_value
        .get("permission")
        .and_then(Value::as_array)
        .map(|rules| {
            rules
                .iter()
                .any(|rule| rule.get("permission").and_then(Value::as_str) == Some("task"))
        })
        .unwrap_or(false)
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
    ruleset: &[Value],
) -> anyhow::Result<()> {
    match permission::ask(
        directory,
        parent_session_id,
        "task",
        &[subagent_type.to_string()],
        &[String::from("*")],
        ruleset,
    )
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

fn child_permission(has_task_permission: bool) -> Value {
    let mut rules = vec![
        json!({ "permission": "todowrite", "pattern": "*", "action": "deny" }),
        json!({ "permission": "todoread", "pattern": "*", "action": "deny" }),
    ];
    if !has_task_permission {
        rules.push(json!({ "permission": "task", "pattern": "*", "action": "deny" }));
    }
    Value::Array(rules)
}

fn create_child_session(
    state: &AppState,
    directory: &str,
    project: &str,
    parent_session_id: &str,
    title: String,
    permission: Value,
) -> String {
    let record = session::create_session(
        state,
        directory,
        project,
        Some(parent_session_id),
        Some(title),
        Some(permission),
    );
    record
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string()
}

fn write_child_prompt(
    state: &AppState,
    directory: &str,
    child_session_id: &str,
    agent_name: &str,
    provider_id: &str,
    model_id: &str,
    prompt_text: &str,
) {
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

const MUTATION_TOOLS: [&str; 3] = ["edit", "write", "apply_patch"];

fn add_file(files: &mut Vec<String>, seen: &mut HashSet<String>, value: &str) {
    if seen.insert(value.to_string()) {
        files.push(value.to_string());
    }
}

fn edited_files(messages: &[Value]) -> Vec<String> {
    let mut files = Vec::new();
    let mut seen = HashSet::new();
    for message in messages {
        if message
            .get("info")
            .and_then(|info| info.get("role"))
            .and_then(Value::as_str)
            != Some("assistant")
        {
            continue;
        }
        let Some(parts) = message.get("parts").and_then(Value::as_array) else {
            continue;
        };
        for part in parts {
            if part.get("type").and_then(Value::as_str) != Some("tool") {
                continue;
            }
            let tool = part.get("tool").and_then(Value::as_str).unwrap_or("");
            if !MUTATION_TOOLS.contains(&tool) {
                continue;
            }
            let Some(state_value) = part.get("state") else {
                continue;
            };
            if state_value.get("status").and_then(Value::as_str) != Some("completed") {
                continue;
            }
            if let Some(path) = state_value
                .get("input")
                .and_then(|input| input.get("filePath"))
                .and_then(Value::as_str)
            {
                add_file(&mut files, &mut seen, path);
            }
            let metadata = state_value.get("metadata").and_then(|value| {
                serde_json::from_value::<super::ToolMetadata>(value.clone()).ok()
            });
            if let Some(metadata) = metadata {
                for path in metadata.edited_paths() {
                    add_file(&mut files, &mut seen, path);
                }
            }
        }
    }
    files
}

fn glob_to_regex(pattern: &str) -> String {
    let mut regex = String::from("^");
    let bytes = pattern.as_bytes();
    let mut index = 0;
    while index < bytes.len() {
        let current = bytes[index] as char;
        match current {
            '*' => {
                if index + 1 < bytes.len() && bytes[index + 1] == b'*' {
                    regex.push_str(".*");
                    index += 2;
                    if index < bytes.len() && bytes[index] == b'/' {
                        index += 1;
                    }
                    continue;
                }
                regex.push_str("[^/]*");
            }
            '?' => regex.push_str("[^/]"),
            '.' | '(' | ')' | '+' | '|' | '^' | '$' | '{' | '}' | '[' | ']' | '\\' => {
                regex.push('\\');
                regex.push(current);
            }
            other => regex.push(other),
        }
        index += 1;
    }
    regex.push('$');
    regex
}

fn glob_match(pattern: &str, text: &str) -> bool {
    regex::Regex::new(&glob_to_regex(pattern))
        .map(|matcher| matcher.is_match(text))
        .unwrap_or(false)
}

fn relative_path(worktree: &str, file: &str) -> String {
    pathdiff::diff_paths(file, worktree)
        .map(|path| path.to_string_lossy().replace('\\', "/"))
        .unwrap_or_else(|| file.to_string())
}

fn files_outside_scope(files: &[String], scope: &[String], worktree: &str) -> Vec<String> {
    let mut outside = Vec::new();
    for file in files {
        let relative = relative_path(worktree, file);
        let in_scope = scope.iter().any(|pattern| {
            pattern.as_str() == relative
                || pattern.as_str() == file.as_str()
                || glob_match(pattern, &relative)
                || glob_match(pattern, file)
        });
        if !in_scope {
            outside.push(file.clone());
        }
    }
    outside
}

fn scope_warning(edited: &[String], scope: &[String], worktree: &str) -> String {
    let outside = files_outside_scope(edited, scope, worktree);
    if outside.is_empty() {
        return String::new();
    }
    let listed = outside
        .iter()
        .map(|file| format!("- {}", relative_path(worktree, file)))
        .collect::<Vec<_>>()
        .join("\n");
    format!(
        "\n\n<scope_warning>\nThis sub-agent modified {} file(s) outside its declared scope (possible scope creep):\n{}\n</scope_warning>",
        outside.len(),
        listed
    )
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

    let Some(agent_value) = agent::agent_get(directory, subagent_type) else {
        let available = render_agents(directory)
            .iter()
            .filter_map(|value| {
                value
                    .get("name")
                    .and_then(Value::as_str)
                    .map(str::to_string)
            })
            .collect::<Vec<_>>()
            .join(", ");
        return Err(anyhow::anyhow!(unknown_agent_message(
            subagent_type,
            &available
        )));
    };
    let agent_name = agent_value
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or(subagent_type)
        .to_string();

    let scope: Vec<String> = input
        .get("scope")
        .and_then(Value::as_array)
        .map(|entries| {
            entries
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    let acceptance = input.get("acceptance_criteria").and_then(Value::as_str);
    let full_prompt = build_task_prompt(prompt, &scope, acceptance);

    let fallback_model = session::last_model(state, directory, parent_session_id);
    let (provider_id, model_id) =
        resolve_child_model(directory, &agent_value, &fallback_model, &full_prompt)?;

    let ruleset = agent::agent_permission(
        directory,
        &parent_agent(state, directory, parent_session_id, message_id),
    );
    ensure_task_allowed(directory, parent_session_id, subagent_type, &ruleset).await?;

    let has_task_permission = agent_has_task_permission(&agent_value);

    let project = project::resolve_project_id(directory);
    let child_session_id = match input.get("task_id").and_then(Value::as_str) {
        Some(existing) if session::session_record(state, directory, existing).is_some() => {
            existing.to_string()
        }
        _ => {
            let title = format!("{description} (@{agent_name} subagent)");
            create_child_session(
                state,
                directory,
                &project,
                parent_session_id,
                title,
                child_permission(has_task_permission),
            )
        }
    };

    write_child_prompt(
        state,
        directory,
        &child_session_id,
        &agent_name,
        &provider_id,
        &model_id,
        &full_prompt,
    );

    let metadata = Some(super::ToolMetadata::Task(
        ellmgate_engine_api::tool_metadata::TaskMetadata {
            session_id: child_session_id.clone(),
            model: ellmgate_engine_api::ModelRef {
                provider_id: provider_id.clone(),
                model_id: model_id.clone(),
            },
        },
    ));

    if input.get("background").and_then(Value::as_bool) == Some(true) {
        let state_clone = state.clone();
        let directory_owned = directory.to_string();
        let worktree_owned = worktree.to_string();
        let cwd_owned = cwd.to_string();
        let child = child_session_id.clone();
        let parent = parent_session_id.to_string();
        let title = description.to_string();
        tokio::spawn(async move {
            match run_child_loop(
                &state_clone,
                &directory_owned,
                &child,
                &worktree_owned,
                &cwd_owned,
            )
            .await
            {
                Ok(result) => {
                    let text = final_text(&result);
                    crate::event_hub::publish(
                        &directory_owned,
                        crate::event_kind::EventKind::BackgroundTaskFinished,
                        json!({ "sessionId": child, "parentId": parent, "title": title, "result": text }),
                    );
                }
                Err(error) => {
                    tracing::warn!(error = %error, "a background task failed");
                    crate::event_hub::publish(
                        &directory_owned,
                        crate::event_kind::EventKind::BackgroundTaskFailed,
                        json!({ "sessionId": child, "parentId": parent, "title": title }),
                    );
                }
            }
        });
        let output = [
            format!("task_id: {child_session_id}"),
            String::new(),
            String::from("Task is running in the background."),
            String::from("Use /tasks to check status, /kill to terminate."),
            String::from("You will be notified when the task completes."),
        ]
        .join("\n");
        return Ok(ToolResult {
            title: format!("Background: {description}"),
            output,
            metadata,
        });
    }

    crate::abort::link_child(parent_session_id, &child_session_id);
    let result = run_child_loop(state, directory, &child_session_id, worktree, cwd).await?;
    let text = final_text(&result);

    let warning = if scope.is_empty() {
        String::new()
    } else {
        let messages = session::assemble_messages(state, directory, &child_session_id);
        scope_warning(&edited_files(&messages), &scope, worktree)
    };

    let output = format!(
        "task_id: {child_session_id} (for resuming to continue this task if needed)\n\n<task_result>\n{text}\n</task_result>{warning}"
    );

    Ok(ToolResult {
        title: description.to_string(),
        output,
        metadata,
    })
}

#[path = "task_teammate_team.rs"]
mod team;

pub use team::execute_teammate;
#[cfg(test)]
use team::*;

#[cfg(test)]
#[path = "task_teammate_tests.rs"]
mod tests;
