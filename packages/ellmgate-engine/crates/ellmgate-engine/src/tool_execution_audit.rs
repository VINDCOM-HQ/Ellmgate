use ellmgate_engine_api::block::ToolFailure;
use serde_json::json;

const STOPPED_BEFORE_RUN: &str = "The user stopped the turn before this tool ran.";
const STOPPED_WHILE_RUNNING: &str = "The user stopped the turn while this tool was running.";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ToolStopped {
    BeforeRun,
    WhileRunning,
}

impl std::fmt::Display for ToolStopped {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self {
            Self::BeforeRun => STOPPED_BEFORE_RUN,
            Self::WhileRunning => STOPPED_WHILE_RUNNING,
        })
    }
}

impl std::error::Error for ToolStopped {}

pub(crate) fn stopped_before_run() -> anyhow::Error {
    anyhow::Error::new(ToolStopped::BeforeRun)
}

pub(crate) fn stopped_while_running() -> anyhow::Error {
    anyhow::Error::new(ToolStopped::WhileRunning)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ExecutionOutcome {
    Success,
    Error,
    Cancelled,
}

impl ExecutionOutcome {
    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Self::Success => "success",
            Self::Error => "error",
            Self::Cancelled => "cancelled",
        }
    }
}

pub(crate) fn outcome_of<T>(result: &anyhow::Result<T>) -> Option<ExecutionOutcome> {
    let error = match result {
        Ok(_) => return Some(ExecutionOutcome::Success),
        Err(error) => error,
    };
    if error.downcast_ref::<ToolStopped>().is_some() {
        return Some(ExecutionOutcome::Cancelled);
    }
    match crate::tool_refusal::failure_of(error).0 {
        ToolFailure::PermissionDenied
        | ToolFailure::PermissionRejected
        | ToolFailure::PolicyDenied => None,
        ToolFailure::QuestionDismissed => Some(ExecutionOutcome::Cancelled),
        ToolFailure::Error => Some(ExecutionOutcome::Error),
    }
}

pub(crate) fn elapsed_ms(started_ms: Option<u64>, now_ms: u64) -> u64 {
    started_ms.map_or(0, |started| now_ms.saturating_sub(started))
}

pub(crate) fn record<T>(
    directory: &str,
    session_id: &str,
    tool_name: &str,
    result: &anyhow::Result<T>,
    latency_ms: u64,
) {
    let Some(outcome) = outcome_of(result) else {
        return;
    };
    crate::event_hub::publish(
        directory,
        crate::event_kind::EventKind::EnterpriseToolCallExecuted,
        json!({
            "sessionId": session_id,
            "toolName": tool_name,
            "outcome": outcome.as_str(),
            "latencyMs": latency_ms,
        }),
    );
}

#[cfg(test)]
#[path = "tool_execution_audit_tests.rs"]
mod tests;
