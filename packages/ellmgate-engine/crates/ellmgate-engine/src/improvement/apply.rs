use std::path::Path;

use serde_json::{Value, json};

use crate::AppState;
use crate::diff::{PatchRequest, create_two_files_patch};
use crate::permission::Decision;
use crate::tools::ToolContext;
use crate::tree_capture::ScratchChange;

const TOOL: &str = "apply_patch";

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct Plan {
    pub patch: Option<String>,
    pub skipped: Vec<String>,
    pub drifted: Vec<String>,
}

fn current_text(workspace: &Path, relative: &str) -> Result<Option<String>, ()> {
    match std::fs::read(workspace.join(relative)) {
        Ok(bytes) => String::from_utf8(bytes).map(Some).map_err(drop),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err(()),
    }
}

fn drifted(workspace: &Path, change: &ScratchChange) -> bool {
    current_text(workspace, &change.path).map_or(true, |current| current != change.before)
}

fn section(change: &ScratchChange) -> Vec<String> {
    match (&change.before, &change.after) {
        (None, Some(after)) => std::iter::once(format!("*** Add File: {}", change.path))
            .chain(after.lines().map(|line| format!("+{line}")))
            .collect(),
        (Some(_), None) => vec![format!("*** Delete File: {}", change.path)],
        (Some(before), Some(after)) => [
            format!("*** Update File: {}", change.path),
            String::from("@@"),
        ]
        .into_iter()
        .chain(before.lines().map(|line| format!("-{line}")))
        .chain(after.lines().map(|line| format!("+{line}")))
        .collect(),
        (None, None) => Vec::new(),
    }
}

pub(crate) fn patch_text(changes: &[&ScratchChange]) -> Option<String> {
    let sections: Vec<String> = changes.iter().flat_map(|change| section(change)).collect();
    if sections.is_empty() {
        return None;
    }
    let mut lines = vec![String::from("*** Begin Patch")];
    lines.extend(sections);
    lines.push(String::from("*** End Patch"));
    Some(lines.join("\n"))
}

fn planned_op(change: &ScratchChange) -> Option<(String, &'static str)> {
    let kind = match (&change.before, &change.after) {
        (None, Some(_)) => "add",
        (Some(_), None) => "delete",
        (Some(_), Some(_)) => "update",
        (None, None) => return None,
    };
    Some((change.path.clone(), kind))
}

fn parsed_op(op: &crate::patch::FileOp) -> (String, &'static str) {
    match op {
        crate::patch::FileOp::Create { path, .. } => (path.clone(), "add"),
        crate::patch::FileOp::Remove { path } => (path.clone(), "delete"),
        crate::patch::FileOp::Modify {
            path, rename_to, ..
        } => (
            path.clone(),
            if rename_to.is_some() {
                "move"
            } else {
                "update"
            },
        ),
    }
}

pub(crate) fn verified(patch: &str, expected: &[&ScratchChange]) -> bool {
    let Ok(parsed) = crate::patch::parse_document(patch) else {
        return false;
    };
    let mut found: Vec<(String, &str)> = parsed.iter().map(parsed_op).collect();
    let mut wanted: Vec<(String, &str)> = expected
        .iter()
        .filter_map(|change| planned_op(change))
        .collect();
    found.sort();
    wanted.sort();
    found == wanted
}

fn appliable(change: &ScratchChange) -> bool {
    change.appliable() && crate::tree_capture::safe_relative(&change.path)
}

pub(crate) fn plan(changes: &[ScratchChange], workspace: &Path) -> Plan {
    let (appliable, skipped): (Vec<&ScratchChange>, Vec<&ScratchChange>) =
        changes.iter().partition(|change| appliable(change));
    let drifted: Vec<String> = appliable
        .iter()
        .filter(|change| drifted(workspace, change))
        .map(|change| change.path.clone())
        .collect();
    let patch = patch_text(&appliable).filter(|patch| verified(patch, &appliable));
    Plan {
        patch: if drifted.is_empty() { patch } else { None },
        skipped: skipped.iter().map(|change| change.path.clone()).collect(),
        drifted,
    }
}

pub(crate) fn still_current(changes: &[ScratchChange], workspace: &Path) -> bool {
    changes
        .iter()
        .filter(|change| appliable(change))
        .all(|change| !drifted(workspace, change))
}

pub(crate) fn shown_diff(changes: &[ScratchChange]) -> String {
    changes
        .iter()
        .filter(|change| change.appliable())
        .map(|change| {
            create_two_files_patch(&PatchRequest::for_file(
                &change.path,
                change.before.as_deref().unwrap_or_default(),
                change.after.as_deref().unwrap_or_default(),
            ))
        })
        .collect::<Vec<String>>()
        .join("\n")
}

pub(crate) struct ApplyScope<'a> {
    pub state: &'a AppState,
    pub directory: &'a str,
    pub session_id: &'a str,
    pub assistant_id: &'a str,
    pub agent: &'a str,
    pub worktree: &'a str,
}

fn drift_refusal() -> anyhow::Error {
    anyhow::anyhow!(
        "Not applied: a file changed in the workspace while you were asked, so the result no longer fits it."
    )
}

async fn screened(
    hooks: &dyn crate::bot_seam::BotWorkerHooks,
    scope: &ApplyScope<'_>,
    input: &Value,
) -> Option<anyhow::Error> {
    let offered = crate::prompt::unoffered_tools::OfferedTools::for_session(
        scope.directory,
        scope.session_id,
        scope.agent,
    );
    if let Some(refused) = offered.refusal(scope.directory, scope.session_id, TOOL) {
        return Some(refused);
    }
    let screen = crate::prompt::ToolScreen {
        directory: scope.directory,
        session_id: scope.session_id,
        name: TOOL,
        input,
        mcp_server: None,
        gateway_tool: false,
    };
    crate::prompt::screen_tool_with(hooks, &screen).await
}

async fn decided(
    hooks: &dyn crate::bot_seam::BotWorkerHooks,
    scope: &ApplyScope<'_>,
    input: &Value,
    ctx: &ToolContext,
    still_current: &(dyn Fn() -> bool + Sync),
) -> anyhow::Result<crate::tools::ToolResult> {
    if let Some(refused) = screened(hooks, scope, input).await {
        return Err(refused);
    }
    let rules =
        crate::delegation::govern(scope.state, scope.directory, scope.session_id, scope.agent);
    let outside = crate::prompt::GateContext {
        directory: scope.directory,
        session_id: scope.session_id,
        ruleset: &rules.ruleset,
        agent_ruleset: &rules.agent_ruleset,
    };
    let canonical = crate::prompt::authorise_external_directory(&outside, TOOL, input, ctx)
        .await
        .map_err(|(error, _)| error)?;
    let gate = crate::capability::gate::CallGate {
        directory: scope.directory,
        session_id: scope.session_id,
        ruleset: &rules.ruleset,
        agent_ruleset: &rules.agent_ruleset,
    };
    match crate::capability::gate::authorise_call(&gate, TOOL, &canonical, ctx, "").await {
        None | Some(Decision::Allowed) if !still_current() => Err(drift_refusal()),
        None | Some(Decision::Allowed) => crate::tools::dispatch(TOOL, &canonical, ctx),
        Some(Decision::Denied(denial)) => Err(crate::tool_refusal::permission_denied_by(&denial)),
        Some(Decision::Rejected(message)) => {
            Err(crate::tool_refusal::permission_rejected(message.as_deref()))
        }
    }
}

fn tool_state(
    input: &Value,
    result: &anyhow::Result<crate::tools::ToolResult>,
    start: u64,
) -> Value {
    match result {
        Ok(done) => json!({
            "status": "completed",
            "input": input,
            "output": crate::security_seam::hooks().redact_tool_output(done.output.clone()),
            "metadata": done.metadata,
            "title": done.title,
            "time": { "start": start, "end": crate::clock::now_ms() },
        }),
        Err(error) => {
            crate::tool_refusal::failed_state(input, error, json!(start), crate::clock::now_ms())
        }
    }
}

pub(crate) async fn run_patch(
    scope: &ApplyScope<'_>,
    patch: &str,
    still_current: impl Fn() -> bool + Sync,
) -> bool {
    run_patch_under(crate::bot_seam::hooks(), scope, patch, still_current).await
}

pub(crate) async fn run_patch_under(
    hooks: &dyn crate::bot_seam::BotWorkerHooks,
    scope: &ApplyScope<'_>,
    patch: &str,
    still_current: impl Fn() -> bool + Sync,
) -> bool {
    let input = json!({ "patchText": patch });
    let worktree = dunce::simplified(Path::new(scope.worktree))
        .to_string_lossy()
        .into_owned();
    let ctx = ToolContext {
        session_id: scope.session_id.to_string(),
        message_id: scope.assistant_id.to_string(),
        worktree: worktree.clone(),
        cwd: worktree,
        directory: scope.directory.to_string(),
    };
    let start = crate::clock::now_ms();
    let result = decided(hooks, scope, &input, &ctx, &still_current).await;
    let latency = crate::tool_execution_audit::elapsed_ms(Some(start), crate::clock::now_ms());
    crate::tool_execution_audit::record(scope.directory, scope.session_id, TOOL, &result, latency);
    let part = json!({
        "id": crate::id_mint::mint_string(crate::id_mint::EidKind::Block),
        "messageId": scope.assistant_id,
        "sessionId": scope.session_id,
        "type": "tool",
        "tool": TOOL,
        "callId": format!("improvement-{}", crate::id_mint::scratch_token()),
        "state": tool_state(&input, &result, start),
    });
    crate::session::update_part(scope.state, scope.directory, &part, None);
    result.is_ok()
}

#[cfg(test)]
#[path = "apply_tests.rs"]
mod tests;
