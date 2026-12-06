use super::*;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct McpCallRecord {
    pub policy_name: String,
    pub server_name: String,
    pub gate_requirement: &'static str,
    pub gate: &'static str,
    pub outcome: &'static str,
}

pub(crate) fn mcp_call_record(
    policy_name: &str,
    server_name: &str,
    requirement: McpGateRequirement,
    attestation: McpGateAttestation,
    outcome: &'static str,
) -> McpCallRecord {
    McpCallRecord {
        policy_name: policy_name.to_string(),
        server_name: server_name.to_string(),
        gate_requirement: requirement.enforced_wire_value(),
        gate: attestation.attribution(),
        outcome,
    }
}

pub(super) fn emit_call_record(record: &McpCallRecord) {
    info!(
        event = "mcp_call_record",
        policy_name = %record.policy_name,
        server = %record.server_name,
        gate_requirement = %record.gate_requirement,
        gate = %record.gate,
        outcome = %record.outcome,
        "governed mcp tool call"
    );
}

pub(crate) fn gate_policy_from_env() -> McpGatePolicy {
    McpGatePolicy::new(
        std::env::var(GATE_REQUIREMENT_DEFAULT_ENV).ok().as_deref(),
        std::env::var(GATE_REQUIREMENT_SERVERS_ENV).ok().as_deref(),
    )
}

pub(crate) fn enforce_pending_authorisation(
    registry: &McpRegistry,
    server_name: &str,
) -> std::result::Result<(), McpToolError> {
    if registry
        .servers_pending_user_authorisation()
        .iter()
        .any(|pending| pending.server_name == server_name)
    {
        return Err(McpToolError::AuthRequired);
    }
    Ok(())
}

pub(crate) fn enforce_server_available(
    registry: &McpRegistry,
    server_name: &str,
) -> std::result::Result<(), McpToolError> {
    let Some(row) = registry
        .unavailable_servers()
        .into_iter()
        .find(|row| row.server_name == server_name)
    else {
        return Ok(());
    };
    Err(match row.reason {
        McpUnavailableReason::UserAuthorizationRequired
        | McpUnavailableReason::CredentialUnavailable => McpToolError::AuthRequired,
        McpUnavailableReason::ServerMisconfigured | McpUnavailableReason::ServerUnreachable => {
            McpToolError::Unavailable
        }
        McpUnavailableReason::ExcludedByGovernance => McpToolError::Denied,
    })
}

pub(crate) fn enforce_call_server_available(
    registry: &McpRegistry,
    server_name: &str,
    tool: &str,
) -> std::result::Result<(), McpToolError> {
    match enforce_server_available(registry, server_name) {
        Err(McpToolError::Denied) => Err(match registry.authorise_call(tool) {
            Err(McpToolError::DriftBlocked) => McpToolError::DriftBlocked,
            _ => McpToolError::Denied,
        }),
        other => other,
    }
}

#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct PrincipalCredentialOutcome {
    pub denied: Vec<String>,
    pub unavailable: Vec<String>,
}

pub(crate) struct GovernedMcp {
    pub registry: McpRegistry,
    pub credentials: PrincipalCredentialOutcome,
}

pub(super) fn per_principal_credential_key(
    authed: &AuthContext,
    server: &ResolvedMcpServer,
) -> Option<McpCredentialKey> {
    let mcp_server_id = server
        .mcp_server_id
        .as_deref()
        .and_then(|raw| McpServerId::parse(raw).ok())?;
    Some(McpCredentialKey::for_principal(
        authed,
        mcp_server_id,
        McpCredentialPurpose::default_purpose(),
    ))
}

pub(crate) fn call_audience(server: &ResolvedMcpServer) -> Option<McpResourceAudience> {
    server
        .url
        .as_deref()
        .and_then(|url| McpResourceAudience::canonicalise(url).ok())
}

pub(crate) async fn resolve_principal_credentials(
    vault: &dyn McpPerUserCredentials,
    authed: &AuthContext,
    servers: &[ResolvedMcpServer],
) -> (McpPrincipalCredentials, PrincipalCredentialOutcome) {
    let mut entries: Vec<(String, secrecy::SecretString)> = Vec::new();
    let mut denied: Vec<String> = Vec::new();
    let mut unavailable: Vec<String> = Vec::new();

    for server in servers
        .iter()
        .filter(|server| server.credential_mode_kind().is_per_principal())
    {
        let (Some(key), Some(audience)) = (
            per_principal_credential_key(authed, server),
            call_audience(server),
        ) else {
            continue;
        };

        match vault.resolve(&key, &audience, &server.name).await {
            Ok(McpCredentialResolution::Authorized(token)) => {
                entries.push((server.name.clone(), token.authorization_header_value()));
            }
            Ok(McpCredentialResolution::ReauthenticationRequired(_)) => {}
            Ok(McpCredentialResolution::Denied(denial)) => {
                warn!(
                    event = "mcp_per_user_credential_denied",
                    server = %server.name,
                    reason = ?denial.reason,
                    "per-user mcp credential refused; this is not a re-authentication prompt"
                );
                denied.push(server.name.clone());
            }
            Err(_) => {
                warn!(
                    event = "mcp_per_user_credential_unavailable",
                    server = %server.name,
                    "per-user mcp credential could not be resolved"
                );
                unavailable.push(server.name.clone());
            }
        }
    }

    (
        McpPrincipalCredentials::from_entries(entries),
        PrincipalCredentialOutcome {
            denied,
            unavailable,
        },
    )
}

pub(crate) fn unusable_credential_rows(
    servers: &[ResolvedMcpServer],
    outcome: &PrincipalCredentialOutcome,
) -> Vec<McpUnavailableServer> {
    servers
        .iter()
        .filter(|server| {
            outcome.denied.contains(&server.name) || outcome.unavailable.contains(&server.name)
        })
        .map(|server| McpUnavailableServer {
            server_name: server.name.clone(),
            credential_mode: server.credential_mode.clone().unwrap_or_default(),
            reason: McpUnavailableReason::CredentialUnavailable,
        })
        .collect()
}

pub(crate) fn enforce_credential_outcome(
    outcome: &PrincipalCredentialOutcome,
    server_name: &str,
) -> std::result::Result<(), McpToolError> {
    if outcome.unavailable.iter().any(|name| name == server_name) {
        return Err(McpToolError::Unavailable);
    }
    if outcome.denied.iter().any(|name| name == server_name) {
        return Err(McpToolError::Denied);
    }
    Ok(())
}

pub(crate) fn enforce_gate(
    requirement: McpGateRequirement,
    attestation: McpGateAttestation,
) -> std::result::Result<(), McpToolError> {
    if requirement.requires_human_gate() && !attestation.claims_human_gate() {
        return Err(McpToolError::GateRequired);
    }
    Ok(())
}

pub(crate) fn mcp_call_failure(error: &McpToolError) -> GatewayError {
    error
        .to_gateway_error()
        .unwrap_or(GatewayError::McpServerUnavailable)
}

pub(super) fn call_outcome(error: Option<&McpToolError>) -> &'static str {
    match error {
        None => "allowed",
        Some(failure) => failure.governance_code(),
    }
}
