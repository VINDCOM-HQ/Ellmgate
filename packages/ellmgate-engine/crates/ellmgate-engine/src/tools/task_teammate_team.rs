use super::*;
use ellmgate_engine_api::tool_metadata::{
    TeammateFailureCode, TeammateOutcome, TeammateStatus, TeammatesMetadata,
};

fn teammate_status(status: &str) -> TeammateStatus {
    match status {
        "completed" => TeammateStatus::Completed,
        "skipped" => TeammateStatus::Skipped,
        _ => TeammateStatus::Failed,
    }
}

pub(super) struct TeammateTask {
    pub(super) id: String,
    pub(super) description: String,
    pub(super) prompt: String,
    pub(super) subagent_type: String,
    pub(super) depends_on: Vec<String>,
}

pub(super) fn parse_teammate_tasks(input: &Value) -> anyhow::Result<Vec<TeammateTask>> {
    let entries = input
        .get("tasks")
        .and_then(Value::as_array)
        .ok_or_else(|| anyhow::anyhow!("tasks is required"))?;
    if entries.len() < 2 {
        return Err(anyhow::anyhow!("teammate requires at least 2 tasks"));
    }
    Ok(entries
        .iter()
        .enumerate()
        .map(|(index, entry)| TeammateTask {
            id: entry
                .get("id")
                .and_then(Value::as_str)
                .map(str::to_string)
                .unwrap_or_else(|| index.to_string()),
            description: entry
                .get("description")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            prompt: entry
                .get("prompt")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            subagent_type: entry
                .get("subagent_type")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            depends_on: entry
                .get("dependsOn")
                .and_then(Value::as_array)
                .map(|deps| {
                    deps.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default(),
        })
        .collect())
}

pub(super) fn plan_dependency_waves(tasks: &[TeammateTask]) -> Result<Vec<Vec<String>>, String> {
    let mut ids = HashSet::new();
    for task in tasks {
        if !ids.insert(task.id.clone()) {
            return Err(format!("Duplicate task id: \"{}\"", task.id));
        }
    }
    for task in tasks {
        for dep in &task.depends_on {
            if dep == &task.id {
                return Err(format!("Task \"{}\" cannot depend on itself", task.id));
            }
            if !ids.contains(dep) {
                return Err(format!(
                    "Task \"{}\" depends on unknown task \"{dep}\"",
                    task.id
                ));
            }
        }
    }
    let mut remaining: Vec<(String, HashSet<String>)> = tasks
        .iter()
        .map(|task| (task.id.clone(), task.depends_on.iter().cloned().collect()))
        .collect();
    let mut done: HashSet<String> = HashSet::new();
    let mut waves: Vec<Vec<String>> = Vec::new();
    while !remaining.is_empty() {
        let ready: Vec<String> = remaining
            .iter()
            .filter(|(_, deps)| deps.iter().all(|dep| done.contains(dep)))
            .map(|(id, _)| id.clone())
            .collect();
        if ready.is_empty() {
            let left = remaining
                .iter()
                .map(|(id, _)| id.clone())
                .collect::<Vec<_>>()
                .join(", ");
            return Err(format!("Circular dependency detected among tasks: {left}"));
        }
        for id in &ready {
            done.insert(id.clone());
        }
        remaining.retain(|(id, _)| !ready.contains(id));
        waves.push(ready);
    }
    Ok(waves)
}

pub(super) fn build_enriched_prompt(
    prompt: &str,
    teammate_context: &str,
    dependency_results: &[String],
) -> String {
    let mut lines = vec![
        prompt.to_string(),
        String::new(),
        String::from("## Team Coordination"),
        String::from("You are part of a team of agents. Here are the teammates and their tasks:"),
        teammate_context.to_string(),
        String::new(),
        String::from(
            "IMPORTANT: Avoid editing files that other teammates are likely modifying. Focus on your specific task scope.",
        ),
        String::from(
            "If you must edit a shared file, make minimal, focused changes to reduce merge conflicts.",
        ),
    ];
    if !dependency_results.is_empty() {
        lines.push(String::new());
        lines.push(String::from("## Results from prerequisite tasks"));
        lines.extend(dependency_results.iter().cloned());
    }
    lines.join("\n")
}

#[derive(Clone)]
pub(super) struct Outcome {
    pub(super) status: String,
    pub(super) description: String,
    pub(super) subagent_type: String,
    pub(super) session_id: Option<String>,
    pub(super) result: Option<String>,
    pub(super) error: Option<String>,
}

pub(super) struct TeammateRun<'a> {
    pub(super) state: &'a AppState,
    pub(super) directory: &'a str,
    pub(super) project: &'a str,
    pub(super) worktree: &'a str,
    pub(super) cwd: &'a str,
    pub(super) parent_session_id: &'a str,
    pub(super) ruleset: &'a [Value],
    pub(super) fallback_model: &'a (String, String),
    pub(super) teammate_context: &'a str,
}

pub(super) async fn run_teammate(
    run: &TeammateRun<'_>,
    dependency_results: Vec<String>,
    task: &TeammateTask,
) -> anyhow::Result<(String, String)> {
    let TeammateRun {
        state,
        directory,
        project,
        worktree,
        cwd,
        parent_session_id,
        ruleset,
        fallback_model,
        teammate_context,
    } = *run;
    let Some(agent_value) = agent::agent_get(directory, &task.subagent_type) else {
        return Err(anyhow::anyhow!(
            "Unknown agent type: {}",
            task.subagent_type
        ));
    };
    let agent_name = agent_value
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or(&task.subagent_type)
        .to_string();

    let enriched = build_enriched_prompt(&task.prompt, teammate_context, &dependency_results);
    let (provider_id, model_id) =
        resolve_child_model(directory, &agent_value, fallback_model, &enriched)?;

    ensure_task_allowed(directory, parent_session_id, &task.subagent_type, ruleset).await?;

    let has_task_permission = agent_has_task_permission(&agent_value);

    let title = format!("Teammate: {} (@{})", task.description, agent_name);
    let child_session_id = create_child_session(
        state,
        directory,
        project,
        parent_session_id,
        title,
        child_permission(has_task_permission),
    );

    write_child_prompt(
        state,
        directory,
        &child_session_id,
        &agent_name,
        &provider_id,
        &model_id,
        &enriched,
    );

    crate::abort::link_child(parent_session_id, &child_session_id);
    let result = run_child_loop(state, directory, &child_session_id, worktree, cwd).await?;
    let text = final_text(&result);
    Ok((child_session_id, text))
}

pub async fn execute_teammate(
    state: &AppState,
    directory: &str,
    parent_session_id: &str,
    worktree: &str,
    cwd: &str,
    message_id: &str,
    input: &Value,
) -> anyhow::Result<ToolResult> {
    let tasks = parse_teammate_tasks(input)?;

    let waves = plan_dependency_waves(&tasks)
        .map_err(|error| anyhow::anyhow!("Invalid teammate task dependencies: {error}"))?;

    let by_id: HashMap<String, &TeammateTask> =
        tasks.iter().map(|task| (task.id.clone(), task)).collect();

    let teammate_context = tasks
        .iter()
        .enumerate()
        .map(|(index, task)| {
            format!(
                "- Teammate {} ({}): {}",
                index + 1,
                task.subagent_type,
                task.description
            )
        })
        .collect::<Vec<_>>()
        .join("\n");

    let ruleset = agent::agent_permission(
        directory,
        &parent_agent(state, directory, parent_session_id, message_id),
    );
    let fallback_model = session::last_model(state, directory, parent_session_id);
    let project = project::resolve_project_id(directory);

    let run = TeammateRun {
        state,
        directory,
        project: &project,
        worktree,
        cwd,
        parent_session_id,
        ruleset: &ruleset,
        fallback_model: &fallback_model,
        teammate_context: &teammate_context,
    };

    let mut outcomes: HashMap<String, Outcome> = HashMap::new();
    let mut failed: HashSet<String> = HashSet::new();

    for wave in &waves {
        let mut runnable: Vec<&TeammateTask> = Vec::new();
        for id in wave {
            let Some(task) = by_id.get(id).copied() else {
                continue;
            };
            if task.depends_on.iter().any(|dep| failed.contains(dep)) {
                failed.insert(id.clone());
                outcomes.insert(
                    id.clone(),
                    Outcome {
                        status: String::from("skipped"),
                        description: task.description.clone(),
                        subagent_type: task.subagent_type.clone(),
                        session_id: None,
                        result: None,
                        error: Some(String::from(
                            "Skipped because a prerequisite task did not complete",
                        )),
                    },
                );
            } else {
                runnable.push(task);
            }
        }

        let handles: Vec<_> = runnable
            .iter()
            .map(|task| {
                let dependency_results: Vec<String> = task
                    .depends_on
                    .iter()
                    .filter_map(|dep| outcomes.get(dep))
                    .filter(|outcome| outcome.status == "completed" && outcome.result.is_some())
                    .map(|outcome| {
                        format!(
                            "### {}\n{}",
                            outcome.description,
                            outcome.result.as_deref().unwrap_or("")
                        )
                    })
                    .collect();
                run_teammate(&run, dependency_results, task)
            })
            .collect();

        let settled = join_all(handles).await;

        for (task, outcome) in runnable.iter().zip(settled) {
            match outcome {
                Ok((session_id, result)) => {
                    outcomes.insert(
                        task.id.clone(),
                        Outcome {
                            status: String::from("completed"),
                            description: task.description.clone(),
                            subagent_type: task.subagent_type.clone(),
                            session_id: Some(session_id),
                            result: Some(result),
                            error: None,
                        },
                    );
                }
                Err(error) => {
                    failed.insert(task.id.clone());
                    outcomes.insert(
                        task.id.clone(),
                        Outcome {
                            status: String::from("error"),
                            description: task.description.clone(),
                            subagent_type: task.subagent_type.clone(),
                            session_id: None,
                            result: None,
                            error: Some(error.to_string()),
                        },
                    );
                }
            }
        }
    }

    let mut summaries: Vec<String> = Vec::with_capacity(tasks.len());
    for (index, task) in tasks.iter().enumerate() {
        let position = index + 1;
        let Some(outcome) = outcomes.get(&task.id) else {
            summaries.push(format!(
                "### Teammate {position}: {}\n**Error:** Unknown error",
                task.description
            ));
            continue;
        };
        let summary = match outcome.status.as_str() {
            "completed" => format!(
                "### Teammate {position}: {}\ntask_id: {}\n\n<teammate_result>\n{}\n</teammate_result>",
                outcome.description,
                outcome.session_id.as_deref().unwrap_or(""),
                outcome.result.as_deref().unwrap_or("")
            ),
            "skipped" => format!(
                "### Teammate {position}: {}\n**Skipped:** a prerequisite task did not complete",
                outcome.description
            ),
            _ => format!(
                "### Teammate {position}: {}\n**Error:** {}",
                outcome.description,
                outcome.error.as_deref().unwrap_or("Unknown error")
            ),
        };
        summaries.push(summary);
    }

    let teammate_metadata: Vec<TeammateOutcome> = tasks
        .iter()
        .map(|task| {
            let outcome = outcomes.get(&task.id);
            TeammateOutcome {
                description: outcome
                    .map(|value| value.description.clone())
                    .unwrap_or_else(|| task.description.clone()),
                agent_name: outcome
                    .map(|value| value.subagent_type.clone())
                    .unwrap_or_else(|| task.subagent_type.clone()),
                session_id: outcome.and_then(|value| value.session_id.clone()),
                status: outcome.map_or(TeammateStatus::Skipped, |value| {
                    teammate_status(&value.status)
                }),
                failure: outcome
                    .filter(|value| value.error.is_some())
                    .map(|_| TeammateFailureCode::TeammateFailed),
            }
        })
        .collect();

    let succeeded = outcomes
        .values()
        .filter(|outcome| outcome.status == "completed")
        .count();
    let total = tasks.len();
    let not_completed = total.saturating_sub(succeeded);
    let title = if not_completed > 0 {
        format!("{succeeded}/{total} teammates completed ({not_completed} failed)")
    } else {
        format!("{succeeded}/{total} teammates completed")
    };

    Ok(ToolResult {
        title,
        output: summaries.join("\n\n"),
        metadata: Some(super::super::ToolMetadata::Teammates(TeammatesMetadata {
            teammates: teammate_metadata,
        })),
    })
}
