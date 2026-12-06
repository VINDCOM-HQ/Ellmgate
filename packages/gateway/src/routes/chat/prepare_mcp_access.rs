use super::*;

fn wrap_enforcement(
    snapshot: crate::mcp::McpAllowSnapshot,
    governance: mcp_allowlists::McpGovernanceMode,
) -> crate::mcp::McpEnforcement {
    if governance.enforces() {
        crate::mcp::McpEnforcement::Enforce(snapshot)
    } else {
        crate::mcp::McpEnforcement::Observe(snapshot)
    }
}

pub(crate) async fn fetch_mcp_access_decision(
    admin: &dyn AdminClient,
    authed: &AuthContext,
    persona_name: &str,
    governance: mcp_allowlists::McpGovernanceMode,
) -> Result<Option<crate::mcp::ResolvedMcpAccess>> {
    match admin.fetch_mcp_access(authed, persona_name).await {
        Ok(access) => Ok(Some(access)),
        Err(error) => {
            if governance.enforces() {
                warn!(error = %error, "mcp access resolver unavailable; failing closed");
                return Err(GatewayError::AdminConsoleUnavailable);
            }
            warn!(
                error = %error,
                "mcp access resolver unavailable; observe mode continues without narrowing"
            );
            Ok(None)
        }
    }
}

pub(crate) fn narrow_mcp_enforcement(
    access: &crate::mcp::ResolvedMcpAccess,
    authed: &AuthContext,
    governance: mcp_allowlists::McpGovernanceMode,
    surface: &'static str,
    offered_policy_names: &[String],
) -> Result<crate::mcp::McpEnforcement> {
    let tenant_id = authed.tenant().to_string();
    let integration_key_id = authed.integration_key_id().map(|id| id.to_string());
    let user_id = authed.user().to_string();
    let allowlist_owned: Vec<String> = access
        .allowed_tools
        .iter()
        .map(|tool| tool.wire_name.clone())
        .collect();
    let allowlist_refs: Vec<&str> = allowlist_owned.iter().map(String::as_str).collect();
    let offered_refs: Vec<&str> = offered_policy_names.iter().map(String::as_str).collect();

    let outcome = mcp_allowlists::decide_mcp_listing(&mcp_allowlists::McpListingRequest {
        surface,
        trusted_tenant_id: Some(tenant_id.as_str()),
        trusted_integration_key_id: integration_key_id.as_deref(),
        trusted_user_id: Some(user_id.as_str()),
        principal_active: access.principal_is_active(),
        allowlist_entries: &allowlist_refs,
        offered_policy_names: &offered_refs,
    });

    match outcome {
        mcp_allowlists::McpFilterOutcome::Filtered(filtered) => {
            for (_, class) in &filtered.denied {
                debug!(
                    class = ?class,
                    mode = governance.as_str(),
                    "mcp listing denied a capability"
                );
            }
            Ok(wrap_enforcement(
                crate::mcp::McpAllowSnapshot::from_decision(&filtered.allowed, access),
                governance,
            ))
        }
        mcp_allowlists::McpFilterOutcome::Deny(deny) => {
            debug!(
                code = deny.safe_code,
                mode = governance.as_str(),
                "mcp listing denied for this principal"
            );
            if governance.enforces() {
                return Err(GatewayError::Forbidden(
                    crate::error::ForbiddenReason::McpToolDenied,
                ));
            }
            Ok(crate::mcp::McpEnforcement::Observe(
                crate::mcp::McpAllowSnapshot::default(),
            ))
        }
    }
}

pub(super) async fn resolve_mcp_enforcement(
    admin: &dyn AdminClient,
    authed: &AuthContext,
    persona_name: &str,
    governance: mcp_allowlists::McpGovernanceMode,
    surface: &'static str,
    offered_policy_names: &[String],
) -> Result<crate::mcp::McpEnforcement> {
    let Some(access) = fetch_mcp_access_decision(admin, authed, persona_name, governance).await?
    else {
        return Ok(crate::mcp::McpEnforcement::Observe(
            crate::mcp::McpAllowSnapshot::default(),
        ));
    };
    narrow_mcp_enforcement(&access, authed, governance, surface, offered_policy_names)
}
