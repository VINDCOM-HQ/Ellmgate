use std::sync::OnceLock;

use serde::Deserialize;
use serde_json::{Value, json};

use crate::mcp_client::Severity;

const CONTRACT_TEXT: &str =
    include_str!("../../../../platform-core/src/schemas/policy-tool-defaults.json");
const ANY_EFFECT: &str = "any";
const UNREADABLE_CONTRACT_ACTION: &str = "deny";
const MISSING_ENTRY_ACTION: &str = "ask_every_time";

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Entry {
    pub kind: String,
    pub effect: String,
    pub action: String,
    pub note: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Contract {
    pub version: u32,
    pub description: String,
    pub defaults: Vec<Entry>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ToolKind {
    Mcp,
    Plugin,
}

impl ToolKind {
    pub(crate) const fn id(self) -> &'static str {
        match self {
            Self::Mcp => "mcp",
            Self::Plugin => "plugin",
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
    pub(crate) const fn id(self) -> &'static str {
        match self {
            Self::Read => "read",
            Self::Unknown => "unknown",
            Self::Change => "change",
            Self::Forced => "forced",
        }
    }
}

pub(crate) fn parse(text: &str) -> Option<Contract> {
    serde_json::from_str::<Contract>(text)
        .ok()
        .filter(|contract| {
            contract.version >= 1
                && !contract.description.is_empty()
                && contract.defaults.iter().all(|entry| !entry.note.is_empty())
        })
}

pub(crate) fn contract() -> Option<&'static Contract> {
    static CONTRACT: OnceLock<Option<Contract>> = OnceLock::new();
    CONTRACT.get_or_init(|| parse(CONTRACT_TEXT)).as_ref()
}

pub(crate) fn default_action(kind: ToolKind, effect: ToolEffect) -> &'static str {
    let Some(contract) = contract() else {
        return UNREADABLE_CONTRACT_ACTION;
    };
    let of_kind = |wanted: &str| {
        contract
            .defaults
            .iter()
            .find(|entry| entry.kind == kind.id() && entry.effect == wanted)
    };
    of_kind(effect.id())
        .or_else(|| of_kind(ANY_EFFECT))
        .map_or(MISSING_ENTRY_ACTION, |entry| entry.action.as_str())
}

pub(crate) fn mcp_effect(
    severity: Severity,
    human_gate: bool,
    listed_read_only: bool,
) -> ToolEffect {
    if listed_read_only {
        return ToolEffect::Read;
    }
    if human_gate {
        return ToolEffect::Forced;
    }
    match severity {
        Severity::Forced => ToolEffect::Forced,
        Severity::Destructive => ToolEffect::Change,
        Severity::Read => ToolEffect::Read,
        Severity::Unknown => ToolEffect::Unknown,
    }
}

pub(crate) fn plugin_effect(listed_read_only: bool) -> ToolEffect {
    if listed_read_only {
        ToolEffect::Read
    } else {
        ToolEffect::Unknown
    }
}

pub(crate) fn listed_read_only(session_id: &str, tool_name: &str) -> bool {
    crate::capability::controls::for_session(session_id)
        .list
        .iter()
        .any(|control| {
            control
                .params
                .read_only_tools
                .iter()
                .any(|listed| listed == tool_name)
        })
}

pub(crate) fn default_rule(tool_name: &str, kind: ToolKind, effect: ToolEffect) -> Value {
    json!({
        "permission": tool_name,
        "pattern": "*",
        "action": default_action(kind, effect),
    })
}

pub(crate) fn with_default(ruleset: &[Value], default: Value) -> Vec<Value> {
    std::iter::once(default)
        .chain(ruleset.iter().cloned())
        .collect()
}

#[cfg(test)]
#[path = "tool_defaults_tests.rs"]
mod tests;
