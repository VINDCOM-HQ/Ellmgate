use serde_json::Value;

use super::classes::{ExecClass, ProgramUse};
use super::controls_contract::{ControlDefinition, contract, definition};
use super::tool_call::ToolEffects;
use super::{Analysis, Capability};
use crate::shell_parser::Intent;

pub(crate) const MANAGED_KEY: &str = "policyControls";
pub(crate) const READ_ONLY_PERMISSION: &str = "control:read_only";
pub(crate) const NO_SHELL_PERMISSION: &str = "control:no_shell";
pub(crate) const UNANALYSED_PERMISSION: &str = "control:unanalysed";
pub(crate) const ENGINE_TOO_OLD_PERMISSION: &str = "control:engine_too_old";
pub(crate) const ENGINE_TOO_OLD_MESSAGE: &str =
    "Your engine is too old for your organisation's policy";

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct TrustedProgram {
    pub name: String,
    pub path_glob: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Params {
    pub trusted_programs: Vec<TrustedProgram>,
    pub read_only_tools: Vec<String>,
    pub groups: Vec<String>,
}

#[derive(Debug, Clone)]
pub(crate) struct ActiveControl {
    pub definition: &'static ControlDefinition,
    pub params: Params,
    pub on_block: Option<Value>,
}

#[derive(Debug, Clone, Default)]
pub(crate) struct Controls {
    pub list: Vec<ActiveControl>,
    pub too_old: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Refusal {
    Capability(Capability),
    Unanalysed,
    ReadOnly,
    NoShell,
    EngineTooOld,
}

impl Refusal {
    pub fn permission(self) -> String {
        match self {
            Refusal::Capability(capability) => capability.permission(),
            Refusal::Unanalysed => String::from(UNANALYSED_PERMISSION),
            Refusal::ReadOnly => String::from(READ_ONLY_PERMISSION),
            Refusal::NoShell => String::from(NO_SHELL_PERMISSION),
            Refusal::EngineTooOld => String::from(ENGINE_TOO_OLD_PERMISSION),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Verdict {
    Allow,
    Ask(Refusal),
    Deny(Refusal),
}

impl Verdict {
    fn stricter(self, other: Verdict) -> Verdict {
        match (self, other) {
            (Verdict::Deny(_), _) => self,
            (_, Verdict::Deny(_)) => other,
            (Verdict::Ask(_), _) => self,
            (_, Verdict::Ask(_)) => other,
            _ => Verdict::Allow,
        }
    }
}

pub(crate) trait SessionState {
    fn runner_allowed(&self) -> bool;
}

fn text_list(value: Option<&Value>) -> Vec<String> {
    value
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn params_of(value: Option<&Value>) -> Params {
    let Some(params) = value else {
        return Params::default();
    };
    let trusted_programs = params
        .get("trustedPrograms")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    Some(TrustedProgram {
                        name: item.get("name")?.as_str()?.to_string(),
                        path_glob: item.get("pathGlob")?.as_str()?.to_string(),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    Params {
        trusted_programs,
        read_only_tools: text_list(params.get("readOnlyTools")),
        groups: text_list(params.get("groups")),
    }
}

fn expand(
    definition: &'static ControlDefinition,
    params: &Params,
    on_block: Option<&Value>,
    out: &mut Controls,
) {
    if definition.kind != "bundle" {
        out.list.push(ActiveControl {
            definition,
            params: params.clone(),
            on_block: on_block.cloned(),
        });
        return;
    }
    for included in &definition.includes {
        match super::controls_contract::definition(included) {
            Some(inner) if inner.kind != "bundle" => expand(inner, params, on_block, out),
            _ => out.too_old = true,
        }
    }
}

pub(crate) fn from_value(value: Option<&Value>) -> Controls {
    let mut controls = Controls::default();
    let Some(value) = value else {
        return controls;
    };
    let Some(entries) = value.as_array() else {
        controls.too_old = true;
        return controls;
    };
    if contract().is_none() && !entries.is_empty() {
        controls.too_old = true;
        return controls;
    }
    for entry in entries {
        let id = entry.get("id").and_then(Value::as_str).unwrap_or_default();
        let version = entry
            .get("version")
            .and_then(Value::as_u64)
            .unwrap_or(u64::MAX);
        match definition(id) {
            Some(found) if version <= u64::from(found.version) => expand(
                found,
                &params_of(entry.get("params")),
                entry.get("onBlock"),
                &mut controls,
            ),
            _ => controls.too_old = true,
        }
    }
    controls
}

pub(crate) fn background_process_cap() -> usize {
    contract()
        .map(|contract| contract.background_processes.per_session_cap)
        .unwrap_or(0)
}

pub(crate) const ESCALATION_CONTROL_ID: &str = "elevated_execution_escalation";

fn escalation_definition() -> &'static ControlDefinition {
    static DEFINITION: std::sync::OnceLock<ControlDefinition> = std::sync::OnceLock::new();
    DEFINITION.get_or_init(|| ControlDefinition {
        id: String::from(ESCALATION_CONTROL_ID),
        version: 1,
        kind: String::from("capability_deny"),
        action: String::from("deny"),
        capabilities: vec![String::from(Capability::PrivilegeEscalation.name())],
        classes: Vec::new(),
        tools: Vec::new(),
        includes: Vec::new(),
    })
}

pub(crate) fn with_escalation_denied(controls: Controls, denied: bool) -> Controls {
    if !denied {
        return controls;
    }
    let escalation = ActiveControl {
        definition: escalation_definition(),
        params: Params::default(),
        on_block: None,
    };
    Controls {
        list: controls
            .list
            .into_iter()
            .chain(std::iter::once(escalation))
            .collect(),
        ..controls
    }
}

pub(crate) fn active() -> Controls {
    let controls = with_escalation_denied(
        from_value(crate::config_get::managed_agent_control(MANAGED_KEY).as_ref()),
        crate::elevated_execution::escalation_denied(),
    );
    if controls.too_old
        && crate::enrollment::acl::first_report(String::from("policy_controls:engine_too_old"))
    {
        tracing::warn!(
            event = "policy_controls",
            outcome = "engine_too_old",
            "{ENGINE_TOO_OLD_MESSAGE}"
        );
    }
    controls
}

pub(crate) fn for_session(session_id: &str) -> Controls {
    #[cfg(test)]
    if let Some(controls) = test_controls::get(session_id) {
        return controls;
    }
    let _ = session_id;
    active()
}

fn capabilities_of(definition: &ControlDefinition) -> Vec<Capability> {
    definition
        .capabilities
        .iter()
        .filter_map(|name| Capability::from_name(name))
        .collect()
}

fn classes_of(names: &[String]) -> Vec<ExecClass> {
    names
        .iter()
        .filter_map(|name| ExecClass::from_name(name))
        .collect()
}

fn trusted(program: &ProgramUse, params: &Params) -> bool {
    params.trusted_programs.iter().any(|entry| {
        entry.name.eq_ignore_ascii_case(&program.name)
            && crate::permission::wildcard_match(
                &program.path.clone().unwrap_or_default().replace('\\', "/"),
                &entry.path_glob.replace('\\', "/"),
            )
    })
}

fn effective_classes(analysis: &Analysis, params: &Params) -> Vec<ExecClass> {
    analysis
        .classes
        .iter()
        .copied()
        .filter(|class| match class {
            ExecClass::Unknown | ExecClass::Relocated => analysis
                .unchecked
                .iter()
                .filter(|program| program.class == *class)
                .any(|program| !trusted(program, params)),
            _ => true,
        })
        .collect()
}

fn class_refusal(class: ExecClass) -> Refusal {
    match class {
        ExecClass::Interpreter
        | ExecClass::InlineCode
        | ExecClass::ScriptCommitted
        | ExecClass::ScriptSessionWritten
        | ExecClass::ScriptOther
        | ExecClass::ProjectRunner => Refusal::Capability(Capability::ArbitraryCode),
        ExecClass::PackageManager => Refusal::Capability(Capability::PackageInstall),
        ExecClass::Unknown
        | ExecClass::Relocated
        | ExecClass::Opaque
        | ExecClass::CodeLoading
        | ExecClass::Detached => Refusal::Unanalysed,
    }
}

fn closure_hit(classes: &[ExecClass], state: &dyn SessionState) -> Option<ExecClass> {
    let denied = contract()
        .map(|contract| classes_of(&contract.closure.denied))
        .unwrap_or_else(|| ExecClass::ALL.to_vec());
    classes.iter().copied().find(|class| {
        denied.contains(class) || (*class == ExecClass::ProjectRunner && !state.runner_allowed())
    })
}

fn denied_capability(control: &ActiveControl, analysis: &Analysis) -> Option<Refusal> {
    let denied = capabilities_of(control.definition);
    analysis
        .capabilities
        .iter()
        .find(|capability| denied.contains(capability))
        .map(|capability| Refusal::Capability(*capability))
}

fn capability_control(
    control: &ActiveControl,
    analysis: &Analysis,
    state: &dyn SessionState,
) -> Option<Refusal> {
    if let Some(refusal) = denied_capability(control, analysis) {
        return Some(refusal);
    }
    let classes = effective_classes(analysis, &control.params);
    let explicit = classes_of(&control.definition.classes);
    if let Some(class) = classes.iter().find(|class| explicit.contains(class)) {
        return Some(class_refusal(*class));
    }
    closure_hit(&classes, state).map(|class| match class {
        ExecClass::PackageManager | ExecClass::ProjectRunner => Refusal::Unanalysed,
        other => class_refusal(other),
    })
}

fn approval_classes() -> Vec<ExecClass> {
    contract()
        .map(|contract| classes_of(&contract.closure.approval))
        .unwrap_or_default()
}

fn needs_approval(control: &ActiveControl, analysis: &Analysis) -> bool {
    let approval = approval_classes();
    effective_classes(analysis, &control.params)
        .iter()
        .any(|class| approval.contains(class))
}

fn capability_verdict(
    control: &ActiveControl,
    analysis: &Analysis,
    state: &dyn SessionState,
) -> Verdict {
    if !control.applies_closure() {
        return verdict_for(control, denied_capability(control, analysis));
    }
    match capability_control(control, analysis, state) {
        Some(refusal) => verdict_for(control, Some(refusal)),
        None if needs_approval(control, analysis) => Verdict::Ask(Refusal::Unanalysed),
        None => Verdict::Allow,
    }
}

fn sensitive_patterns(params: &Params) -> Vec<String> {
    let Some(contract) = contract() else {
        return vec![String::from("*")];
    };
    contract
        .sensitive_files
        .iter()
        .filter(|file| params.groups.contains(&file.id))
        .map(|file| file.path_pattern.clone())
        .collect()
}

fn touches_sensitive(intents: &[Intent], params: &Params) -> Option<Refusal> {
    let patterns = sensitive_patterns(params);
    intents.iter().find_map(|intent| {
        let (path, capability) = match intent {
            Intent::Write { path } => (path, Capability::FileWrite),
            Intent::Delete { path, .. } => (path, Capability::FileDelete),
            _ => return None,
        };
        let path = path.replace('\\', "/");
        patterns
            .iter()
            .any(|pattern| crate::permission::wildcard_match(&path, pattern))
            .then_some(Refusal::Capability(capability))
    })
}

fn verdict_for(control: &ActiveControl, refusal: Option<Refusal>) -> Verdict {
    match (refusal, control.definition.action.as_str()) {
        (None, _) => Verdict::Allow,
        (Some(refusal), "ask") => Verdict::Ask(refusal),
        (Some(refusal), _) => Verdict::Deny(refusal),
    }
}

impl Controls {
    pub fn is_empty(&self) -> bool {
        self.list.is_empty() && !self.too_old
    }

    fn network_blocked(&self) -> bool {
        self.list.iter().any(|control| {
            control.definition.kind == "capability_deny"
                && control
                    .definition
                    .capabilities
                    .iter()
                    .any(|capability| capability == "network_outbound")
        })
    }

    pub fn shell_off(&self) -> Option<Refusal> {
        if self.too_old {
            return Some(Refusal::EngineTooOld);
        }
        self.list
            .iter()
            .any(|control| {
                control.definition.kind == "tool_off"
                    && control.definition.tools.iter().any(|tool| tool == "bash")
            })
            .then_some(Refusal::NoShell)
    }

    pub fn shell(&self, analysis: &Analysis, state: &dyn SessionState) -> Verdict {
        if let Some(refusal) = self.shell_off() {
            return Verdict::Deny(refusal);
        }
        self.list.iter().fold(Verdict::Allow, |verdict, control| {
            let decided = match control.definition.kind.as_str() {
                "allow_list" => verdict_for(
                    control,
                    (!analysis.read_only_admitted()).then_some(Refusal::ReadOnly),
                ),
                "capability_deny" | "capability_ask" => {
                    capability_verdict(control, analysis, state)
                }
                "path_deny" => verdict_for(
                    control,
                    touches_sensitive(&analysis.intents, &control.params),
                ),
                _ => Verdict::Allow,
            };
            verdict.stricter(decided)
        })
    }

    fn read_only_tool(&self, control: &ActiveControl, name: &str, external: bool) -> bool {
        if external {
            return control
                .params
                .read_only_tools
                .iter()
                .any(|tool| tool == name);
        }
        super::readonly::tool_allowed(name, self.network_blocked())
    }

    pub fn tool(&self, name: &str, effects: Option<&ToolEffects>, external: bool) -> Verdict {
        if self.too_old && (external || !super::readonly::tool_allowed(name, false)) {
            return Verdict::Deny(Refusal::EngineTooOld);
        }
        self.list.iter().fold(Verdict::Allow, |verdict, control| {
            let definition = control.definition;
            let listed = definition.tools.iter().any(|tool| tool == name);
            let refusal = match definition.kind.as_str() {
                "tool_off" if listed => Some(Refusal::NoShell),
                "allow_list" if !self.read_only_tool(control, name, external) => {
                    Some(Refusal::ReadOnly)
                }
                "capability_deny" | "capability_ask" => {
                    let denied = capabilities_of(definition);
                    effects
                        .and_then(|effects| {
                            effects
                                .capabilities
                                .iter()
                                .find(|capability| denied.contains(capability))
                                .copied()
                        })
                        .or_else(|| listed.then_some(Capability::NetworkOutbound))
                        .map(Refusal::Capability)
                }
                "path_deny" => {
                    effects.and_then(|effects| touches_sensitive(&effects.intents, &control.params))
                }
                _ => None,
            };
            verdict.stricter(verdict_for(control, refusal))
        })
    }

    pub fn offers(&self, name: &str, external: bool) -> bool {
        !matches!(self.tool(name, None, external), Verdict::Deny(_))
    }
}

impl ActiveControl {
    pub(crate) fn applies_closure(&self) -> bool {
        self.definition.id != ESCALATION_CONTROL_ID
    }

    fn produces(&self, permission: &str) -> bool {
        let kind = self.definition.kind.as_str();
        match permission {
            NO_SHELL_PERMISSION => kind == "tool_off",
            READ_ONLY_PERMISSION => kind == "allow_list",
            UNANALYSED_PERMISSION => {
                self.applies_closure() && matches!(kind, "capability_deny" | "capability_ask")
            }
            other => Capability::from_permission(other).is_some_and(|capability| match kind {
                "capability_deny" | "capability_ask" => self
                    .definition
                    .capabilities
                    .iter()
                    .any(|name| name == capability.name()),
                "path_deny" => matches!(capability, Capability::FileWrite | Capability::FileDelete),
                _ => false,
            }),
        }
    }
}

pub(crate) fn on_block_for(permission: &str) -> Vec<Value> {
    active()
        .list
        .iter()
        .filter(|control| control.produces(permission))
        .map(|control| control.on_block.clone().unwrap_or(Value::Null))
        .collect()
}

#[cfg(test)]
pub(crate) mod test_controls {
    use std::collections::HashMap;
    use std::sync::{Mutex, OnceLock};

    use super::Controls;

    static CONTROLS: OnceLock<Mutex<HashMap<String, Controls>>> = OnceLock::new();

    fn with<T>(action: impl FnOnce(&mut HashMap<String, Controls>) -> T) -> T {
        let mut guard = CONTROLS
            .get_or_init(|| Mutex::new(HashMap::new()))
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        action(&mut guard)
    }

    pub(crate) fn set(session_id: &str, controls: Controls) {
        with(|map| map.insert(session_id.to_string(), controls));
    }

    pub(super) fn get(session_id: &str) -> Option<Controls> {
        with(|map| map.get(session_id).cloned())
    }
}
