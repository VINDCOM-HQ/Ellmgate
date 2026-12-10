use serde_json::Value;

use super::classes::ExecClass;
use super::controls::{Controls, Refusal, SessionState, Verdict};
use super::precedence::{self, CapabilityTargets, Precedence};
use super::tool_call::{ToolEffects, tool_effects};
use super::{Analysis, Capability, CapabilitySet, canonical_permission, is_capability_permission};
use crate::permission::{AskRequest, AskSeverity, Decision, TargetKind};
use crate::shell_parser::{IntentOrigin, NormalisedCommand};
use crate::tools::ToolContext;

pub(crate) struct CallGate<'a> {
    pub directory: &'a str,
    pub session_id: &'a str,
    pub ruleset: &'a [Value],
    pub agent_ruleset: &'a [Value],
}

fn permission_text(rule: &Value) -> &str {
    rule.get("permission").and_then(Value::as_str).unwrap_or("")
}

fn names(gate: &CallGate<'_>, capability: Capability) -> bool {
    let permission = capability.permission();
    gate.ruleset
        .iter()
        .chain(gate.agent_ruleset.iter())
        .map(permission_text)
        .filter(|candidate| is_capability_permission(candidate))
        .any(|candidate| {
            crate::permission::wildcard_match(&permission, &canonical_permission(candidate))
        })
}

fn restricts(gate: &CallGate<'_>, capability: Capability) -> Option<&'static str> {
    if !names(gate, capability) && !capability.asks_by_default() {
        return None;
    }
    match crate::permission::decide(
        TargetKind::Text,
        &capability.permission(),
        "*",
        gate.ruleset,
    )
    .as_str()
    {
        "deny" => Some("deny"),
        "ask" | "ask_allow_session" | "ask_every_time" => Some("ask"),
        _ => None,
    }
}

fn strictest_restriction(
    gate: &CallGate<'_>,
    already: &CapabilitySet,
) -> Option<(Capability, &'static str)> {
    let restricted: Vec<(Capability, &'static str)> = Capability::ALL
        .into_iter()
        .filter(|capability| !already.contains(capability))
        .filter_map(|capability| restricts(gate, capability).map(|action| (capability, action)))
        .collect();
    restricted
        .iter()
        .find(|(_, action)| *action == "deny")
        .or_else(|| restricted.first())
        .copied()
}

async fn deny_unanalysed(gate: &CallGate<'_>, capability: Capability) -> Decision {
    let every_use = vec![String::from("*")];
    match ask_capability(gate, capability, &every_use).await {
        Decision::Allowed => Decision::Rejected(None),
        refused => refused,
    }
}

async fn ask_capability(
    gate: &CallGate<'_>,
    capability: Capability,
    patterns: &[String],
) -> Decision {
    crate::permission::ask_with_agent_ruleset(AskRequest {
        directory: gate.directory,
        session_id: gate.session_id,
        permission: &capability.permission(),
        patterns,
        always: patterns,
        ruleset: gate.ruleset,
        is_mcp: false,
        agent_ruleset: Some(gate.agent_ruleset),
        normalised: None,
        severity: AskSeverity::default(),
    })
    .await
}

struct CapabilityCheck<'a> {
    capabilities: &'a CapabilitySet,
    opaque: bool,
    patterns: &'a [String],
    targets: &'a CapabilityTargets,
    shell: bool,
    precedence: &'a Precedence,
}

fn targeted_rule(gate: &CallGate<'_>, capability: Capability) -> bool {
    let permission = capability.permission();
    gate.ruleset
        .iter()
        .chain(gate.agent_ruleset.iter())
        .filter(|rule| is_capability_permission(permission_text(rule)))
        .filter(|rule| {
            crate::permission::wildcard_match(
                &permission,
                &canonical_permission(permission_text(rule)),
            )
        })
        .any(|rule| rule.get("pattern").and_then(Value::as_str).unwrap_or("*") != "*")
}

fn asked_patterns<'a>(
    gate: &CallGate<'_>,
    check: &'a CapabilityCheck<'a>,
    capability: Capability,
) -> &'a [String] {
    match check.targets.get(&capability) {
        Some(targets) if !check.shell || targeted_rule(gate, capability) => targets,
        _ => check.patterns,
    }
}

async fn authorise_capabilities(gate: &CallGate<'_>, check: &CapabilityCheck<'_>) -> Decision {
    for capability in check.capabilities {
        if check.precedence.capability_decided_elsewhere(*capability) {
            continue;
        }
        let governed = (check.shell && capability.asks_by_default()) || names(gate, *capability);
        if !governed {
            continue;
        }
        let patterns = asked_patterns(gate, check, *capability);
        let decision = ask_capability(gate, *capability, patterns).await;
        if !matches!(decision, Decision::Allowed) {
            return decision;
        }
    }
    match check
        .opaque
        .then(|| strictest_restriction(gate, check.capabilities))
        .flatten()
    {
        Some((capability, "deny")) => deny_unanalysed(gate, capability).await,
        Some((capability, _)) => ask_unanalysed(gate, capability, check.patterns).await,
        None => Decision::Allowed,
    }
}

async fn ask_unanalysed(
    gate: &CallGate<'_>,
    capability: Capability,
    patterns: &[String],
) -> Decision {
    let approval = vec![serde_json::json!({
        "permission": capability.permission(),
        "pattern": "*",
        "action": "ask",
        "managed": true,
    })];
    crate::permission::ask_with_agent_ruleset(AskRequest {
        directory: gate.directory,
        session_id: gate.session_id,
        permission: &capability.permission(),
        patterns,
        always: &[],
        ruleset: &approval,
        is_mcp: false,
        agent_ruleset: None,
        normalised: None,
        severity: AskSeverity {
            forced: true,
            destructive: true,
        },
    })
    .await
}

fn shell_normalised(command: &str, shell: &str, analysis: &Analysis) -> NormalisedCommand {
    let parsed = crate::tools::bash::normalised_command_for_shell(command, shell);
    let scoped = analysis
        .intents
        .iter()
        .filter(|intent| !parsed.intents.contains(intent))
        .cloned()
        .collect();
    NormalisedCommand {
        scoped,
        opaque: analysis.indeterminate,
        ..parsed
    }
}

struct Called<'a> {
    permission: &'a str,
    patterns: &'a [String],
    capability_targets: &'a CapabilityTargets,
    capabilities: &'a CapabilitySet,
}

fn screened(
    gate: &CallGate<'_>,
    analysis: &Analysis,
    cwd: &str,
    called: &Called<'_>,
) -> Option<Capability> {
    let covering = precedence::covering_literal(
        &precedence::Action {
            kind: crate::permission::TargetKind::Text,
            permission: called.permission,
            patterns: called.patterns,
            capability_targets: called.capability_targets,
            capabilities: called.capabilities,
            intents: &[],
        },
        gate.ruleset,
    );
    super::target_screen::refused(analysis, gate.ruleset, cwd, covering)
}

fn ordered(gate: &CallGate<'_>, called: &Called<'_>, normalised: &NormalisedCommand) -> Precedence {
    let intents: Vec<crate::shell_parser::Intent> = normalised
        .intents
        .iter()
        .chain(normalised.scoped.iter())
        .cloned()
        .collect();
    precedence::decide(
        &precedence::Action {
            kind: crate::permission::TargetKind::Text,
            permission: called.permission,
            patterns: called.patterns,
            capability_targets: called.capability_targets,
            capabilities: called.capabilities,
            intents: &intents,
        },
        gate.ruleset,
    )
}

fn without_literal_intents(
    normalised: NormalisedCommand,
    precedence: &Precedence,
) -> NormalisedCommand {
    let parsed_count = normalised.intents.len();
    let intents = normalised
        .intents
        .iter()
        .enumerate()
        .filter(|(index, _)| !precedence.intent_decided_elsewhere(*index))
        .map(|(_, intent)| intent.clone())
        .collect();
    let scoped = normalised
        .scoped
        .iter()
        .enumerate()
        .filter(|(index, _)| !precedence.intent_decided_elsewhere(parsed_count + index))
        .map(|(_, intent)| intent.clone())
        .collect();
    NormalisedCommand {
        intents,
        scoped,
        ..normalised
    }
}

fn tool_normalised(effects: &ToolEffects) -> NormalisedCommand {
    NormalisedCommand {
        scoped: effects.intents.clone(),
        origin: IntentOrigin::ToolCall,
        ..NormalisedCommand::default()
    }
}

async fn ask_permission(
    gate: &CallGate<'_>,
    request: &(String, Vec<String>, Vec<String>),
    normalised: Option<&NormalisedCommand>,
) -> Decision {
    let (permission, patterns, always) = request;
    crate::permission::ask_with_agent_ruleset(AskRequest {
        directory: gate.directory,
        session_id: gate.session_id,
        permission,
        patterns,
        always,
        ruleset: gate.ruleset,
        is_mcp: false,
        agent_ruleset: Some(gate.agent_ruleset),
        normalised,
        severity: AskSeverity::default(),
    })
    .await
}

struct GateState<'a> {
    session_id: &'a str,
    cwd: &'a str,
}

impl SessionState for GateState<'_> {
    fn runner_allowed(&self) -> bool {
        super::ledger::is_empty(self.session_id)
            && super::surroundings::tree_is_clean(self.session_id, self.cwd)
    }
}

async fn control_denial(gate: &CallGate<'_>, refusal: Refusal) -> Decision {
    let permission = refusal.permission();
    let rule = vec![serde_json::json!({
        "permission": permission,
        "pattern": "*",
        "action": "deny",
        "managed": true,
    })];
    let every_use = vec![String::from("*")];
    match crate::permission::ask_with_agent_ruleset(AskRequest {
        directory: gate.directory,
        session_id: gate.session_id,
        permission: &permission,
        patterns: &every_use,
        always: &[],
        ruleset: &rule,
        is_mcp: false,
        agent_ruleset: None,
        normalised: None,
        severity: AskSeverity::default(),
    })
    .await
    {
        Decision::Allowed => Decision::Rejected(None),
        refused => refused,
    }
}

async fn control_ask(gate: &CallGate<'_>, refusal: Refusal, patterns: &[String]) -> Decision {
    let permission = refusal.permission();
    let rule = vec![serde_json::json!({
        "permission": permission,
        "pattern": "*",
        "action": "ask",
        "managed": true,
    })];
    crate::permission::ask_with_agent_ruleset(AskRequest {
        directory: gate.directory,
        session_id: gate.session_id,
        permission: &permission,
        patterns,
        always: &[],
        ruleset: &rule,
        is_mcp: false,
        agent_ruleset: None,
        normalised: None,
        severity: AskSeverity {
            forced: true,
            destructive: true,
        },
    })
    .await
}

async fn settle_verdict(gate: &CallGate<'_>, verdict: Verdict, patterns: &[String]) -> Decision {
    match verdict {
        Verdict::Allow => Decision::Allowed,
        Verdict::Deny(refusal) => control_denial(gate, refusal).await,
        Verdict::Ask(refusal) => control_ask(gate, refusal, patterns).await,
    }
}

const RUNS_CODE: [ExecClass; 10] = [
    ExecClass::Interpreter,
    ExecClass::InlineCode,
    ExecClass::ScriptCommitted,
    ExecClass::ScriptSessionWritten,
    ExecClass::ScriptOther,
    ExecClass::ProjectRunner,
    ExecClass::PackageManager,
    ExecClass::Unknown,
    ExecClass::Relocated,
    ExecClass::Opaque,
];

fn record_shell_writes(session_id: &str, cwd: &str, analysis: &Analysis) {
    let written: Vec<String> = analysis
        .intents
        .iter()
        .filter_map(|intent| match intent {
            crate::shell_parser::Intent::Write { path } => Some(path.clone()),
            _ => None,
        })
        .collect();
    let writes = analysis.capabilities.contains(&Capability::FileWrite)
        || analysis.capabilities.contains(&Capability::FileDelete);
    let unknown = analysis.unknown_write
        || analysis.indeterminate
        || (writes && written.is_empty())
        || RUNS_CODE.iter().any(|class| analysis.has_class(*class))
        || analysis.has_class(ExecClass::CodeLoading);
    super::ledger::record(session_id, cwd, &written, unknown);
}

fn record_tool_writes(session_id: &str, worktree: &str, effects: &ToolEffects) {
    let written: Vec<String> = effects
        .intents
        .iter()
        .filter_map(|intent| match intent {
            crate::shell_parser::Intent::Write { path } => Some(path.clone()),
            _ => None,
        })
        .collect();
    if !written.is_empty() {
        super::ledger::record(session_id, worktree, &written, false);
    }
}

pub(crate) const BACKGROUND_LIMIT_PERMISSION: &str = "background_processes";

fn over_background_cap(session_id: &str, analysis: &Analysis) -> Option<Decision> {
    let held = crate::background_processes::list(session_id).len();
    (analysis.has_class(ExecClass::Detached)
        && held >= crate::background_processes::max_per_session())
    .then(|| {
        Decision::Denied(crate::permission::Denial {
            source: crate::permission::DenialSource::BuiltIn,
            permission: String::from(BACKGROUND_LIMIT_PERMISSION),
            pattern: String::from("*"),
        })
    })
}

pub(crate) async fn authorise_shell(
    gate: &CallGate<'_>,
    command: &str,
    shell: &str,
    cwd: &str,
) -> Decision {
    super::surroundings::begin_session(gate.session_id, cwd);
    let controls = super::controls::for_session(gate.session_id);
    let patterns = vec![command.to_string()];
    if let Some(refusal) = controls.shell_off() {
        return control_denial(gate, refusal).await;
    }
    let (analysis, pin) = super::analyse_and_pin_for(gate.session_id, command, shell, cwd);
    if let Some(refused) = over_background_cap(gate.session_id, &analysis) {
        return refused;
    }
    let decision = governed_by_controls(gate, &controls, &analysis, cwd, &patterns).await;
    if !matches!(decision, Decision::Allowed) {
        return decision;
    }
    let normalised = shell_normalised(command, shell, &analysis);
    let targets = super::shell_targets::of_analysis(&analysis, cwd);
    let called = Called {
        permission: "bash",
        patterns: &patterns,
        capability_targets: &targets,
        capabilities: &analysis.capabilities,
    };
    if let Some(capability) = screened(gate, &analysis, cwd, &called) {
        return control_denial(gate, Refusal::Capability(capability)).await;
    }
    let precedence = ordered(gate, &called, &normalised);
    let ruleset = precedence.filtered(gate.ruleset);
    let gate = &CallGate {
        ruleset: &ruleset,
        ..*gate
    };
    let decision = authorise_capabilities(
        gate,
        &CapabilityCheck {
            capabilities: &analysis.capabilities,
            opaque: analysis.indeterminate,
            patterns: &patterns,
            targets: &targets,
            shell: true,
            precedence: &precedence,
        },
    )
    .await;
    if !matches!(decision, Decision::Allowed) {
        return decision;
    }
    let normalised = without_literal_intents(normalised, &precedence);
    let request = (String::from("bash"), patterns.clone(), patterns);
    let decision = ask_permission(gate, &request, Some(&normalised)).await;
    if matches!(decision, Decision::Allowed) {
        super::script_pins::remember(gate.session_id, command, pin);
        record_shell_writes(gate.session_id, cwd, &analysis);
    }
    decision
}

async fn governed_by_controls(
    gate: &CallGate<'_>,
    controls: &Controls,
    analysis: &Analysis,
    cwd: &str,
    patterns: &[String],
) -> Decision {
    if controls.is_empty() {
        return Decision::Allowed;
    }
    let state = GateState {
        session_id: gate.session_id,
        cwd,
    };
    settle_verdict(gate, controls.shell(analysis, &state), patterns).await
}

pub(crate) async fn authorise_call(
    gate: &CallGate<'_>,
    name: &str,
    input: &Value,
    ctx: &ToolContext,
    shell: &str,
) -> Option<Decision> {
    if name == "bash" {
        let command = input.get("command").and_then(Value::as_str)?;
        let cwd = crate::tools::bash::run_folder(input, ctx).unwrap_or_else(|_| ctx.cwd.clone());
        return Some(authorise_shell(gate, command, shell, &cwd).await);
    }
    super::surroundings::begin_session(gate.session_id, &ctx.cwd);
    let effects = tool_effects(name, input, ctx);
    let controls = super::controls::for_session(gate.session_id);
    if !controls.is_empty() {
        let targets = effects
            .as_ref()
            .map(|effects| effects.targets.clone())
            .filter(|targets| !targets.is_empty())
            .unwrap_or_else(|| vec![String::from("*")]);
        let verdict = controls.tool(name, effects.as_ref(), false);
        let decision = settle_verdict(gate, verdict, &targets).await;
        if !matches!(decision, Decision::Allowed) {
            return Some(decision);
        }
    }
    let request = crate::tools::permission_request(name, input, ctx)?;
    let Some(effects) = effects else {
        return Some(ask_permission(gate, &request, None).await);
    };
    let normalised = tool_normalised(&effects);
    let targets = super::shell_targets::uniform(&effects.capabilities, &effects.targets);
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
    let ruleset = precedence.filtered(gate.ruleset);
    let gate = &CallGate {
        ruleset: &ruleset,
        ..*gate
    };
    let decision = authorise_capabilities(
        gate,
        &CapabilityCheck {
            capabilities: &effects.capabilities,
            opaque: false,
            patterns: &effects.targets,
            targets: &targets,
            shell: false,
            precedence: &precedence,
        },
    )
    .await;
    if !matches!(decision, Decision::Allowed) {
        return Some(decision);
    }
    let normalised = without_literal_intents(normalised, &precedence);
    let decision = ask_permission(gate, &request, Some(&normalised)).await;
    if matches!(decision, Decision::Allowed) {
        record_tool_writes(gate.session_id, &ctx.worktree, &effects);
    }
    Some(decision)
}

pub(crate) fn external_tool_verdict(session_id: &str, name: &str) -> Option<Refusal> {
    match super::controls::for_session(session_id).tool(name, None, true) {
        Verdict::Deny(refusal) => Some(refusal),
        Verdict::Ask(_) | Verdict::Allow => None,
    }
}
