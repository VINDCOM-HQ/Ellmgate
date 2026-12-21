use std::time::{Duration, Instant};

use super::*;

pub(crate) fn depth_message(limit: usize) -> String {
    format!(
        "Sub-agent limit reached: sub-agents can be nested at most {limit} levels deep. Do this work in the current session instead of starting another sub-agent."
    )
}

pub(crate) fn depth_refusal(
    directory: &str,
    parent_session_id: &str,
    parent_depth: usize,
    limit: usize,
) -> Option<anyhow::Error> {
    (parent_depth >= limit).then(|| {
        refuse(
            directory,
            parent_session_id,
            DEPTH_PERMISSION,
            depth_message(limit),
        )
    })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct TurnLimits {
    pub max_steps: i64,
    pub deadline: Option<Instant>,
}

impl Default for TurnLimits {
    fn default() -> Self {
        Self {
            max_steps: MAX_AGENT_STEPS,
            deadline: None,
        }
    }
}

fn earlier(left: Option<Instant>, right: Option<Instant>) -> Option<Instant> {
    match (left, right) {
        (Some(left), Some(right)) => Some(left.min(right)),
        (left, right) => left.or(right),
    }
}

impl TurnLimits {
    pub(crate) fn with(self, run: crate::harness::limits::RunLimits) -> Self {
        let max_steps = run
            .max_steps
            .map_or(self.max_steps, |steps| self.max_steps.min(i64::from(steps)));
        let deadline = run.wall_time_secs.and_then(|seconds| {
            Instant::now().checked_add(Duration::from_secs(u64::from(seconds)))
        });
        Self {
            max_steps,
            deadline: earlier(self.deadline, deadline),
        }
    }

    pub(crate) fn exhausted(self, step: i64) -> bool {
        step > self.max_steps
            || self
                .deadline
                .is_some_and(|deadline| Instant::now() >= deadline)
    }
}

pub(crate) fn steps_message(max_steps: i64) -> String {
    format!(
        "Step limit reached: this turn stopped after {max_steps} steps. Report what is finished and what is left."
    )
}

pub(crate) fn refuse_more_steps(directory: &str, session_id: &str, max_steps: i64) -> String {
    let message = steps_message(max_steps);
    audit_refusal(directory, session_id, STEPS_PERMISSION, &message);
    message
}

pub(crate) fn read_only_shell_message() -> String {
    String::from(
        "This sub-agent is read-only: its shell may only run commands that read. Running code, installing packages, containers and any change to files are refused.",
    )
}

pub(crate) fn read_only_mode_message() -> String {
    String::from(
        "Plan and spec modes are read-only: the shell may only run commands that read. Running code, installing packages, containers and any change to files are refused. Switch to the build agent to make changes.",
    )
}

pub(crate) fn read_only_message_for(session_id: &str) -> String {
    if approval_session(session_id) == session_id {
        read_only_mode_message()
    } else {
        read_only_shell_message()
    }
}

pub(crate) fn queue_message(limit: usize) -> String {
    format!(
        "Sub-agent limit reached: at most {limit} sub-agents can be running or waiting in one conversation. Wait for some to finish, or do this work in the current session."
    )
}

pub(crate) fn stopped_before_start_message() -> String {
    String::from("The sub-agent was stopped before it started because its parent was stopped.")
}

pub(crate) fn stopped_before_start() -> anyhow::Error {
    crate::tool_refusal::limit_reached(stopped_before_start_message())
}

pub(crate) fn busy_message() -> String {
    String::from(
        "That sub-agent is still working. Wait for its result before you resume it with task_id.",
    )
}

pub(crate) fn foreign_task_message() -> String {
    String::from("task_id does not name a sub-agent session started from this session")
}

pub(crate) fn integrity_message() -> String {
    String::from(
        "This sub-agent session failed its integrity check, so it cannot start or resume sub-agents. Do this work in the current session.",
    )
}

pub(crate) fn delegation_refusal(
    directory: &str,
    session_id: &str,
    found: &Lineage,
    depth_limit: usize,
) -> Option<anyhow::Error> {
    if !found.intact {
        return Some(refuse(
            directory,
            session_id,
            INTEGRITY_PERMISSION,
            integrity_message(),
        ));
    }
    depth_refusal(directory, session_id, depth_of(found), depth_limit)
}

pub(crate) fn refuse(
    directory: &str,
    session_id: &str,
    permission: &str,
    message: String,
) -> anyhow::Error {
    audit_refusal(directory, session_id, permission, &message);
    crate::tool_refusal::limit_reached(message)
}

pub(crate) fn audit_refusal(directory: &str, session_id: &str, permission: &str, message: &str) {
    crate::denial_tracker::track(crate::denial_tracker::TrackInput {
        session_id,
        kind: crate::denial_tracker::DenialType::Agent,
        permission,
        pattern: "*",
        message: Some(message),
    });
    crate::event_hub::publish(
        directory,
        crate::event_kind::EventKind::AgentPermissionDenied,
        json!({
            "sessionId": session_id,
            "toolName": permission,
            "patterns": ["*"],
            "matchedRule": json!({ "permission": permission, "pattern": "*", "action": "deny" }).to_string(),
        }),
    );
}

pub(crate) fn admission_refusal(
    directory: &str,
    session_id: &str,
    refusal: slots::Refusal,
) -> anyhow::Error {
    match refusal {
        slots::Refusal::Full(limit) => refuse(
            directory,
            session_id,
            QUEUE_PERMISSION,
            queue_message(limit),
        ),
        slots::Refusal::Busy => refuse(directory, session_id, TASK_PERMISSION, busy_message()),
    }
}
