use super::*;
use ellmgate_engine_api::tool_metadata::{TeammateFailureCode, TeammateOutcome, TeammateStatus};

fn teammate_status(status: &str) -> TeammateStatus {
    match status {
        "completed" => TeammateStatus::Completed,
        "skipped" => TeammateStatus::Skipped,
        _ => TeammateStatus::Failed,
    }
}

fn summary(position: usize, task: &TeammateTask, outcome: Option<&Outcome>) -> String {
    let Some(outcome) = outcome else {
        return format!(
            "### Teammate {position}: {}\n**Error:** Unknown error",
            task.description
        );
    };
    match outcome.status.as_str() {
        "completed" => format!(
            "### Teammate {position}: {}\ntask_id: {}\n\n<teammate_result>\n{}\n</teammate_result>",
            outcome.description,
            outcome.session_id.as_deref().unwrap_or(""),
            outcome.result.as_deref().unwrap_or("")
        ),
        "skipped" => format!(
            "### Teammate {position}: {}\n**Skipped:** {}",
            outcome.description,
            outcome
                .error
                .as_deref()
                .unwrap_or("a prerequisite task did not complete")
        ),
        _ => format!(
            "### Teammate {position}: {}\n**Error:** {}",
            outcome.description,
            outcome.error.as_deref().unwrap_or("Unknown error")
        ),
    }
}

pub(super) fn summaries(
    tasks: &[TeammateTask],
    outcomes: &HashMap<String, Outcome>,
) -> Vec<String> {
    tasks
        .iter()
        .enumerate()
        .map(|(index, task)| summary(index + 1, task, outcomes.get(&task.id)))
        .collect()
}

pub(super) fn teammate_metadata(
    tasks: &[TeammateTask],
    outcomes: &HashMap<String, Outcome>,
) -> Vec<TeammateOutcome> {
    tasks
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
        .collect()
}

pub(super) fn title(tasks: &[TeammateTask], outcomes: &HashMap<String, Outcome>) -> String {
    let succeeded = outcomes
        .values()
        .filter(|outcome| outcome.status == "completed")
        .count();
    let total = tasks.len();
    let not_completed = total.saturating_sub(succeeded);
    if not_completed > 0 {
        format!("{succeeded}/{total} teammates completed ({not_completed} failed)")
    } else {
        format!("{succeeded}/{total} teammates completed")
    }
}
