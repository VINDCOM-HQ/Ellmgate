use serde_json::Value;

use super::*;

pub(super) struct ShellPrelude {
    pub(super) analysis: Analysis,
    pub(super) pin: crate::capability::script_pins::Pin,
    pub(super) located: crate::protected_locations::Screened,
    pub(super) found: Vec<crate::protected_locations::Found>,
}

pub(super) fn shell_prelude(
    gate: &CallGate<'_>,
    command: &str,
    shell: &str,
    cwd: &str,
) -> ShellPrelude {
    let (analysis, pin) =
        crate::capability::analyse_and_pin_for(gate.session_id, command, shell, cwd);
    let env = crate::protected_locations::for_session(gate.session_id, gate.directory);
    let base = env.base(cwd);
    let found = crate::protected_locations::shell_found(
        &env,
        &base,
        command,
        crate::capability::Dialect::of_shell(shell),
        &analysis,
    );
    let located = crate::protected_locations::screen_found(&env, &found, command);
    ShellPrelude {
        analysis,
        pin,
        located,
        found,
    }
}

pub(crate) const SHELL_ANALYSIS_PERMISSION: &str = "shell_analysis_failed";

pub(crate) fn analysed_safely<T>(
    gate: &CallGate<'_>,
    analyse: impl FnOnce() -> T,
) -> Result<T, Decision> {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(analyse))
        .map_err(|_| analysis_failed(gate))
}

pub(super) fn analysis_failed(gate: &CallGate<'_>) -> Decision {
    let message = String::from(
        "This command could not be checked safely, so it was refused. Run a simpler command.",
    );
    crate::delegation::audit_refusal(
        gate.directory,
        gate.session_id,
        SHELL_ANALYSIS_PERMISSION,
        &message,
    );
    Decision::Denied(crate::permission::Denial {
        source: crate::permission::DenialSource::BuiltIn,
        permission: String::from(SHELL_ANALYSIS_PERMISSION),
        pattern: message,
    })
}

pub(super) fn read_only_blocks(gate: &CallGate<'_>, prelude: &ShellPrelude) -> bool {
    let located = &prelude.located;
    crate::delegation::is_read_only(gate.session_id)
        && (!prelude.analysis.read_only_admitted()
            || located.unresolved.is_some()
            || !located.policy.is_empty())
}

pub(super) fn read_only_refusal(gate: &CallGate<'_>) -> Decision {
    let message = crate::delegation::read_only_message_for(gate.session_id);
    crate::delegation::audit_refusal(
        gate.directory,
        gate.session_id,
        crate::delegation::READ_ONLY_SHELL_PERMISSION,
        &message,
    );
    Decision::Denied(crate::permission::Denial {
        source: crate::permission::DenialSource::BuiltIn,
        permission: String::from(crate::delegation::READ_ONLY_SHELL_PERMISSION),
        pattern: message,
    })
}

pub(super) fn protected_refusal(
    gate: &CallGate<'_>,
    screened: &crate::protected_locations::Screened,
) -> Option<Decision> {
    let (category, path) = screened.protected.as_ref()?;
    Some(Decision::Denied(crate::protected_locations::denial(
        gate.directory,
        gate.session_id,
        *category,
        path,
    )))
}

pub(super) async fn policy_asks(
    gate: &CallGate<'_>,
    screened: &crate::protected_locations::Screened,
) -> Option<Decision> {
    for capability in [Capability::PersistenceWrite, Capability::RootDelete] {
        let patterns: Vec<String> = screened
            .policy
            .iter()
            .filter(|(found, _)| *found == capability)
            .map(|(_, path)| path.clone())
            .collect();
        if patterns.is_empty() || !names(gate, capability) {
            continue;
        }
        let decision = ask_capability(gate, capability, &patterns).await;
        if !matches!(decision, Decision::Allowed) {
            return Some(decision);
        }
    }
    if screened.unresolved.is_none() && screened.read.is_none() {
        return None;
    }
    if crate::delegation::is_read_only(gate.session_id) {
        return Some(read_only_refusal(gate));
    }
    None
}

pub(super) async fn guard_screened(
    gate: &CallGate<'_>,
    screened: &crate::protected_locations::Screened,
    command: &str,
) -> Option<Decision> {
    if let Some(refused) = protected_refusal(gate, screened) {
        return Some(refused);
    }
    if crate::delegation::is_read_only(gate.session_id) && !screened.policy.is_empty() {
        return Some(read_only_refusal(gate));
    }
    if let Some(refused) = policy_asks(gate, screened).await {
        return Some(refused);
    }
    let capability = match screened.unresolved? {
        crate::protected_locations::Change::Remove => Capability::FileDelete,
        crate::protected_locations::Change::Write | crate::protected_locations::Change::Fill => {
            Capability::FileWrite
        }
    };
    let decision = forced_ask(gate, capability, "unplaced_write", &[command.to_string()]).await;
    (!matches!(decision, Decision::Allowed)).then_some(decision)
}

pub(super) async fn guard_locations(
    gate: &CallGate<'_>,
    env: &crate::protected_locations::Environment,
    targets: &[(std::path::PathBuf, crate::protected_locations::Change)],
) -> Option<Decision> {
    let screened = crate::protected_locations::screen(env, targets);
    guard_screened(gate, &screened, "").await
}

pub(crate) fn tool_location_targets(
    env: &crate::protected_locations::Environment,
    name: &str,
    input: &Value,
    ctx: &ToolContext,
) -> Vec<(std::path::PathBuf, crate::protected_locations::Change)> {
    let worktree = env.base(&ctx.worktree);
    tool_effects(name, input, ctx)
        .map(|effects| crate::protected_locations::intent_targets(env, &worktree, &effects.intents))
        .unwrap_or_default()
}

pub(crate) fn protected_tool_target(
    gate: &CallGate<'_>,
    name: &str,
    input: &Value,
    ctx: &ToolContext,
) -> Option<crate::permission::Denial> {
    let env = crate::protected_locations::for_session(gate.session_id, gate.directory);
    let targets = tool_location_targets(&env, name, input, ctx);
    let (category, path) = crate::protected_locations::screen(&env, &targets).protected?;
    Some(crate::protected_locations::denial(
        gate.directory,
        gate.session_id,
        category,
        &path,
    ))
}
