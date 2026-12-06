use gateway_core::mcp::MCP_POLICY_NAME_MAX_LEN;

pub(crate) const MCP_ALLOWLIST_SURFACE_CHAT_NONSTREAM: &str = "chat_completions_nonstream";
pub(crate) const MCP_ALLOWLIST_SURFACE_CHAT_STREAM: &str = "chat_completions_stream";
pub(crate) const MCP_ALLOWLIST_SURFACE_RESPONSES: &str = "responses";
pub(crate) const MCP_ALLOWLIST_SURFACE_TOOL_EXECUTION: &str = "agentic_tool_execution";
pub(crate) const MCP_ALLOWLIST_SURFACE_MCP_INVENTORY: &str = "mcp_inventory";
pub(crate) const MCP_ALLOWLIST_SURFACE_MCP_CALL: &str = "mcp_call";

pub(crate) const MCP_ALLOWLIST_SUPPORTED_SURFACES: &[&str] = &[
    MCP_ALLOWLIST_SURFACE_CHAT_NONSTREAM,
    MCP_ALLOWLIST_SURFACE_CHAT_STREAM,
    MCP_ALLOWLIST_SURFACE_RESPONSES,
    MCP_ALLOWLIST_SURFACE_TOOL_EXECUTION,
    MCP_ALLOWLIST_SURFACE_MCP_INVENTORY,
    MCP_ALLOWLIST_SURFACE_MCP_CALL,
];

pub(crate) const MCP_ALLOWLIST_POLICY_VERSION: &str = "mcp-allowlist-v1";
pub(crate) const MCP_ALLOWLIST_CAPABILITY_MAX_LEN: usize = MCP_POLICY_NAME_MAX_LEN;

pub(crate) const MCP_GOVERNANCE_MODE_ENV: &str = "GATEWAY_MCP_GOVERNANCE";
pub(crate) const MCP_GOVERNANCE_OBSERVE_EXPIRES_AT_ENV: &str =
    "GATEWAY_MCP_GOVERNANCE_OBSERVE_EXPIRES_AT";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum McpGovernanceMode {
    Observe,
    Enforce,
}

impl McpGovernanceMode {
    pub(crate) const fn enforces(self) -> bool {
        matches!(self, Self::Enforce)
    }

    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Self::Observe => "observe",
            Self::Enforce => "enforce",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum McpGovernanceStartupError {
    UnknownMode,
    ObserveWindowMissing,
    ObserveWindowMalformed,
    ObserveWindowExpired,
}

impl McpGovernanceStartupError {
    pub(crate) const fn operator_message(self) -> &'static str {
        match self {
            Self::UnknownMode => {
                "GATEWAY_MCP_GOVERNANCE must be `enforce` or `observe`; MCP governance cannot be switched off"
            }
            Self::ObserveWindowMissing => {
                "GATEWAY_MCP_GOVERNANCE=observe requires GATEWAY_MCP_GOVERNANCE_OBSERVE_EXPIRES_AT"
            }
            Self::ObserveWindowMalformed => {
                "GATEWAY_MCP_GOVERNANCE_OBSERVE_EXPIRES_AT must be an RFC 3339 timestamp"
            }
            Self::ObserveWindowExpired => {
                "the MCP governance observe window has expired; move to GATEWAY_MCP_GOVERNANCE=enforce"
            }
        }
    }
}

pub(crate) fn resolve_mcp_governance_mode(
    raw_mode: Option<&str>,
    raw_observe_expires_at: Option<&str>,
    now: chrono::DateTime<chrono::Utc>,
) -> Result<McpGovernanceMode, McpGovernanceStartupError> {
    let mode = raw_mode.map(str::trim).unwrap_or_default();
    if mode.is_empty() || mode.eq_ignore_ascii_case("enforce") {
        return Ok(McpGovernanceMode::Enforce);
    }
    if !mode.eq_ignore_ascii_case("observe") {
        return Err(McpGovernanceStartupError::UnknownMode);
    }
    let expires_at = raw_observe_expires_at
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or(McpGovernanceStartupError::ObserveWindowMissing)?;
    let deadline = chrono::DateTime::parse_from_rfc3339(expires_at)
        .map_err(|_| McpGovernanceStartupError::ObserveWindowMalformed)?
        .with_timezone(&chrono::Utc);
    if deadline <= now {
        return Err(McpGovernanceStartupError::ObserveWindowExpired);
    }
    Ok(McpGovernanceMode::Observe)
}

pub(crate) fn mcp_governance_mode_from_env(
    now: chrono::DateTime<chrono::Utc>,
) -> Result<McpGovernanceMode, McpGovernanceStartupError> {
    resolve_mcp_governance_mode(
        std::env::var(MCP_GOVERNANCE_MODE_ENV).ok().as_deref(),
        std::env::var(MCP_GOVERNANCE_OBSERVE_EXPIRES_AT_ENV)
            .ok()
            .as_deref(),
        now,
    )
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum McpAllowlistDenyClass {
    UnsupportedSurface,
    MissingTrustedTenant,
    MissingIntegrationKey,
    ClientAuthorityRejected,
    MalformedCapability,
    EmptyAllowlist,
    UnknownCapability,
    StoreUnavailable,
    PrincipalNotActive,
    DefinitionDrift,
    UnmappedServer,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct McpAllowlistSafeDeny {
    pub class: McpAllowlistDenyClass,
    pub safe_code: &'static str,
    pub safe_message: &'static str,
    pub request_log_outcome: &'static str,
    pub request_log_error_class: &'static str,
    pub capability_ref: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum McpAllowlistDecision {
    Allow { allowed_capabilities: Vec<String> },
    Deny(McpAllowlistSafeDeny),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct McpAllowlistInput<'a> {
    pub surface: &'a str,
    pub trusted_tenant_id: Option<&'a str>,
    pub trusted_integration_key_id: Option<&'a str>,
    pub trusted_user_id: Option<&'a str>,
    pub client_supplied_tenant_id: Option<&'a str>,
    pub client_supplied_user_id: Option<&'a str>,
    pub client_supplied_allowlist_authority: Option<&'a str>,
    pub allowlist_entries: &'a [&'a str],
    pub requested_capabilities: &'a [&'a str],
}

pub(crate) fn normalize_mcp_capability_name(raw: &str) -> Result<String, McpAllowlistDenyClass> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > MCP_ALLOWLIST_CAPABILITY_MAX_LEN {
        return Err(McpAllowlistDenyClass::MalformedCapability);
    }
    let lower = trimmed.to_ascii_lowercase();
    if !lower
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.' | b'/' | b':'))
    {
        return Err(McpAllowlistDenyClass::MalformedCapability);
    }
    if lower.contains("..") || lower.starts_with('/') || lower.starts_with('.') {
        return Err(McpAllowlistDenyClass::MalformedCapability);
    }
    Ok(lower)
}

pub(crate) fn safe_deny_for_class(
    class: McpAllowlistDenyClass,
    capability_ref: Option<String>,
) -> McpAllowlistSafeDeny {
    let (safe_code, safe_message) = match class {
        McpAllowlistDenyClass::UnsupportedSurface => (
            "mcp_allowlist_unsupported_surface",
            "Request surface is not supported for MCP allowlists",
        ),
        McpAllowlistDenyClass::MissingTrustedTenant => (
            "mcp_allowlist_missing_tenant",
            "Trusted tenant context is required",
        ),
        McpAllowlistDenyClass::MissingIntegrationKey => (
            "mcp_allowlist_missing_integration_key",
            "Trusted integration key context is required for MCP/tool allowlists",
        ),
        McpAllowlistDenyClass::ClientAuthorityRejected => (
            "mcp_allowlist_client_authority_rejected",
            "Client-supplied tenant, user, or allowlist authority is not accepted",
        ),
        McpAllowlistDenyClass::MalformedCapability => (
            "mcp_allowlist_malformed_capability",
            "Capability name is malformed or unsupported",
        ),
        McpAllowlistDenyClass::EmptyAllowlist => (
            "mcp_allowlist_empty",
            "MCP/tool allowlist is empty; capabilities are denied by default",
        ),
        McpAllowlistDenyClass::UnknownCapability => (
            "mcp_allowlist_unknown_capability",
            "Capability is not present on the server-derived allowlist",
        ),
        McpAllowlistDenyClass::StoreUnavailable => (
            "mcp_allowlist_store_unavailable",
            "MCP/tool allowlist store is unavailable",
        ),
        McpAllowlistDenyClass::PrincipalNotActive => (
            "mcp_allowlist_principal_not_active",
            "Principal is not active for MCP capabilities",
        ),
        McpAllowlistDenyClass::DefinitionDrift => (
            "mcp_allowlist_definition_drift",
            "Capability definition does not match the approved definition",
        ),
        McpAllowlistDenyClass::UnmappedServer => (
            "mcp_allowlist_unmapped_server",
            "MCP server is not mapped to a governed server record",
        ),
    };
    let (request_log_outcome, request_log_error_class) =
        if matches!(class, McpAllowlistDenyClass::StoreUnavailable) {
            ("gateway_error", "internal")
        } else {
            ("client_error", "validation")
        };
    McpAllowlistSafeDeny {
        class,
        safe_code,
        safe_message,
        request_log_outcome,
        request_log_error_class,
        capability_ref,
    }
}

fn non_empty(value: Option<&str>) -> bool {
    value.map(str::trim).filter(|s| !s.is_empty()).is_some()
}

fn normalize_allowlist(entries: &[&str]) -> Result<Vec<String>, McpAllowlistDenyClass> {
    let mut out = Vec::with_capacity(entries.len());
    for entry in entries {
        let normalised = normalize_mcp_capability_name(entry)?;
        if !out.iter().any(|existing| existing == &normalised) {
            out.push(normalised);
        }
    }
    Ok(out)
}

pub(crate) fn surface_is_supported(surface: &str) -> bool {
    MCP_ALLOWLIST_SUPPORTED_SURFACES.contains(&surface)
}

fn check_preconditions(input: &McpAllowlistInput<'_>) -> Result<Vec<String>, McpAllowlistSafeDeny> {
    if !surface_is_supported(input.surface) {
        return Err(safe_deny_for_class(
            McpAllowlistDenyClass::UnsupportedSurface,
            None,
        ));
    }
    if !non_empty(input.trusted_tenant_id) {
        return Err(safe_deny_for_class(
            McpAllowlistDenyClass::MissingTrustedTenant,
            None,
        ));
    }
    if !non_empty(input.trusted_integration_key_id) && !non_empty(input.trusted_user_id) {
        return Err(safe_deny_for_class(
            McpAllowlistDenyClass::MissingIntegrationKey,
            None,
        ));
    }
    if non_empty(input.client_supplied_tenant_id)
        || non_empty(input.client_supplied_user_id)
        || non_empty(input.client_supplied_allowlist_authority)
    {
        return Err(safe_deny_for_class(
            McpAllowlistDenyClass::ClientAuthorityRejected,
            None,
        ));
    }
    normalize_allowlist(input.allowlist_entries).map_err(|class| safe_deny_for_class(class, None))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct McpFilteredCapabilities {
    pub allowed: Vec<String>,
    pub denied: Vec<(String, McpAllowlistDenyClass)>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum McpFilterOutcome {
    Filtered(McpFilteredCapabilities),
    Deny(McpAllowlistSafeDeny),
}

pub(crate) fn filter_mcp_capabilities(input: &McpAllowlistInput<'_>) -> McpFilterOutcome {
    let allowlist = match check_preconditions(input) {
        Ok(list) => list,
        Err(deny) => return McpFilterOutcome::Deny(deny),
    };

    let mut allowed: Vec<String> = Vec::new();
    let mut denied: Vec<(String, McpAllowlistDenyClass)> = Vec::new();
    for raw in input.requested_capabilities {
        let Ok(normalised) = normalize_mcp_capability_name(raw) else {
            denied.push((String::new(), McpAllowlistDenyClass::MalformedCapability));
            continue;
        };
        if allowlist.is_empty() {
            denied.push((normalised, McpAllowlistDenyClass::EmptyAllowlist));
            continue;
        }
        if !allowlist.iter().any(|entry| entry == &normalised) {
            denied.push((normalised, McpAllowlistDenyClass::UnknownCapability));
            continue;
        }
        if !allowed.iter().any(|entry| entry == &normalised) {
            allowed.push(normalised);
        }
    }
    McpFilterOutcome::Filtered(McpFilteredCapabilities { allowed, denied })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct McpListingRequest<'a> {
    pub surface: &'a str,
    pub trusted_tenant_id: Option<&'a str>,
    pub trusted_integration_key_id: Option<&'a str>,
    pub trusted_user_id: Option<&'a str>,
    pub principal_active: bool,
    pub allowlist_entries: &'a [&'a str],
    pub offered_policy_names: &'a [&'a str],
}

pub(crate) fn decide_mcp_listing(request: &McpListingRequest<'_>) -> McpFilterOutcome {
    if !request.principal_active {
        return McpFilterOutcome::Deny(safe_deny_for_class(
            McpAllowlistDenyClass::PrincipalNotActive,
            None,
        ));
    }
    filter_mcp_capabilities(&McpAllowlistInput {
        surface: request.surface,
        trusted_tenant_id: request.trusted_tenant_id,
        trusted_integration_key_id: request.trusted_integration_key_id,
        trusted_user_id: request.trusted_user_id,
        client_supplied_tenant_id: None,
        client_supplied_user_id: None,
        client_supplied_allowlist_authority: None,
        allowlist_entries: request.allowlist_entries,
        requested_capabilities: request.offered_policy_names,
    })
}

pub(crate) fn decide_mcp_allowlist(input: &McpAllowlistInput<'_>) -> McpAllowlistDecision {
    let allowlist = match check_preconditions(input) {
        Ok(list) => list,
        Err(deny) => return McpAllowlistDecision::Deny(deny),
    };

    if input.requested_capabilities.is_empty() {
        return McpAllowlistDecision::Allow {
            allowed_capabilities: Vec::new(),
        };
    }

    if allowlist.is_empty() {
        return McpAllowlistDecision::Deny(safe_deny_for_class(
            McpAllowlistDenyClass::EmptyAllowlist,
            None,
        ));
    }

    let mut allowed = Vec::with_capacity(input.requested_capabilities.len());
    for raw in input.requested_capabilities {
        let normalised = match normalize_mcp_capability_name(raw) {
            Ok(value) => value,
            Err(class) => {
                return McpAllowlistDecision::Deny(safe_deny_for_class(class, None));
            }
        };
        if !allowlist.iter().any(|entry| entry == &normalised) {
            return McpAllowlistDecision::Deny(safe_deny_for_class(
                McpAllowlistDenyClass::UnknownCapability,
                Some(normalised),
            ));
        }
        if !allowed.iter().any(|entry| entry == &normalised) {
            allowed.push(normalised);
        }
    }

    McpAllowlistDecision::Allow {
        allowed_capabilities: allowed,
    }
}

pub(crate) fn decision_loggable_summary(decision: &McpAllowlistDecision) -> String {
    match decision {
        McpAllowlistDecision::Allow {
            allowed_capabilities,
        } => {
            format!("allow count={}", allowed_capabilities.len())
        }
        McpAllowlistDecision::Deny(deny) => {
            let capability = deny.capability_ref.as_deref().unwrap_or("none");
            format!(
                "deny class={} code={} capability_ref={} outcome={} error_class={}",
                format!("{:?}", deny.class).to_ascii_lowercase(),
                deny.safe_code,
                capability,
                deny.request_log_outcome,
                deny.request_log_error_class
            )
        }
    }
}

pub(crate) const MAX_RESOLVED_MCP_SERVERS: usize = crate::mcp::MAX_MCP_SERVERS;

pub(crate) fn effective_mcp_server_names(
    requested: &[String],
    key_defaults: &[String],
) -> Vec<String> {
    if requested.is_empty() {
        key_defaults.to_vec()
    } else {
        requested.to_vec()
    }
}

pub(crate) fn client_declared_tools_are_exempt(
    gateway_authored_tools: bool,
    key_allows_client_declared: bool,
) -> bool {
    !gateway_authored_tools && key_allows_client_declared
}

pub(crate) fn extract_tool_capability_names(
    tools: Option<&[crate::providers::ToolDefinition]>,
) -> Vec<String> {
    let Some(tools) = tools else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(tools.len());
    for tool in tools {
        let name = tool.function.name.trim();
        if name.is_empty() {
            continue;
        }
        if !out.iter().any(|existing| existing == name) {
            out.push(name.to_string());
        }
    }
    out
}

pub(crate) fn tool_allowlist_refusal(deny: &McpAllowlistSafeDeny) -> crate::error::GatewayError {
    match deny.class {
        McpAllowlistDenyClass::StoreUnavailable => {
            crate::error::GatewayError::AdminConsoleUnavailable
        }
        McpAllowlistDenyClass::EmptyAllowlist | McpAllowlistDenyClass::UnknownCapability => {
            crate::error::GatewayError::Forbidden(crate::error::ForbiddenReason::ToolNotAllowed)
        }
        _ => crate::error::GatewayError::BadRequest(deny.safe_message.into()),
    }
}

pub(crate) fn deny_store_unavailable() -> McpAllowlistDecision {
    McpAllowlistDecision::Deny(safe_deny_for_class(
        McpAllowlistDenyClass::StoreUnavailable,
        None,
    ))
}

#[cfg(test)]
#[path = "mcp_allowlists_tests.rs"]
mod tests;
