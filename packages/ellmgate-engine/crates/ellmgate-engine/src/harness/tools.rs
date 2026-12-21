use std::collections::{HashMap, HashSet};

use ellmgate_engine_config::{DelegationMode, HarnessDefinition};
use serde_json::Value;

const MCP_PREFIX: &str = "mcp";
const EXTENSION_PREFIX: &str = "ext";
const PATTERN_SUFFIX: &str = ":*";

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct ToolOrigins {
    mcp_servers: HashMap<String, String>,
    extensions: HashSet<String>,
}

impl ToolOrigins {
    pub(crate) fn new(
        mcp_servers: impl IntoIterator<Item = (String, String)>,
        extensions: impl IntoIterator<Item = String>,
    ) -> Self {
        Self {
            mcp_servers: mcp_servers.into_iter().collect(),
            extensions: extensions.into_iter().collect(),
        }
    }

    pub(crate) fn of_inventory(
        inventory: &crate::mcp_client::Inventory,
        extensions: impl IntoIterator<Item = String>,
    ) -> Self {
        let servers = inventory.keys().into_iter().filter_map(|name| {
            let server = inventory.tool(&name)?.server_name.clone();
            Some((name, server))
        });
        Self::new(servers, extensions)
    }

    fn qualified(&self, name: &str) -> Option<String> {
        if let Some(server) = self.mcp_servers.get(name) {
            return Some(format!("{MCP_PREFIX}:{server}:{name}"));
        }
        self.extensions
            .contains(name)
            .then(|| format!("{EXTENSION_PREFIX}:{name}"))
    }
}

pub(crate) fn tool_name(definition: &Value) -> &str {
    definition
        .get("function")
        .and_then(|function| function.get("name"))
        .or_else(|| definition.get("name"))
        .and_then(Value::as_str)
        .unwrap_or_default()
}

fn entry_keeps(entry: &str, name: &str, qualified: Option<&str>) -> bool {
    match entry.strip_suffix(PATTERN_SUFFIX) {
        Some(prefix) => qualified.is_some_and(|qualified| {
            qualified
                .strip_prefix(prefix)
                .is_some_and(|rest| rest.starts_with(':'))
        }),
        None => entry == name || qualified == Some(entry),
    }
}

pub(crate) fn set_keeps(tool_set: &[String], name: &str, origins: &ToolOrigins) -> bool {
    let qualified = origins.qualified(name);
    tool_set
        .iter()
        .any(|entry| entry_keeps(entry, name, qualified.as_deref()))
}

pub(crate) fn keeps(definition: &HarnessDefinition, name: &str, origins: &ToolOrigins) -> bool {
    definition
        .tool_set
        .as_deref()
        .is_none_or(|tool_set| set_keeps(tool_set, name, origins))
}

pub(crate) fn narrow(
    definition: Option<&HarnessDefinition>,
    defs: Vec<Value>,
    origins: &ToolOrigins,
) -> Vec<Value> {
    match definition {
        Some(definition) if definition.tool_set.is_some() => defs
            .into_iter()
            .filter(|def| keeps(definition, tool_name(def), origins))
            .collect(),
        _ => defs,
    }
}

fn delegates_writing(definition: &HarnessDefinition) -> bool {
    definition
        .delegation
        .as_ref()
        .is_none_or(|delegation| delegation.mode == DelegationMode::Write)
}

fn changes_files(tool: &str) -> bool {
    crate::tools::fallback_request(tool).0 == "edit"
}

pub(crate) fn hands_writing_down(agent: &str) -> bool {
    super::for_agent(agent).is_some_and(|harness| delegates_writing(&harness.definition))
}

pub(crate) fn passed_down_by(
    harness: Option<&super::Harness>,
    tool: &str,
    origins: &ToolOrigins,
) -> bool {
    if super::CLOSED_TOOL_SET.contains(&tool) {
        return true;
    }
    let Some(harness) = harness else {
        return true;
    };
    keeps(&harness.definition, tool, origins)
        || (delegates_writing(&harness.definition) && changes_files(tool))
}

#[cfg(test)]
#[path = "tools_tests.rs"]
mod tests;
