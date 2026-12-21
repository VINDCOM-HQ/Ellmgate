use ellmgate_engine_config::CheckScript;
use serde_json::Value;

use crate::harness_triggers::TriggerSet;
use crate::prompt::harness_actions::{CheckCall, CheckRun, check_input, run_check_command};

use super::action::{ActionContext, ActionOutcome};
use super::set::{ScriptLookup, script};
use super::stage::{self, StageError, StagedScript};

const STOPPED_MESSAGE: &str = "Stopped: the turn was stopped while the check ran.";

pub(crate) async fn run(
    context: &ActionContext<'_, '_>,
    set: &TriggerSet,
    name: &str,
) -> (ActionOutcome, String) {
    let found = match script(set, name) {
        ScriptLookup::Found(found) => found,
        ScriptLookup::DigestMismatch => return refused(&StageError::DigestMismatch, name),
        ScriptLookup::Unknown => {
            return (
                ActionOutcome::Refused(String::from("unknown_script")),
                format!("Not run: the harness has no check script named `{name}`."),
            );
        }
    };
    let identity = super::set::identity(context.scope.agent, set, found);
    match prepared(context, found) {
        Ok((staged, command)) => dispatched(context, staged, (&command, identity)).await,
        Err(error) => refused(&error, name),
    }
}

fn refused(error: &StageError, name: &str) -> (ActionOutcome, String) {
    (
        ActionOutcome::Refused(error.code().to_string()),
        error.message(name),
    )
}

fn prepared(
    context: &ActionContext<'_, '_>,
    found: &CheckScript,
) -> Result<(StagedScript, String), StageError> {
    let scope = context.scope;
    let base = stage::base_for(&scope.state.storage);
    let staged = stage::stage(found, &base)?;
    let shell = crate::tools::bash::shell(scope.directory);
    let dialect = crate::shell_cwd_probe::classify(&shell);
    let command = stage::command(&staged, staged.interpreter(), dialect)?;
    Ok((staged, command))
}

async fn dispatched(
    context: &ActionContext<'_, '_>,
    staged: StagedScript,
    run: (&str, String),
) -> (ActionOutcome, String) {
    let (command, identity) = run;
    let scope = context.scope;
    let name = staged
        .path()
        .file_stem()
        .map(|stem| stem.to_string_lossy().into_owned())
        .unwrap_or_default();
    let label = super::label::text(&name, context.event.name());
    if stage::verify(&staged).is_err() {
        return refused(&StageError::DigestMismatch, &name);
    }
    let call = CheckCall {
        state: scope.state,
        directory: scope.directory,
        session_id: scope.session_id,
        agent: scope.agent,
        worktree: scope.worktree,
        cwd: scope.cwd,
        assistant_id: scope.assistant_id,
        offered: scope.offered,
    };
    let input = check_input(command, &label);
    let work = stage::running(&staged, run_check_command(&call, &input));
    let run = super::label::within_script((&name, context.event.name()), identity, work).await;
    drop(staged);
    if context.stopped() {
        return (
            ActionOutcome::Skipped("stopped"),
            String::from(STOPPED_MESSAGE),
        );
    }
    settled(run)
}

fn settled(run: CheckRun) -> (ActionOutcome, String) {
    match run.result {
        Ok(tool_result) => (exit_outcome(&tool_result), tool_result.output),
        Err(error) => {
            let outcome = match error_outcome(&error, run.halt) {
                ActionOutcome::Rejected => ActionOutcome::Rejected,
                _ if run.screened => ActionOutcome::Refused(String::from("denied")),
                other => other,
            };
            (outcome, error.to_string())
        }
    }
}

fn exit_outcome(tool_result: &crate::tools::ToolResult) -> ActionOutcome {
    let exit = tool_result
        .metadata
        .as_ref()
        .and_then(|metadata| serde_json::to_value(metadata).ok())
        .and_then(|metadata| metadata.get("exitCode").and_then(Value::as_i64))
        .and_then(|code| i32::try_from(code).ok());
    match exit {
        Some(0) => ActionOutcome::Passed,
        Some(exit) => ActionOutcome::Failed { exit },
        None => ActionOutcome::Failed { exit: -1 },
    }
}

fn error_outcome(error: &anyhow::Error, halt: bool) -> ActionOutcome {
    use ellmgate_engine_api::block::ToolFailure;
    if error.to_string() == crate::capability::script_pins::SCRIPT_CHANGED_MESSAGE {
        return ActionOutcome::Refused(String::from(StageError::DigestMismatch.code()));
    }
    match crate::tool_refusal::failure_of(error).0 {
        _ if halt => ActionOutcome::Rejected,
        ToolFailure::PermissionRejected => ActionOutcome::Rejected,
        ToolFailure::PermissionDenied | ToolFailure::PolicyDenied => {
            ActionOutcome::Refused(String::from("denied"))
        }
        ToolFailure::Error | ToolFailure::QuestionDismissed => {
            ActionOutcome::Refused(String::from("not_run"))
        }
    }
}
