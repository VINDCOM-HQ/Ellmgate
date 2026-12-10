use std::sync::OnceLock;

use serde_json::{Value, json};

use crate::tools::{ToolContext, ToolResult};

pub type ToolPermission = (String, Vec<String>, Vec<String>);

#[derive(Debug, Clone, PartialEq)]
pub struct ExtensionToolDefinition {
    pub name: &'static str,
    pub description: &'static str,
    pub parameters: Value,
}

impl ExtensionToolDefinition {
    #[must_use]
    pub fn function(&self) -> Value {
        json!({
            "type": "function",
            "function": {
                "name": self.name,
                "description": self.description,
                "parameters": self.parameters,
            }
        })
    }

    #[must_use]
    pub fn catalog_entry(&self) -> Value {
        json!({
            "id": self.name,
            "description": self.description,
            "parameters": self.parameters,
        })
    }
}

pub trait ExtensionToolHooks: Send + Sync {
    fn run_tool(
        &self,
        name: &str,
        args: &Value,
        ctx: &ToolContext,
    ) -> Option<anyhow::Result<ToolResult>>;

    fn permission_request(
        &self,
        _name: &str,
        _args: &Value,
        _ctx: &ToolContext,
    ) -> Option<ToolPermission> {
        None
    }

    fn read_only_tools(&self) -> &'static [&'static str] {
        &[]
    }

    fn kept_when_elevation_refused(&self) -> &'static [&'static str] {
        &[]
    }

    fn tool_definitions(&self, _config: &Value) -> Vec<ExtensionToolDefinition> {
        Vec::new()
    }

    fn allowed_by_default(&self) -> &'static [&'static str] {
        &[]
    }
}

pub struct CommunityToolHooks;

impl ExtensionToolHooks for CommunityToolHooks {
    fn run_tool(
        &self,
        _name: &str,
        _args: &Value,
        _ctx: &ToolContext,
    ) -> Option<anyhow::Result<ToolResult>> {
        None
    }
}

static COMMUNITY: CommunityToolHooks = CommunityToolHooks;
static HOOKS: OnceLock<&'static dyn ExtensionToolHooks> = OnceLock::new();

pub(crate) fn install(hooks: &'static dyn ExtensionToolHooks) -> bool {
    HOOKS.set(hooks).is_ok()
}

#[must_use]
pub fn hooks() -> &'static dyn ExtensionToolHooks {
    HOOKS.get().copied().unwrap_or(&COMMUNITY)
}

pub(crate) fn permission_request_with(
    hooks: &dyn ExtensionToolHooks,
    name: &str,
    args: &Value,
    ctx: &ToolContext,
) -> Option<ToolPermission> {
    hooks.permission_request(name, args, ctx)
}

pub(crate) fn dispatch_with(
    hooks: &dyn ExtensionToolHooks,
    name: &str,
    args: &Value,
    ctx: &ToolContext,
) -> anyhow::Result<ToolResult> {
    hooks
        .run_tool(name, args, ctx)
        .unwrap_or_else(|| Err(anyhow::anyhow!("Tool not available in this engine: {name}")))
}

pub(crate) fn definitions_with(
    hooks: &dyn ExtensionToolHooks,
    config: &Value,
) -> Vec<ExtensionToolDefinition> {
    hooks.tool_definitions(config)
}

pub(crate) fn definitions(config: &Value) -> Vec<ExtensionToolDefinition> {
    definitions_with(hooks(), config)
}

pub(crate) fn read_only_with(hooks: &dyn ExtensionToolHooks, name: &str) -> bool {
    hooks.read_only_tools().contains(&name)
}

pub(crate) fn kept_when_elevation_refused_with(hooks: &dyn ExtensionToolHooks, name: &str) -> bool {
    hooks.kept_when_elevation_refused().contains(&name)
}

#[cfg(test)]
#[path = "tool_seam_tests.rs"]
mod tests;
