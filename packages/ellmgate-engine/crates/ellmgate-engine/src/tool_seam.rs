use std::sync::OnceLock;

use serde_json::Value;

use crate::tools::{ToolContext, ToolResult};

pub type ToolPermission = (String, Vec<String>, Vec<String>);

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

#[cfg(test)]
#[path = "tool_seam_tests.rs"]
mod tests;
