use super::*;

pub(super) async fn tool_controls(
    gate: &CallGate<'_>,
    name: &str,
    effects: Option<&ToolEffects>,
) -> Option<Decision> {
    let controls = crate::capability::controls::for_session(gate.session_id);
    if controls.is_empty() {
        return None;
    }
    let targets = effects
        .map(|effects| effects.targets.clone())
        .filter(|targets| !targets.is_empty())
        .unwrap_or_else(|| vec![String::from("*")]);
    let verdict = controls.tool(name, effects, false);
    let decision = settle_verdict(gate, verdict, &targets).await;
    (!matches!(decision, Decision::Allowed)).then_some(decision)
}

pub(super) async fn settle_tool(
    gate: &CallGate<'_>,
    request: &(String, Vec<String>, Vec<String>),
    effects: &ToolEffects,
    ctx: &ToolContext,
) -> Decision {
    let normalised = tool_normalised(effects);
    let forced =
        Forced::default().with_secret_files(crate::permission::changes_secret_file(&normalised));
    let targets =
        crate::capability::shell_targets::uniform(&effects.capabilities, &effects.targets);
    let precedence = ordered(
        gate,
        &Called {
            permission: &request.0,
            patterns: &request.1,
            capability_targets: &targets,
            capabilities: &effects.capabilities,
        },
        &normalised,
    );
    let (ruleset, agent_ruleset) =
        forced.rules(&precedence.filtered(gate.ruleset), gate.agent_ruleset);
    let gate = &CallGate {
        ruleset: &ruleset,
        agent_ruleset: &agent_ruleset,
        ..*gate
    };
    let decision = tool_capabilities(gate, effects, &targets, &precedence).await;
    if !matches!(decision, Decision::Allowed) {
        return decision;
    }
    let normalised = without_literal_intents(normalised, &precedence);
    let decision = ask_permission(gate, request, Some(&normalised)).await;
    if !matches!(decision, Decision::Allowed) {
        return decision;
    }
    if let Some(refused) = forced.settle(gate, &request.1).await {
        return refused;
    }
    record_tool_writes(gate.session_id, &ctx.worktree, effects);
    decision
}

async fn tool_capabilities(
    gate: &CallGate<'_>,
    effects: &ToolEffects,
    targets: &CapabilityTargets,
    precedence: &Precedence,
) -> Decision {
    authorise_capabilities(
        gate,
        &CapabilityCheck {
            capabilities: &effects.capabilities,
            opaque: false,
            patterns: &effects.targets,
            targets,
            shell: false,
            precedence,
        },
    )
    .await
}
