use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, Query, State};
use ellmgate_gateway_api::mcp::{
    McpCallPayload, McpGateRequirementValue, McpInventoryFunction, McpInventoryPayload,
    McpInventoryQuery, McpInventoryServer, McpInventoryTool, McpPendingServer, McpToolCallRequest,
    McpToolSeverity,
};
use tracing::{info, warn};
use uuid::Uuid;

use crate::admin::AdminClient;
use crate::auth_context::AuthContext;
use crate::error::{BadRequestInfo, ForbiddenReason, GatewayError, Result};
use crate::ids::UserId;
use crate::mcp::capture::{CaptureScanner, McpCallObservation, spawn_capture};
use crate::mcp::{
    McpPrincipalCredentials, McpRegistry, McpToolCallOutcome, McpToolError, McpToolSpec,
    McpUnavailableReason, McpUnavailableServer,
};
use crate::mcp_credentials::{
    McpCredentialKey, McpCredentialPurpose, McpCredentialResolution, McpPerUserCredentials,
    McpResourceAudience, McpServerId,
};
use crate::mcp_observed_catalogue::spawn_observed_catalogue_submission;
use crate::ratelimit::RateLimiter;
use crate::routes::chat::mcp_allowlists::{
    MCP_ALLOWLIST_SURFACE_MCP_CALL, MCP_ALLOWLIST_SURFACE_MCP_INVENTORY, McpGovernanceMode,
    mcp_governance_mode_from_env,
};
use crate::routes::chat::prepare::{fetch_mcp_access_decision, narrow_mcp_enforcement};
use gateway_core::mcp::{
    McpGateAttestation, McpGatePolicy, McpGateRequirement, McpGenerationEntry, ResolvedMcpAccess,
    ResolvedMcpServer, mcp_inventory_generation,
};
use gateway_core::mcp_tool_call_capture::McpCallSurface;

mod call_governance;
pub(crate) use call_governance::*;
pub(crate) mod persona_call;

pub(crate) const MCP_OPERATION_INVENTORY: &str = "inventory";
pub(crate) const MCP_OPERATION_CALL: &str = "call";
pub(crate) const MCP_INVENTORY_BUDGET_PER_MINUTE: u32 = 60;
pub(crate) const MCP_CALL_BUDGET_PER_MINUTE: u32 = 120;
pub(crate) const MAX_MCP_INVENTORY_SERVERS: usize = 8;
pub(crate) const MAX_PERSONA_NAME_LEN: usize = 128;
pub(crate) const MAX_MCP_CALL_ARGUMENTS_BYTES: usize = 256 * 1024;

const GATE_REQUIREMENT_DEFAULT_ENV: &str = "GATEWAY_MCP_GATE_REQUIREMENT_DEFAULT";
const GATE_REQUIREMENT_SERVERS_ENV: &str = "GATEWAY_MCP_HUMAN_GATE_SERVERS";

pub(crate) fn call_payload(
    wire_name: &str,
    policy_name: &str,
    outcome: McpToolCallOutcome,
    generation: &str,
    generation_stale: bool,
    gate: McpGateAttestation,
) -> McpCallPayload {
    McpCallPayload {
        tool: wire_name.to_string(),
        policy_name: policy_name.to_string(),
        result: outcome.text,
        is_error: outcome.is_error,
        generation: generation.to_string(),
        generation_stale,
        gate: gate.wire_value().to_string(),
    }
}

fn principal_ref(integration_key: Option<Uuid>, subject: UserId) -> String {
    match integration_key {
        Some(key) => format!("key:{key}"),
        None => format!("user:{subject}"),
    }
}

pub(crate) fn mcp_operation_principal(authed: &AuthContext) -> String {
    principal_ref(authed.integration_key_id(), authed.user())
}

pub(crate) fn validate_persona(raw: Option<&str>) -> Result<Option<String>> {
    let Some(value) = raw else {
        return Ok(None);
    };
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_PERSONA_NAME_LEN {
        return Err(GatewayError::BadRequest(BadRequestInfo::new(
            "persona name is missing or too long",
        )));
    }
    if trimmed
        .chars()
        .any(|character| character.is_control() || character == '\u{0}')
    {
        return Err(GatewayError::BadRequest(BadRequestInfo::new(
            "persona name contains unsupported characters",
        )));
    }
    Ok(Some(trimmed.to_string()))
}

fn valid_server_token(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= MAX_PERSONA_NAME_LEN
        && !value.contains("..")
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'.' | b' '))
}

pub(crate) fn parse_requested_servers(raw: Option<&str>) -> Result<Option<Vec<String>>> {
    let Some(value) = raw else {
        return Ok(None);
    };
    let mut names: Vec<String> = Vec::new();
    for entry in value.split(',') {
        let trimmed = entry.trim();
        if !valid_server_token(trimmed) {
            return Err(GatewayError::BadRequest(BadRequestInfo::new(
                "servers must be a comma-separated list of MCP server names",
            )));
        }
        if !names.iter().any(|existing| existing == trimmed) {
            names.push(trimmed.to_string());
        }
    }
    if names.is_empty() || names.len() > MAX_MCP_INVENTORY_SERVERS {
        return Err(GatewayError::BadRequest(BadRequestInfo::new(
            "servers must name between one and eight MCP servers",
        )));
    }
    Ok(Some(names))
}

pub(crate) fn inventory_server_names(
    access: &ResolvedMcpAccess,
    requested: Option<&[String]>,
) -> Vec<String> {
    if !access.principal_is_active() {
        return Vec::new();
    }
    let granted = access.server_names();
    match requested {
        None => granted
            .into_iter()
            .take(MAX_MCP_INVENTORY_SERVERS)
            .collect(),
        Some(names) => names
            .iter()
            .filter(|name| granted.iter().any(|entry| entry == *name))
            .take(MAX_MCP_INVENTORY_SERVERS)
            .cloned()
            .collect(),
    }
}

pub(crate) fn resolve_call_server(
    access: &ResolvedMcpAccess,
    requested: &str,
) -> std::result::Result<String, McpToolError> {
    let trimmed = requested.trim();
    if !access.principal_is_active() || !valid_server_token(trimmed) || !access.has_server(trimmed)
    {
        return Err(McpToolError::Denied);
    }
    Ok(trimmed.to_string())
}

fn generation_entry<'a>(
    tool: &'a McpToolSpec,
    policy_name: &'a str,
    severity: &'a str,
    gate_requirement: &'a str,
) -> McpGenerationEntry<'a> {
    McpGenerationEntry {
        policy_name,
        definition_hash: tool.definition_hash.as_str(),
        severity,
        gate_requirement,
    }
}

struct InventoryEntry {
    policy_name: String,
    severity: McpToolSeverity,
    gate_requirement: McpGateRequirementValue,
    definition_hash: String,
    server_name: String,
}

fn inventory_entries(
    registry: &McpRegistry,
    access: &ResolvedMcpAccess,
    gate_policy: &McpGatePolicy,
) -> Vec<(McpToolSpec, InventoryEntry)> {
    let mut entries = Vec::new();
    for tool in registry.allowed_tool_specs() {
        let Some(policy_name) = tool.policy_name.clone() else {
            continue;
        };
        let severity = access
            .severity_for(&policy_name)
            .unwrap_or(McpToolSeverity::Destructive);
        let gate_requirement = if gate_policy
            .requirement_for(&tool.server_name)
            .requires_human_gate()
        {
            McpGateRequirementValue::HumanGate
        } else {
            McpGateRequirementValue::None
        };
        entries.push((
            tool.clone(),
            InventoryEntry {
                policy_name,
                severity,
                gate_requirement,
                definition_hash: tool.definition_hash.clone(),
                server_name: tool.server_name.clone(),
            },
        ));
    }
    entries
}

fn generation_for(policy_version: &str, entries: &[(McpToolSpec, InventoryEntry)]) -> String {
    mcp_inventory_generation(
        policy_version,
        entries.iter().map(|(tool, entry)| {
            generation_entry(
                tool,
                entry.policy_name.as_str(),
                entry.severity.as_str(),
                entry.gate_requirement.as_str(),
            )
        }),
    )
}

pub(crate) fn server_generation(
    registry: &McpRegistry,
    access: &ResolvedMcpAccess,
    gate_policy: &McpGatePolicy,
    server_name: &str,
) -> String {
    let entries: Vec<(McpToolSpec, InventoryEntry)> =
        inventory_entries(registry, access, gate_policy)
            .into_iter()
            .filter(|(_, entry)| entry.server_name == server_name)
            .collect();
    generation_for(&access.policy_version, &entries)
}

pub(crate) fn build_inventory(
    registry: &McpRegistry,
    access: &ResolvedMcpAccess,
    gate_policy: &McpGatePolicy,
    governance: McpGovernanceMode,
) -> McpInventoryPayload {
    let entries = inventory_entries(registry, access, gate_policy);

    let mut servers: Vec<McpInventoryServer> = Vec::new();
    for (_, entry) in &entries {
        if servers
            .iter()
            .any(|existing| existing.server_name == entry.server_name)
        {
            continue;
        }
        servers.push(McpInventoryServer {
            server_name: entry.server_name.clone(),
            gate_requirement: entry.gate_requirement,
            tool_count: u64::try_from(
                entries
                    .iter()
                    .filter(|(_, candidate)| candidate.server_name == entry.server_name)
                    .count(),
            )
            .unwrap_or(u64::MAX),
            generation: server_generation(registry, access, gate_policy, &entry.server_name),
        });
    }

    let tools = entries
        .iter()
        .map(|(tool, entry)| McpInventoryTool {
            wire_name: tool.wire_name.clone(),
            policy_name: entry.policy_name.clone(),
            server_name: entry.server_name.clone(),
            severity: entry.severity,
            definition_hash: entry.definition_hash.clone(),
            gate_requirement: entry.gate_requirement,
            function: McpInventoryFunction {
                name: tool.wire_name.clone(),
                description: tool.description.clone(),
                parameters: tool.parameters.as_object().cloned().unwrap_or_default(),
            },
        })
        .collect();

    let servers_pending_authorization = registry
        .unavailable_servers()
        .into_iter()
        .filter_map(pending_server)
        .collect();

    McpInventoryPayload {
        generation: generation_for(&access.policy_version, &entries),
        policy_version: access.policy_version.clone(),
        governance_mode: if governance.enforces() {
            ellmgate_gateway_api::mcp::McpGovernanceMode::Enforce
        } else {
            ellmgate_gateway_api::mcp::McpGovernanceMode::Observe
        },
        servers,
        tools,
        servers_pending_authorization,
    }
}

fn pending_server(row: McpUnavailableServer) -> Option<McpPendingServer> {
    let Some(credential_mode) =
        ellmgate_gateway_api::mcp::McpCredentialMode::parse(&row.credential_mode)
    else {
        tracing::warn!(
            server = %row.server_name,
            "an MCP server with an unknown credential mode is left out of the inventory"
        );
        return None;
    };
    let reason = ellmgate_gateway_api::mcp::McpUnavailableReason::parse(row.reason.as_wire())?;
    Some(McpPendingServer {
        server_name: row.server_name,
        credential_mode,
        reason,
    })
}

async fn principal_decision(
    admin: &dyn AdminClient,
    authed: &AuthContext,
    persona: Option<&str>,
    governance: McpGovernanceMode,
) -> Result<ResolvedMcpAccess> {
    let persona_name =
        crate::routes::chat::system_context::persona_name_for_caller(admin, authed, persona)
            .await?;
    let access = fetch_mcp_access_decision(admin, authed, &persona_name, governance)
        .await?
        .unwrap_or_default();
    if governance.enforces() && !access.principal_is_active() {
        return Err(GatewayError::Forbidden(ForbiddenReason::McpToolDenied));
    }
    Ok(access)
}

async fn governed_registry(
    admin: &dyn AdminClient,
    vault: &dyn McpPerUserCredentials,
    authed: &AuthContext,
    governance: McpGovernanceMode,
    surface: &'static str,
    server_names: &[String],
    access: &ResolvedMcpAccess,
) -> Result<GovernedMcp> {
    if server_names.is_empty() {
        return Ok(GovernedMcp {
            registry: McpRegistry::empty(),
            credentials: PrincipalCredentialOutcome::default(),
        });
    }
    let resolved = admin
        .resolve_mcp_servers(authed.tenant(), server_names)
        .await?;
    if !crate::delegation_scope::shared_credentials_only(authed.delegation(), &resolved) {
        return Err(GatewayError::Forbidden(ForbiddenReason::BotScope));
    }
    let (principal_credentials, credentials) =
        resolve_principal_credentials(vault, authed, &resolved).await;
    let credential_blocked = unusable_credential_rows(&resolved, &credentials);
    let resolved: Vec<ResolvedMcpServer> = resolved
        .into_iter()
        .filter(|server| {
            !credentials.denied.contains(&server.name)
                && !credentials.unavailable.contains(&server.name)
        })
        .collect();

    let mut registry = McpRegistry::from_resolved_for_principal(resolved, &principal_credentials)
        .await
        .map_err(|error| {
            McpToolError::from_anyhow(&error).map_or(GatewayError::McpServerUnavailable, |typed| {
                mcp_call_failure(&typed)
            })
        })?
        .with_unavailable(credential_blocked);
    let enforcement = narrow_mcp_enforcement(
        access,
        authed,
        governance,
        surface,
        &registry.offered_policy_names(),
    )?;
    registry.retain_allowed(enforcement);
    Ok(GovernedMcp {
        registry,
        credentials,
    })
}

pub async fn get_inventory(
    authed: AuthContext,
    State(admin): State<Arc<dyn AdminClient>>,
    State(vault): State<Arc<dyn McpPerUserCredentials>>,
    State(rate_limiter): State<RateLimiter>,
    Query(query): Query<McpInventoryQuery>,
) -> Result<Json<ellmgate_gateway_api::common::Data<McpInventoryPayload>>> {
    rate_limiter
        .check_mcp_operation(
            authed.tenant(),
            &mcp_operation_principal(&authed),
            MCP_OPERATION_INVENTORY,
            MCP_INVENTORY_BUDGET_PER_MINUTE,
        )
        .await?;

    let persona = validate_persona(query.persona.as_deref())?;
    let requested = crate::delegation_scope::granted_servers(
        authed.delegation(),
        parse_requested_servers(query.servers.as_deref())?,
    );
    let governance =
        mcp_governance_mode_from_env(chrono::Utc::now()).unwrap_or(McpGovernanceMode::Enforce);

    let access =
        principal_decision(admin.as_ref(), &authed, persona.as_deref(), governance).await?;
    let server_names = inventory_server_names(&access, requested.as_deref());
    let governed = governed_registry(
        admin.as_ref(),
        vault.as_ref(),
        &authed,
        governance,
        MCP_ALLOWLIST_SURFACE_MCP_INVENTORY,
        &server_names,
        &access,
    )
    .await?;

    spawn_observed_catalogue_submission(
        &admin,
        rate_limiter.redis(),
        authed.tenant(),
        authed.user(),
        governed.registry.observed_catalogues(),
    );

    Ok(crate::routes::house_reply::data(build_inventory(
        &governed.registry,
        &access,
        &gate_policy_from_env(),
        governance,
    )))
}

fn tool_policy_outcome(error: &GatewayError) -> &'static str {
    match error {
        GatewayError::Forbidden(ForbiddenReason::ToolPolicyBlocked) => "policy_denied",
        GatewayError::Refused(_) => persona_call::APPROVAL_REQUIRED_OUTCOME,
        _ => "policy_unavailable",
    }
}

pub async fn post_call(
    authed: AuthContext,
    State(admin): State<Arc<dyn AdminClient>>,
    State(vault): State<Arc<dyn McpPerUserCredentials>>,
    State(rate_limiter): State<RateLimiter>,
    Path(server): Path<String>,
    Json(body): Json<McpToolCallRequest>,
) -> Result<Json<ellmgate_gateway_api::common::Data<McpCallPayload>>> {
    rate_limiter
        .check_mcp_operation(
            authed.tenant(),
            &mcp_operation_principal(&authed),
            MCP_OPERATION_CALL,
            MCP_CALL_BUDGET_PER_MINUTE,
        )
        .await?;

    if !crate::delegation_scope::server_allowed(authed.delegation(), &server) {
        return Err(GatewayError::Forbidden(ForbiddenReason::McpToolDenied));
    }
    if body.arguments.len() > MAX_MCP_CALL_ARGUMENTS_BYTES {
        return Err(GatewayError::BadRequest(BadRequestInfo::new(
            "tool arguments exceed the supported size",
        )));
    }
    let attestation = McpGateAttestation::from_wire(body.gate.as_deref()).map_err(|_| {
        GatewayError::BadRequest(BadRequestInfo::new(
            "gate must be `approved` or `not_required` when present",
        ))
    })?;
    let content_scanner =
        crate::routes::chat::resolve_content_scanner(&admin, &rate_limiter, &authed).await?;
    let scanned_arguments = match content_scanner.as_ref() {
        Some(scanner) => {
            crate::content_dlp::scan_outbound_tool_arguments(
                scanner.as_ref(),
                &authed,
                &gateway_core::content_dlp::DlpScanContext::surface(
                    gateway_core::content_dlp::DLP_SURFACE_MCP_CALL,
                ),
                &body.arguments,
            )
            .await?
        }
        None => body.arguments.clone(),
    };
    let persona = validate_persona(body.persona.as_deref())?;
    let governance =
        mcp_governance_mode_from_env(chrono::Utc::now()).unwrap_or(McpGovernanceMode::Enforce);

    let gate_policy = gate_policy_from_env();
    let requirement = gate_policy.requirement_for(&server);
    let attributed = |outcome: &'static str| {
        emit_call_record(&mcp_call_record(
            "",
            &server,
            requirement,
            attestation,
            outcome,
        ));
    };

    let access =
        match principal_decision(admin.as_ref(), &authed, persona.as_deref(), governance).await {
            Ok(access) => access,
            Err(error) => {
                attributed("policy_unavailable");
                return Err(error);
            }
        };
    let server_name = match resolve_call_server(&access, &server) {
        Ok(name) => name,
        Err(error) => {
            attributed(call_outcome(Some(&error)));
            return Err(mcp_call_failure(&error));
        }
    };

    let governed = match governed_registry(
        admin.as_ref(),
        vault.as_ref(),
        &authed,
        governance,
        MCP_ALLOWLIST_SURFACE_MCP_CALL,
        std::slice::from_ref(&server_name),
        &access,
    )
    .await
    {
        Ok(governed) => governed,
        Err(error) => {
            attributed("server_unreachable");
            return Err(error);
        }
    };
    spawn_observed_catalogue_submission(
        &admin,
        rate_limiter.redis(),
        authed.tenant(),
        authed.user(),
        governed.registry.observed_catalogues(),
    );
    let registry = &governed.registry;

    let policy_name = registry
        .find_tool(&body.tool)
        .and_then(|spec| spec.policy_name.clone())
        .unwrap_or_default();
    let record = |outcome: &'static str| {
        emit_call_record(&mcp_call_record(
            &policy_name,
            &server_name,
            requirement,
            attestation,
            outcome,
        ));
    };

    if let Err(error) = enforce_credential_outcome(&governed.credentials, &server_name)
        .and_then(|()| enforce_pending_authorisation(registry, &server_name))
        .and_then(|()| enforce_call_server_available(registry, &server_name, &body.tool))
        .and_then(|()| registry.authorise_call(&body.tool).map(|_| ()))
        .and_then(|()| enforce_gate(requirement, attestation))
    {
        record(call_outcome(Some(&error)));
        return Err(mcp_call_failure(&error));
    }

    let policy_tool = crate::tool_policy::GatewayTool {
        name: &body.tool,
        kind: crate::tool_policy::GatewayToolKind::Mcp,
        effect: registry.tool_effect(&body.tool),
    };
    if let Err(error) = crate::tool_policy_gate::authorise_direct_call(
        &admin,
        &authed,
        &policy_tool,
        &server_name,
        &scanned_arguments,
    )
    .await
    {
        record(tool_policy_outcome(&error));
        return Err(error);
    }

    let persona_rules =
        match persona_call::persona_rules_for_call(admin.as_ref(), &authed, persona.as_deref())
            .await
        {
            Ok(rules) => rules,
            Err(error) => {
                record("policy_unavailable");
                return Err(error);
            }
        };
    if let Some((error, outcome)) = persona_call::persona_call_refusal(
        &persona_rules,
        &body.tool,
        &scanned_arguments,
        persona_call::caller_asks_itself(&authed),
    ) {
        tracing::warn!(
            tool = %body.tool,
            outcome,
            "mcp tool call refused by the persona's permission rules"
        );
        record(outcome);
        return Err(error);
    }

    if let Err(error) = crate::web::tool_args::guard_tool_arguments(
        &admin,
        authed.tenant(),
        authed.user(),
        &scanned_arguments,
    )
    .await
    {
        record(crate::web::tool_args::refusal_outcome(&error));
        return Err(crate::web::tool_args::refusal_error(&error));
    }

    let generation = server_generation(registry, &access, &gate_policy, &server_name);
    let generation_stale = body
        .generation
        .as_deref()
        .is_some_and(|supplied| supplied != generation);

    let started_at = chrono::Utc::now();
    let started = std::time::Instant::now();
    let called = registry
        .call_tool_detailed(&body.tool, &scanned_arguments)
        .await;
    if let Some(target) = registry.capture_target(&body.tool) {
        spawn_capture(
            admin.clone(),
            authed.clone(),
            CaptureScanner::from_resolved(content_scanner.clone()),
            McpCallObservation {
                target,
                surface: McpCallSurface::Engine,
                started_at,
                duration: started.elapsed(),
                arguments: scanned_arguments.clone(),
                arguments_redacted: content_scanner.is_some(),
                outcome: called.clone(),
                request_id: crate::request_correlation::current_request_id(),
                session_id: None,
            },
        );
    }

    let outcome = match called {
        Ok(outcome) => outcome,
        Err(error) => {
            record(call_outcome(Some(&error)));
            return Err(mcp_call_failure(&error));
        }
    };

    record(call_outcome(None));

    Ok(crate::routes::house_reply::data(call_payload(
        &body.tool,
        &policy_name,
        outcome,
        &generation,
        generation_stale,
        attestation,
    )))
}

#[cfg(test)]
mod tests;
