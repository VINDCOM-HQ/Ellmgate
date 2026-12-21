use serde_json::Value;

use super::{ChildRequest, Delegator, agent_rules, scope_of};
use crate::AppState;

pub(crate) struct ChildScope<'a> {
    pub globs: &'a [String],
    pub worktree: &'a str,
}

pub(crate) struct Writes {
    pub root: String,
    pub parent_session_id: String,
    pub globs: Option<Vec<String>>,
}

pub(super) fn requested(input: &Value) -> anyhow::Result<Vec<String>> {
    crate::delegation::normalised_scope(&scope_of(input))
        .map_err(|message| anyhow::anyhow!(message))
}

fn allowed_at_all(rules: &[Value], permission: &str) -> bool {
    crate::permission::decide(crate::permission::TargetKind::Text, permission, "*", rules) != "deny"
}

fn writes_through_the_shell(rules: &[Value], agent_value: &Value) -> bool {
    allowed_at_all(rules, "bash") && !crate::delegation::delegates_read_only(agent_value)
}

pub(super) fn writes_files(delegator: &Delegator, agent_value: &Value) -> bool {
    let rules = agent_rules(agent_value);
    !delegator.read_only
        && (allowed_at_all(&rules, "edit") || writes_through_the_shell(&rules, agent_value))
}

pub(super) fn refuse_unscoped(
    directory: &str,
    parent_session_id: &str,
    delegator: &Delegator,
    writer: bool,
    scope: &[String],
) -> anyhow::Result<()> {
    match crate::delegation::scope_refusal(
        directory,
        parent_session_id,
        &delegator.policy,
        writer,
        scope,
    ) {
        Some(refusal) => Err(refusal),
        None => Ok(()),
    }
}

pub(super) fn writes(
    state: &AppState,
    directory: &str,
    request: &ChildRequest<'_>,
    writer: bool,
    child_session_id: &str,
) -> Option<Writes> {
    writer.then(|| Writes {
        root: request.delegator.root.clone(),
        parent_session_id: request.parent_session_id.to_string(),
        globs: crate::session::session_record(state, directory, child_session_id)
            .as_ref()
            .and_then(crate::delegation::stored_scope),
    })
}

pub(super) fn scope_to_check(
    state: &AppState,
    directory: &str,
    task_id: Option<&str>,
    requested: &[String],
) -> Vec<String> {
    task_id
        .and_then(|task_id| crate::session::session_record(state, directory, task_id))
        .as_ref()
        .and_then(crate::delegation::stored_scope)
        .unwrap_or_else(|| requested.to_vec())
}

pub(super) struct Resumed<'a> {
    pub(super) task_id: &'a str,
    pub(super) permission: &'a Value,
    pub(super) scope: &'a [String],
}

pub(super) fn keeps_scope(
    state: &AppState,
    directory: &str,
    parent_session_id: &str,
    resumed: &Resumed<'_>,
) -> anyhow::Result<()> {
    let record =
        crate::session::session_record(state, directory, resumed.task_id).unwrap_or_default();
    match crate::delegation::resumed_scope_refusal(
        directory,
        parent_session_id,
        &record,
        resumed.scope,
    ) {
        Some(refusal) => Err(refusal),
        None => Ok(()),
    }
}
