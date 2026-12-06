use std::sync::Arc;

use uuid::Uuid;

use super::mcp_allowlists::{self, McpAllowlistDenyClass, McpGovernanceMode};
use super::request_log::{self, PreDispatchDenial, RequestLogSurface};
use crate::admin::{AdminClient, ModelInfo};
use crate::auth_context::AuthContext;
use crate::error::{GatewayError, Result};
use crate::providers::ToolDefinition;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct KeyToolAllowance {
    names: Vec<String>,
}

impl KeyToolAllowance {
    pub(crate) fn from_entries<S: AsRef<str>>(entries: &[S]) -> Self {
        let mut names: Vec<String> = Vec::with_capacity(entries.len());
        for entry in entries {
            if let Ok(name) = mcp_allowlists::normalize_mcp_capability_name(entry.as_ref())
                && !names.contains(&name)
            {
                names.push(name);
            }
        }
        Self { names }
    }

    pub(crate) fn permits(&self, tool_name: &str) -> bool {
        mcp_allowlists::normalize_mcp_capability_name(tool_name)
            .is_ok_and(|name| self.names.contains(&name))
    }
}

pub(crate) fn offered_tools(
    tools: Vec<ToolDefinition>,
    allowance: Option<&KeyToolAllowance>,
) -> Vec<ToolDefinition> {
    match allowance {
        Some(allowance) => tools
            .into_iter()
            .filter(|tool| allowance.permits(&tool.function.name))
            .collect(),
        None => tools,
    }
}

pub(crate) struct KeyAllowanceScope<'a> {
    pub admin: &'a Arc<dyn AdminClient>,
    pub authed: &'a AuthContext,
    pub governance: McpGovernanceMode,
    pub selected: &'a ModelInfo,
    pub request_id: Uuid,
    pub surface: RequestLogSurface,
}

pub(crate) async fn key_tool_allowance(
    scope: KeyAllowanceScope<'_>,
) -> Result<Option<KeyToolAllowance>> {
    let Some(key_id) = scope.authed.integration_key_id() else {
        return Ok(None);
    };
    if !scope.governance.enforces() {
        return Ok(None);
    }
    match scope
        .admin
        .fetch_mcp_tool_allowlist(scope.authed, key_id)
        .await
    {
        Ok(entries) => Ok(Some(KeyToolAllowance::from_entries(&entries))),
        Err(_) => {
            let deny =
                mcp_allowlists::safe_deny_for_class(McpAllowlistDenyClass::StoreUnavailable, None);
            request_log::enqueue_pre_dispatch_deny_request_log(
                Arc::clone(scope.admin),
                scope.authed,
                &PreDispatchDenial {
                    selected: scope.selected,
                    request_id: scope.request_id,
                    surface: scope.surface,
                    outcome: deny.request_log_outcome,
                    error_class: deny.request_log_error_class,
                    safe_code: deny.safe_code,
                    latency_ms: None,
                },
            );
            Err(GatewayError::AdminConsoleUnavailable)
        }
    }
}

#[cfg(test)]
#[path = "key_tool_allowlist_tests.rs"]
mod tests;
