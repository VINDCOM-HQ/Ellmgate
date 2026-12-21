use super::*;
use ellmgate_engine_api::tool_metadata::TeammatesMetadata;

#[path = "team_plan.rs"]
mod plan;
#[path = "team_report.rs"]
mod report;
pub(super) use plan::{TeammateTask, parse_teammate_tasks, plan_dependency_waves};
use report::{summaries, teammate_metadata, title};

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

impl Outcome {
    fn of(task: &TeammateTask, status: &str) -> Self {
        Self {
            status: status.to_string(),
            description: task.description.clone(),
            subagent_type: task.subagent_type.clone(),
            session_id: None,
            result: None,
            error: None,
        }
    }

    fn skipped(task: &TeammateTask, reason: &str) -> Self {
        Self {
            error: Some(reason.to_string()),
            ..Self::of(task, "skipped")
        }
    }

    fn settled(task: &TeammateTask, outcome: anyhow::Result<(String, String)>) -> Self {
        match outcome {
            Ok((session_id, result)) => Self {
                session_id: Some(session_id),
                result: Some(result),
                ..Self::of(task, "completed")
            },
            Err(error) => Self {
                error: Some(error.to_string()),
                ..Self::of(task, "error")
            },
        }
    }
}

pub(super) struct TeammateRun<'a> {
    pub(super) state: &'a AppState,
    pub(super) directory: &'a str,
    pub(super) worktree: &'a str,
    pub(super) cwd: &'a str,
    pub(super) parent_session_id: &'a str,
    pub(super) delegator: &'a Delegator,
    pub(super) fallback_model: &'a (String, String),
    pub(super) teammate_context: &'a str,
}

async fn opened_teammate(
    run: &TeammateRun<'_>,
    task: &TeammateTask,
    agent_value: &Value,
    enriched: &str,
) -> anyhow::Result<(String, ChildRun)> {
    let writer = scope::writes_files(run.delegator, agent_value);
    scope::refuse_unscoped(
        run.directory,
        run.parent_session_id,
        run.delegator,
        writer,
        &task.scope,
    )?;
    let agent_name = agent_name(agent_value, &task.subagent_type);
    let (provider_id, model_id) =
        resolve_child_model(run.directory, agent_value, run.fallback_model, enriched)?;
    let request = ChildRequest {
        parent_session_id: run.parent_session_id,
        delegator: run.delegator,
        agent_value,
        title: format!("Teammate: {} (@{})", task.description, agent_name),
        task_id: None,
    };
    let child_scope = scope::ChildScope {
        globs: &task.scope,
        worktree: run.worktree,
    };
    let (child_session_id, admission) =
        open_admitted_child(run.state, run.directory, &request, &child_scope).await?;
    let prompt = ChildPrompt {
        agent: &agent_name,
        provider_id: &provider_id,
        model_id: &model_id,
        text: enriched,
    };
    write_child_prompt(run.state, run.directory, &child_session_id, &prompt);
    let writes = scope::writes(
        run.state,
        run.directory,
        &request,
        writer,
        &child_session_id,
    );
    Ok((child_session_id, ChildRun { admission, writes }))
}

pub(super) async fn run_teammate(
    run: &TeammateRun<'_>,
    dependency_results: Vec<String>,
    task: &TeammateTask,
) -> anyhow::Result<(String, String)> {
    let Some(agent_value) = agent::agent_get(run.directory, &task.subagent_type) else {
        return Err(super::launch::unavailable_agent(
            run.directory,
            run.parent_session_id,
            &task.subagent_type,
        ));
    };
    let enriched = build_enriched_prompt(&task.prompt, run.teammate_context, &dependency_results);
    let (child_session_id, child_run) = opened_teammate(run, task, &agent_value, &enriched).await?;
    crate::abort::link_child(run.parent_session_id, &child_session_id);
    let place = (run.worktree, run.cwd);
    let result = run_governed_child(
        run.state,
        run.directory,
        &child_session_id,
        place,
        child_run,
    )
    .await?;
    Ok((child_session_id, final_text(&result)))
}

fn dependency_results(task: &TeammateTask, outcomes: &HashMap<String, Outcome>) -> Vec<String> {
    task.depends_on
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
        .collect()
}

const PREREQUISITE_FAILED: &str = "a prerequisite task did not complete";
const STOPPED: &str = "the parent was stopped before this teammate started";

struct Waves<'a> {
    outcomes: HashMap<String, Outcome>,
    failed: HashSet<String>,
    by_id: HashMap<String, &'a TeammateTask>,
}

impl<'a> Waves<'a> {
    fn runnable(&mut self, wave: &[String], stopped: bool) -> Vec<&'a TeammateTask> {
        let mut runnable = Vec::new();
        for id in wave {
            let Some(task) = self.by_id.get(id).copied() else {
                continue;
            };
            let blocked = task.depends_on.iter().any(|dep| self.failed.contains(dep));
            if stopped || blocked {
                let reason = if stopped {
                    STOPPED
                } else {
                    PREREQUISITE_FAILED
                };
                self.failed.insert(id.clone());
                self.outcomes
                    .insert(id.clone(), Outcome::skipped(task, reason));
            } else {
                runnable.push(task);
            }
        }
        runnable
    }

    fn settle(&mut self, task: &TeammateTask, outcome: anyhow::Result<(String, String)>) {
        let settled = Outcome::settled(task, outcome);
        if settled.status != "completed" {
            self.failed.insert(task.id.clone());
        }
        self.outcomes.insert(task.id.clone(), settled);
    }
}

async fn run_waves(
    run: &TeammateRun<'_>,
    tasks: &[TeammateTask],
    waves: &[Vec<String>],
) -> HashMap<String, Outcome> {
    let stop = crate::abort::StopWatch::on(run.parent_session_id);
    let mut state = Waves {
        outcomes: HashMap::new(),
        failed: HashSet::new(),
        by_id: tasks.iter().map(|task| (task.id.clone(), task)).collect(),
    };
    for wave in waves {
        let runnable = state.runnable(wave, stop.is_stopped());
        let handles: Vec<_> = runnable
            .iter()
            .map(|task| run_teammate(run, dependency_results(task, &state.outcomes), task))
            .collect();
        let settled = join_all(handles).await;
        for (task, outcome) in runnable.iter().zip(settled) {
            state.settle(task, outcome);
        }
    }
    state.outcomes
}

fn teammate_context(tasks: &[TeammateTask]) -> String {
    tasks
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
        .join("\n")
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
    let delegator = delegator(state, directory, parent_session_id, message_id)?;
    let waves = plan_dependency_waves(&tasks)
        .map_err(|error| anyhow::anyhow!("Invalid teammate task dependencies: {error}"))?;
    let context = teammate_context(&tasks);
    let fallback_model = session::last_model(state, directory, parent_session_id);
    let run = TeammateRun {
        state,
        directory,
        worktree,
        cwd,
        parent_session_id,
        delegator: &delegator,
        fallback_model: &fallback_model,
        teammate_context: &context,
    };
    let paused = crate::delegation::slots::pause(&delegator.root, parent_session_id);
    let outcomes = run_waves(&run, &tasks, &waves).await;
    crate::delegation::slots::resume(paused).await;
    Ok(ToolResult {
        title: title(&tasks, &outcomes),
        output: summaries(&tasks, &outcomes).join("\n\n"),
        metadata: Some(super::super::ToolMetadata::Teammates(TeammatesMetadata {
            teammates: teammate_metadata(&tasks, &outcomes),
        })),
    })
}
