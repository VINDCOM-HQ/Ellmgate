use serde_json::{Value, json};

use super::*;

pub(super) struct Launch<'a> {
    pub(super) state: &'a AppState,
    pub(super) directory: &'a str,
    pub(super) parent_session_id: &'a str,
    pub(super) worktree: &'a str,
    pub(super) cwd: &'a str,
    pub(super) child_session_id: String,
    pub(super) description: String,
}

pub(super) fn unavailable_agent(
    directory: &str,
    session_id: &str,
    subagent_type: &str,
) -> anyhow::Error {
    if !agent::withheld_from_this_app(directory, subagent_type) {
        return unknown_agent(directory, subagent_type);
    }
    crate::delegation::refuse(
        directory,
        session_id,
        crate::harness::availability::REFUSAL_PERMISSION,
        crate::harness::availability::refusal_message(subagent_type),
    )
}

fn unknown_agent(directory: &str, subagent_type: &str) -> anyhow::Error {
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
    anyhow::anyhow!(unknown_agent_message(subagent_type, &available))
}

pub(super) fn scope_of(input: &Value) -> Vec<String> {
    input
        .get("scope")
        .and_then(Value::as_array)
        .map(|entries| {
            entries
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

pub(super) fn task_metadata(
    child_session_id: &str,
    provider_id: &str,
    model_id: &str,
) -> Option<crate::tools::ToolMetadata> {
    Some(crate::tools::ToolMetadata::Task(
        ellmgate_engine_api::tool_metadata::TaskMetadata {
            session_id: child_session_id.to_string(),
            model: ellmgate_engine_api::ModelRef {
                provider_id: provider_id.to_string(),
                model_id: model_id.to_string(),
            },
        },
    ))
}

pub(super) fn spawn_background(
    launch: Launch<'_>,
    child_run: ChildRun,
    metadata: Option<crate::tools::ToolMetadata>,
) -> ToolResult {
    let state = launch.state.clone();
    let directory = launch.directory.to_string();
    let worktree = launch.worktree.to_string();
    let cwd = launch.cwd.to_string();
    let child = launch.child_session_id.clone();
    let parent = launch.parent_session_id.to_string();
    let title = launch.description.clone();
    crate::abort::link_child(launch.parent_session_id, &launch.child_session_id);
    tokio::spawn(async move {
        match run_governed_child(&state, &directory, &child, (&worktree, &cwd), child_run).await {
            Ok(result) => {
                let text = final_text(&result);
                crate::event_hub::publish(
                    &directory,
                    crate::event_kind::EventKind::BackgroundTaskFinished,
                    json!({ "sessionId": child, "parentId": parent, "title": title, "result": text }),
                );
            }
            Err(error) => {
                tracing::warn!(error = %error, "a background task failed");
                crate::event_hub::publish(
                    &directory,
                    crate::event_kind::EventKind::BackgroundTaskFailed,
                    json!({ "sessionId": child, "parentId": parent, "title": title }),
                );
            }
        }
    });
    let output = [
        format!("task_id: {}", launch.child_session_id),
        String::new(),
        String::from("Task is running in the background."),
        String::from("Use /tasks to check status, /kill to terminate."),
        String::from("You will be notified when the task completes."),
    ]
    .join("\n");
    ToolResult {
        title: format!("Background: {}", launch.description),
        output,
        metadata,
    }
}

pub(super) async fn run_in_turn(
    launch: Launch<'_>,
    root: &str,
    child_run: ChildRun,
) -> anyhow::Result<Value> {
    crate::abort::link_child(launch.parent_session_id, &launch.child_session_id);
    let paused = crate::delegation::slots::pause(root, launch.parent_session_id);
    let outcome = run_governed_child(
        launch.state,
        launch.directory,
        &launch.child_session_id,
        (launch.worktree, launch.cwd),
        child_run,
    )
    .await;
    crate::delegation::slots::resume(paused).await;
    outcome
}

pub(super) struct Finish<'a> {
    pub(super) root: &'a str,
    pub(super) background: bool,
    pub(super) metadata: Option<crate::tools::ToolMetadata>,
}

pub(super) async fn finish_task(
    launch: Launch<'_>,
    child_run: ChildRun,
    finish: Finish<'_>,
) -> anyhow::Result<ToolResult> {
    if finish.background {
        return Ok(spawn_background(launch, child_run, finish.metadata));
    }
    let child_session_id = launch.child_session_id.clone();
    let title = launch.description.clone();
    let result = run_in_turn(launch, finish.root, child_run).await?;
    Ok(ToolResult {
        title,
        output: task_result(&child_session_id, &result),
        metadata: finish.metadata,
    })
}

pub(super) fn task_result(child_session_id: &str, result: &Value) -> String {
    let text = final_text(result);
    format!(
        "task_id: {child_session_id} (for resuming to continue this task if needed)\n\n<task_result>\n{text}\n</task_result>"
    )
}
