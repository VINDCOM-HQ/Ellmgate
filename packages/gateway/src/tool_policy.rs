use std::sync::OnceLock;

use serde::Deserialize;
use sha2::{Digest, Sha256};

use ellmgate_engine_config::rule_resolution::RuleAction;
use ellmgate_engine_config::tool_argument_key::{self, RuleTarget};

use crate::admin::{
    PolicyBlockSettings, PolicyOnBlock, StoredPolicyControl, ToolPolicy, ToolPolicyRule,
};

const CAPABILITY_CONTRACT: &str =
    include_str!("../../platform-core/src/schemas/policy-capabilities.json");
const TOOL_DEFAULTS_CONTRACT: &str =
    include_str!("../../platform-core/src/schemas/policy-tool-defaults.json");
const REFUSAL_CLASS_CONTRACT: &str =
    include_str!("../../platform-core/src/schemas/policy-refusal-classes.json");

pub(crate) const NETWORK_OUTBOUND: &str = "network_outbound";
const READ_ONLY_CLASS: &str = "read_only";
const NO_SHELL_CLASS: &str = "no_shell";
pub(crate) const TOOL_CLASS: &str = "tool";
const READ_ONLY_TOOLS_PARAM: &str = "readOnlyTools";
const STAR: char = '*';
const OPTIONAL_ARGUMENTS_SUFFIX: &str = " *";
const FALLBACK_MODEL_TEXT: &str = "Using this tool is blocked by your organisation.";

#[derive(Debug, Clone, Deserialize)]
struct ControlDefinition {
    id: String,
    kind: String,
    action: String,
    capabilities: Vec<String>,
    tools: Vec<String>,
    includes: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
struct CapabilityEntry {
    id: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CapabilityContract {
    permission_prefix: String,
    capabilities: Vec<CapabilityEntry>,
    legacy_permission_prefix: String,
    gateway_capabilities: Vec<String>,
    controls: Vec<ControlDefinition>,
}

#[derive(Debug, Clone, Deserialize)]
struct DefaultEntry {
    kind: String,
    effect: String,
    action: String,
}

#[derive(Debug, Clone, Deserialize)]
struct ToolDefaults {
    defaults: Vec<DefaultEntry>,
}

#[derive(Debug, Clone, Deserialize)]
struct RefusalEntry {
    id: String,
    sentence: String,
    directive: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RefusalContract {
    directive: String,
    classes: Vec<RefusalEntry>,
}

struct Contracts {
    capabilities: CapabilityContract,
    defaults: ToolDefaults,
    refusals: RefusalContract,
}

fn contracts() -> Option<&'static Contracts> {
    static CONTRACTS: OnceLock<Option<Contracts>> = OnceLock::new();
    CONTRACTS
        .get_or_init(|| {
            Some(Contracts {
                capabilities: serde_json::from_str(CAPABILITY_CONTRACT).ok()?,
                defaults: serde_json::from_str(TOOL_DEFAULTS_CONTRACT).ok()?,
                refusals: serde_json::from_str(REFUSAL_CLASS_CONTRACT).ok()?,
            })
        })
        .as_ref()
}

#[cfg(test)]
pub(crate) fn contracts_load() -> bool {
    contracts().is_some()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum GatewayToolKind {
    WebSearch,
    WebFetch,
    Task,
    Mcp,
    Plugin,
    EngineTool,
}

impl GatewayToolKind {
    const fn id(self) -> &'static str {
        match self {
            Self::WebSearch => "web_search",
            Self::WebFetch => "web_fetch",
            Self::Task => "task",
            Self::Mcp => "mcp",
            Self::Plugin => "plugin",
            Self::EngineTool => "engine_tool",
        }
    }

    const fn is_web(self) -> bool {
        matches!(self, Self::WebSearch | Self::WebFetch)
    }

    const fn is_external(self) -> bool {
        matches!(self, Self::Mcp | Self::Plugin)
    }

    #[must_use]
    pub(crate) fn of_managed(name: &str) -> Self {
        match name {
            crate::agent_tools::WEB_SEARCH_TOOL => Self::WebSearch,
            crate::agent_tools::WEB_FETCH_TOOL => Self::WebFetch,
            crate::agent_tools::TASK_TOOL => Self::Task,
            _ => Self::EngineTool,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ToolEffect {
    Read,
    Unknown,
    Change,
    Forced,
}

impl ToolEffect {
    const fn id(self) -> &'static str {
        match self {
            Self::Read => "read",
            Self::Unknown => "unknown",
            Self::Change => "change",
            Self::Forced => "forced",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct GatewayTool<'a> {
    pub name: &'a str,
    pub kind: GatewayToolKind,
    pub effect: ToolEffect,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum PolicyAction {
    Allow,
    Ask,
    AskEveryTime,
    Deny,
}

impl PolicyAction {
    fn parse(action: &str) -> Self {
        match RuleAction::parse(action) {
            RuleAction::Allow => Self::Allow,
            RuleAction::Ask | RuleAction::AskAllowSession => Self::Ask,
            RuleAction::AskEveryTime => Self::AskEveryTime,
            RuleAction::Deny => Self::Deny,
        }
    }

    #[must_use]
    pub(crate) const fn name(self) -> &'static str {
        match self {
            Self::Allow => "allow",
            Self::Ask => "ask",
            Self::AskEveryTime => "ask_every_time",
            Self::Deny => "deny",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum DecisionSource {
    Control,
    CustomRule,
    Default,
    Surface,
}

impl DecisionSource {
    #[must_use]
    pub(crate) const fn name(self) -> &'static str {
        match self {
            Self::Control => "control",
            Self::CustomRule => "custom_rule",
            Self::Default => "default",
            Self::Surface => "surface",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ToolDecision {
    pub action: PolicyAction,
    pub allow_for_session: bool,
    pub source: DecisionSource,
    pub refusal_class: Option<String>,
    pub rule_id: Option<String>,
    pub position: Option<u32>,
    pub on_block: Option<PolicyOnBlock>,
    pub rule_key: String,
}

#[derive(Debug, Clone)]
struct ControlVerdict {
    action: PolicyAction,
    refusal_class: &'static str,
    on_block: Option<PolicyOnBlock>,
}

fn definition(id: &str) -> Option<&'static ControlDefinition> {
    contracts()?
        .capabilities
        .controls
        .iter()
        .find(|control| control.id == id)
}

fn expanded(id: &str, depth: usize) -> Vec<&'static ControlDefinition> {
    let Some(control) = definition(id) else {
        return Vec::new();
    };
    if control.kind != "bundle" {
        return vec![control];
    }
    if depth > 4 {
        return Vec::new();
    }
    control
        .includes
        .iter()
        .flat_map(|member| expanded(member, depth + 1))
        .collect()
}

fn read_only_listed(params: &serde_json::Map<String, serde_json::Value>, name: &str) -> bool {
    params
        .get(READ_ONLY_TOOLS_PARAM)
        .and_then(serde_json::Value::as_array)
        .is_some_and(|listed| listed.iter().any(|entry| entry.as_str() == Some(name)))
}

fn control_refusal(
    control: &ControlDefinition,
    tool: &GatewayTool<'_>,
    params: &serde_json::Map<String, serde_json::Value>,
) -> Option<&'static str> {
    let listed = control.tools.iter().any(|candidate| candidate == tool.name);
    match control.kind.as_str() {
        "tool_off" => listed.then_some(NO_SHELL_CLASS),
        "allow_list" => (tool.kind.is_external() && !read_only_listed(params, tool.name))
            .then_some(READ_ONLY_CLASS),
        "capability_deny" | "capability_ask" => {
            let effect = tool.kind == GatewayToolKind::WebFetch
                && control
                    .capabilities
                    .iter()
                    .any(|capability| capability == NETWORK_OUTBOUND);
            (effect || listed).then_some(NETWORK_OUTBOUND)
        }
        _ => None,
    }
}

fn control_verdicts(
    controls: &[StoredPolicyControl],
    tool: &GatewayTool<'_>,
) -> Vec<ControlVerdict> {
    controls
        .iter()
        .flat_map(|stored| {
            expanded(&stored.id, 0)
                .into_iter()
                .filter_map(|control| {
                    let refusal_class = control_refusal(control, tool, &stored.params)?;
                    let action = if control.action == "ask" {
                        PolicyAction::AskEveryTime
                    } else {
                        PolicyAction::Deny
                    };
                    Some(ControlVerdict {
                        action,
                        refusal_class,
                        on_block: stored.on_block,
                    })
                })
                .collect::<Vec<_>>()
        })
        .collect()
}

fn capability_of(permission: &str) -> Option<&str> {
    let contract = &contracts()?.capabilities;
    let id = [
        &contract.permission_prefix,
        &contract.legacy_permission_prefix,
    ]
    .into_iter()
    .find_map(|prefix| permission.strip_prefix(prefix.as_str()))?;
    contract
        .capabilities
        .iter()
        .any(|known| known.id == id)
        .then_some(id)
}

#[must_use]
pub(crate) fn covers_everything(pattern: &str) -> bool {
    let normal = pattern.replace('\\', "/");
    let variants = [
        Some(normal.as_str()),
        normal.strip_suffix(OPTIONAL_ARGUMENTS_SUFFIX),
    ];
    variants
        .into_iter()
        .flatten()
        .any(|variant| !variant.is_empty() && variant.chars().all(|symbol| symbol == STAR))
}

fn rule_matches(rule: &ToolPolicyRule, tool: &GatewayTool<'_>, target: &RuleTarget) -> bool {
    if let Some(capability) = capability_of(&rule.permission) {
        let gateway_capability = contracts().is_some_and(|contracts| {
            contracts
                .capabilities
                .gateway_capabilities
                .iter()
                .any(|known| known == capability)
        });
        if !gateway_capability {
            return false;
        }
        return match tool.kind {
            GatewayToolKind::WebFetch => {
                target.matches_url_rule(&rule.pattern, RuleAction::parse(&rule.action))
            }
            GatewayToolKind::WebSearch => covers_everything(&rule.pattern),
            _ => false,
        };
    }
    if !tool_argument_key::text_pattern_matches(tool.name, &rule.permission) {
        return false;
    }
    if tool.kind.is_external() && covers_everything(&rule.pattern) {
        return true;
    }
    if tool.kind == GatewayToolKind::WebFetch {
        return target.matches_url_rule(&rule.pattern, RuleAction::parse(&rule.action));
    }
    target.matches_rule(
        &rule.pattern.replace('\\', "/"),
        RuleAction::parse(&rule.action),
    )
}

fn default_action(tool: &GatewayTool<'_>, effect: ToolEffect) -> PolicyAction {
    let Some(contracts) = contracts() else {
        return PolicyAction::Deny;
    };
    let entries = &contracts.defaults.defaults;
    entries
        .iter()
        .find(|entry| entry.kind == tool.kind.id() && entry.effect == effect.id())
        .or_else(|| {
            entries
                .iter()
                .find(|entry| entry.kind == tool.kind.id() && entry.effect == "any")
        })
        .map_or(PolicyAction::AskEveryTime, |entry| {
            PolicyAction::parse(&entry.action)
        })
}

fn rule_class(rule: &ToolPolicyRule, tool: &GatewayTool<'_>) -> String {
    if let Some(capability) = capability_of(&rule.permission) {
        return capability.to_string();
    }
    if tool.kind.is_web() {
        NETWORK_OUTBOUND.to_string()
    } else {
        TOOL_CLASS.to_string()
    }
}

fn strictest_on_block(choices: &[Option<PolicyOnBlock>]) -> Option<PolicyOnBlock> {
    if choices.contains(&Some(PolicyOnBlock::EndTurn)) {
        return Some(PolicyOnBlock::EndTurn);
    }
    choices
        .contains(&Some(PolicyOnBlock::Continue))
        .then_some(PolicyOnBlock::Continue)
}

fn rule_key(rule: &ToolPolicyRule) -> String {
    match &rule.rule_id {
        Some(id) => format!("id:{id}"),
        None => {
            let mut hasher = Sha256::new();
            for part in [
                rule.permission.as_str(),
                rule.pattern.as_str(),
                rule.action.as_str(),
            ] {
                hasher.update(part.as_bytes());
                hasher.update([0x1f]);
            }
            hasher.update(rule.position.to_be_bytes());
            format!("rule:{}", hex::encode(hasher.finalize()))
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct HierarchyCandidate<'a> {
    pub action: PolicyAction,
    pub source: &'a str,
}

#[must_use]
pub(crate) fn strictest_candidate<'a>(
    candidates: &[HierarchyCandidate<'a>],
) -> Option<HierarchyCandidate<'a>> {
    candidates
        .iter()
        .copied()
        .fold(None, |current, candidate| match current {
            Some(kept) if candidate.action <= kept.action => Some(kept),
            _ => Some(candidate),
        })
}

#[derive(Debug, Clone, Default, PartialEq)]
pub(crate) struct CallerToolPolicy {
    policy: ToolPolicy,
}

impl CallerToolPolicy {
    #[must_use]
    pub(crate) fn new(policy: ToolPolicy) -> Self {
        Self { policy }
    }

    #[must_use]
    pub(crate) fn settings(&self) -> PolicyBlockSettings {
        self.policy.policy_block
    }

    fn deciding_rule(
        &self,
        tool: &GatewayTool<'_>,
        target: &RuleTarget,
    ) -> Option<&ToolPolicyRule> {
        self.policy
            .rules
            .iter()
            .filter(|rule| rule_matches(rule, tool, target))
            .fold(None, |top: Option<&ToolPolicyRule>, rule| match top {
                Some(kept) if rule.position < kept.position => Some(kept),
                _ => Some(rule),
            })
    }

    fn effect(&self, tool: &GatewayTool<'_>) -> ToolEffect {
        let listed = tool.kind.is_external()
            && self
                .policy
                .controls
                .iter()
                .any(|control| read_only_listed(&control.params, tool.name));
        if listed {
            ToolEffect::Read
        } else {
            tool.effect
        }
    }

    #[must_use]
    pub(crate) fn decide(&self, tool: &GatewayTool<'_>, target: &RuleTarget) -> ToolDecision {
        if tool.kind == GatewayToolKind::EngineTool || contracts().is_none() {
            return ToolDecision {
                action: PolicyAction::Deny,
                allow_for_session: false,
                source: DecisionSource::Surface,
                refusal_class: None,
                rule_id: None,
                position: None,
                on_block: None,
                rule_key: String::new(),
            };
        }
        let verdicts = control_verdicts(&self.policy.controls, tool);
        let control = verdicts
            .iter()
            .find(|verdict| verdict.action == PolicyAction::Deny)
            .or_else(|| verdicts.first());
        let rule = self.deciding_rule(tool, target);
        let fallback = default_action(tool, self.effect(tool));
        let mut candidates = Vec::new();
        if let Some(control) = control {
            candidates.push(HierarchyCandidate {
                action: control.action,
                source: DecisionSource::Control.name(),
            });
        }
        candidates.push(match rule {
            Some(rule) => HierarchyCandidate {
                action: PolicyAction::parse(&rule.action),
                source: DecisionSource::CustomRule.name(),
            },
            None => HierarchyCandidate {
                action: fallback,
                source: DecisionSource::Default.name(),
            },
        });
        let decided = strictest_candidate(&candidates).unwrap_or(HierarchyCandidate {
            action: PolicyAction::Deny,
            source: DecisionSource::Surface.name(),
        });
        let source = match decided.source {
            "control" => DecisionSource::Control,
            "custom_rule" => DecisionSource::CustomRule,
            "default" => DecisionSource::Default,
            _ => DecisionSource::Surface,
        };
        let from_rule = rule.filter(|_| source == DecisionSource::CustomRule);
        let denied = decided.action == PolicyAction::Deny;
        let refusal_class = denied.then(|| match (source, control, from_rule) {
            (DecisionSource::Control, Some(control), _) => control.refusal_class.to_string(),
            (DecisionSource::CustomRule, _, Some(rule)) => rule_class(rule, tool),
            _ => TOOL_CLASS.to_string(),
        });
        let on_block = if denied {
            let mut choices: Vec<Option<PolicyOnBlock>> = verdicts
                .iter()
                .filter(|verdict| verdict.action == PolicyAction::Deny)
                .map(|verdict| verdict.on_block)
                .collect();
            if let Some(rule) =
                rule.filter(|rule| PolicyAction::parse(&rule.action) == PolicyAction::Deny)
            {
                choices.push(rule.on_block);
            }
            strictest_on_block(&choices)
        } else {
            None
        };
        ToolDecision {
            action: decided.action,
            allow_for_session: decided.action == PolicyAction::Ask,
            source,
            refusal_class,
            rule_id: from_rule.and_then(|rule| rule.rule_id.clone()),
            position: from_rule.map(|rule| rule.position),
            on_block,
            rule_key: from_rule
                .map(rule_key)
                .unwrap_or_else(|| format!("{}:{}", source.name(), tool.name)),
        }
    }

    #[must_use]
    pub(crate) fn withholds(&self, tool: &GatewayTool<'_>) -> bool {
        control_verdicts(&self.policy.controls, tool)
            .iter()
            .any(|verdict| verdict.action == PolicyAction::Deny)
    }

    #[must_use]
    pub(crate) fn fingerprint(&self) -> String {
        let encoded = serde_json::to_string(&self.policy).unwrap_or_default();
        hex::encode(Sha256::digest(encoded.as_bytes()))
    }
}

#[must_use]
pub(crate) fn model_text(refusal_class: &str) -> String {
    let Some(contracts) = contracts() else {
        return FALLBACK_MODEL_TEXT.to_string();
    };
    let refusals = &contracts.refusals;
    let entry = refusals
        .classes
        .iter()
        .find(|entry| entry.id == refusal_class)
        .or_else(|| refusals.classes.iter().find(|entry| entry.id == TOOL_CLASS));
    match entry {
        Some(entry) if entry.directive => format!("{} {}", entry.sentence, refusals.directive),
        Some(entry) => entry.sentence.clone(),
        None => FALLBACK_MODEL_TEXT.to_string(),
    }
}

#[must_use]
pub(crate) fn contract_refusal_class(refusal_class: &str) -> &str {
    let known = contracts().is_some_and(|contracts| {
        contracts
            .refusals
            .classes
            .iter()
            .any(|entry| entry.id == refusal_class)
    });
    if known { refusal_class } else { TOOL_CLASS }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToolPolicyRefusal {
    pub tool_name: String,
    pub server_name: String,
    pub refusal_class: String,
    pub on_block: Option<PolicyOnBlock>,
}

impl std::fmt::Display for ToolPolicyRefusal {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&model_text(&self.refusal_class))
    }
}

impl std::error::Error for ToolPolicyRefusal {}

#[must_use]
pub(crate) fn policy_refusal_of(error: &anyhow::Error) -> Option<&ToolPolicyRefusal> {
    error.downcast_ref::<ToolPolicyRefusal>()
}

#[cfg(test)]
#[path = "tool_policy_tests.rs"]
mod tests;
