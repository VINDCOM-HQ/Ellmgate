use std::collections::HashSet;

use super::mcp_allowlists::MAX_RESOLVED_MCP_SERVERS;
use crate::error::{BadRequestInfo, GatewayError, Result};

pub(crate) const MAX_RESOLVE_NAME_CHARS: usize = 128;
pub(crate) const MAX_RESOLVED_SKILLS: usize = 64;
pub(crate) const MAX_RESOLVED_DECLARATIVE_PLUGINS: usize = 16;

#[derive(Debug, Clone, Copy)]
pub(crate) struct ResolveNameList {
    pub plural: &'static str,
    pub singular: &'static str,
    pub param: &'static str,
    pub max: usize,
}

pub(crate) const SKILL_NAMES: ResolveNameList = ResolveNameList {
    plural: "skills",
    singular: "skill",
    param: "skill_names",
    max: MAX_RESOLVED_SKILLS,
};

pub(crate) const MCP_SERVER_NAMES: ResolveNameList = ResolveNameList {
    plural: "MCP servers",
    singular: "MCP server",
    param: "mcp_names",
    max: MAX_RESOLVED_MCP_SERVERS,
};

pub(crate) const DECLARATIVE_PLUGIN_NAMES: ResolveNameList = ResolveNameList {
    plural: "declarative plugins",
    singular: "declarative plugin",
    param: "declarative_plugin_names",
    max: MAX_RESOLVED_DECLARATIVE_PLUGINS,
};

pub(crate) fn validated_resolve_names(
    names: &[String],
    list: ResolveNameList,
) -> Result<Vec<String>> {
    if names.iter().any(|name| !name_length_is_accepted(name)) {
        return Err(refusal(
            format!(
                "Invalid {} name: names must be 1 to {MAX_RESOLVE_NAME_CHARS} characters",
                list.singular
            ),
            list,
        ));
    }
    let mut seen = HashSet::new();
    let unique: Vec<String> = names
        .iter()
        .filter(|name| seen.insert(name.as_str()))
        .cloned()
        .collect();
    if unique.len() > list.max {
        return Err(refusal(
            format!("Too many {} requested: at most {}", list.plural, list.max),
            list,
        ));
    }
    Ok(unique)
}

fn name_length_is_accepted(name: &str) -> bool {
    (1..=MAX_RESOLVE_NAME_CHARS).contains(&crate::utf16_limits::utf16_len(name))
}

fn refusal(detail: String, list: ResolveNameList) -> GatewayError {
    GatewayError::BadRequest(BadRequestInfo::with_param(detail, list.param))
}

#[cfg(test)]
#[path = "resolve_names_tests.rs"]
mod tests;
