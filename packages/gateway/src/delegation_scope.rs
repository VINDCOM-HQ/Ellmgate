use gateway_core::bot_delegation::Delegation;
use gateway_core::mcp::{McpCredentialMode, ResolvedMcpServer};

use crate::error::{ForbiddenReason, GatewayError};

#[must_use]
pub fn granted_servers(
    delegation: Option<&Delegation>,
    requested: Option<Vec<String>>,
) -> Option<Vec<String>> {
    let Some(delegation) = delegation else {
        return requested;
    };
    let granted = delegation.mcp_servers();
    Some(match requested {
        None => granted.to_vec(),
        Some(names) => names
            .into_iter()
            .filter(|name| delegation.allows_mcp_server(name))
            .collect(),
    })
}

#[must_use]
pub fn server_allowed(delegation: Option<&Delegation>, server: &str) -> bool {
    delegation.is_none_or(|delegation| delegation.allows_mcp_server(server))
}

pub fn refuse_turn_tools(
    delegation: Option<&Delegation>,
    mcp_names: &[String],
    declarative_plugin_names: &[String],
) -> Result<(), GatewayError> {
    let Some(delegation) = delegation else {
        return Ok(());
    };
    let granted = mcp_names
        .iter()
        .all(|name| delegation.allows_mcp_server(name));
    if granted && declarative_plugin_names.is_empty() {
        return Ok(());
    }
    tracing::warn!(
        event = "bot_delegation",
        outcome = "tool_out_of_scope",
        "a delegated bot turn asked for tools outside its grant"
    );
    Err(GatewayError::Forbidden(ForbiddenReason::BotScope))
}

#[must_use]
pub fn shared_credentials_only(
    delegation: Option<&Delegation>,
    servers: &[ResolvedMcpServer],
) -> bool {
    delegation.is_none()
        || servers.iter().all(|server| {
            matches!(
                server.credential_mode_kind(),
                McpCredentialMode::None | McpCredentialMode::TenantShared
            )
        })
}

#[must_use]
pub fn managed_tools_allowed(delegation: Option<&Delegation>) -> bool {
    delegation.is_none()
}

#[cfg(test)]
#[path = "delegation_scope_tests.rs"]
mod tests;
