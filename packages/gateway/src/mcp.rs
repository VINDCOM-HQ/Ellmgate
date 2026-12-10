pub mod capture;
mod governance;
mod json_rpc;
mod transport;
mod wire;

use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use anyhow::Context;
use reqwest::Client;
use secrecy::{ExposeSecret, SecretString};
use serde_json::Value;
use tracing::warn;

use crate::mcp_protocol::{
    MCP_PROTOCOL_VERSION_2025_11_25, XMcpHeaderBinding, mirror_header_values,
};
use crate::providers::{ToolDefinition, ToolFunction};
pub use gateway_core::mcp::ResolvedMcpAccess;
use transport::{
    McpCall, McpServerSession, connect_and_list_tools, mcp_request_with_mirrored_headers,
    observed_catalogue_for,
};

pub use governance::{
    MCP_REASON_USER_AUTHORIZATION_REQUIRED, MCP_TOOL_TIMEOUT, MCP_TOOL_TIMEOUT_CODE,
    McpAllowSnapshot, McpAllowVerdict, McpNarrowingReport, McpToolError, McpUnavailableReason,
    McpUnavailableServer,
};

pub const MCP_PROTOCOL_VERSION: &str = MCP_PROTOCOL_VERSION_2025_11_25;
const MCP_CLIENT_NAME: &str = "ellmgate-gateway";
const MCP_CLIENT_VERSION: &str = "0.1.0";
const MCP_CLIENT_BACKSTOP_TIMEOUT: Duration =
    Duration::from_millis(gateway_core::mcp::MCP_MAX_TIMEOUT_MS);
pub(crate) const MAX_MCP_SERVERS: usize = 25;
const MAX_MCP_TOOLS: usize = 64;
const MAX_MCP_RESPONSE_BYTES: usize = 1024 * 1024;

const MAX_AGENTIC_STEPS: u32 = 12;
const MCP_INITIALIZE_REQUEST_ID: u64 = 1;
const MCP_DISCOVER_REQUEST_ID: u64 = 3;
const MCP_FIRST_DYNAMIC_REQUEST_ID: u64 = 100;

pub use gateway_core::mcp::ResolvedMcpServer;

const UNAVAILABLE_NOTICE_PREFIX: &str =
    "MCP integrations requested for this turn but not available:";
const UNAVAILABLE_NOTICE_SUFFIX: &str =
    "Do not claim to have used them or to have seen their data. Say what is needed instead.";

const AUTHORIZATION_HEADER: &str = "authorization";

#[derive(Default)]
pub struct McpPrincipalCredentials {
    authorization_by_server: HashMap<String, SecretString>,
}

impl McpPrincipalCredentials {
    #[must_use]
    pub fn none() -> Self {
        Self::default()
    }

    #[must_use]
    pub fn from_entries(entries: Vec<(String, SecretString)>) -> Self {
        Self {
            authorization_by_server: entries.into_iter().collect(),
        }
    }

    #[must_use]
    pub fn authorization_for(&self, server_name: &str) -> Option<&SecretString> {
        self.authorization_by_server.get(server_name)
    }

    #[must_use]
    pub fn len(&self) -> usize {
        self.authorization_by_server.len()
    }

    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.authorization_by_server.is_empty()
    }
}

impl std::fmt::Debug for McpPrincipalCredentials {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let mut servers: Vec<&str> = self
            .authorization_by_server
            .keys()
            .map(String::as_str)
            .collect();
        servers.sort_unstable();
        write!(
            f,
            "<redacted {} per-user credential(s) for {:?}>",
            servers.len(),
            servers
        )
    }
}

fn unavailable_row(
    server: &ResolvedMcpServer,
    reason: McpUnavailableReason,
) -> McpUnavailableServer {
    McpUnavailableServer {
        server_name: server.name.clone(),
        credential_mode: server.credential_mode.clone().unwrap_or_default(),
        reason,
    }
}

fn discovery_failure_reason(
    server: &ResolvedMcpServer,
    error: &anyhow::Error,
) -> McpUnavailableReason {
    if matches!(
        McpToolError::from_anyhow(error),
        Some(McpToolError::AuthRequired)
    ) {
        if server.credential_mode_kind().is_per_principal() {
            McpUnavailableReason::CredentialUnavailable
        } else {
            McpUnavailableReason::ServerMisconfigured
        }
    } else {
        McpUnavailableReason::ServerUnreachable
    }
}

fn per_principal_headers(
    configured: &HashMap<String, String>,
    authorization: &SecretString,
) -> HashMap<String, String> {
    let mut headers: HashMap<String, String> = configured
        .iter()
        .filter(|(key, _)| !key.eq_ignore_ascii_case(AUTHORIZATION_HEADER))
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect();
    headers.insert(
        AUTHORIZATION_HEADER.to_string(),
        authorization.expose_secret().to_string(),
    );
    headers
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct McpToolCallOutcome {
    pub text: String,
    pub is_error: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct McpCaptureTarget {
    pub mcp_server_id: String,
    pub tool_name: String,
    pub wire_name: String,
}

#[derive(Debug, Clone)]
pub struct McpToolSpec {
    pub wire_name: String,
    pub policy_name: Option<String>,
    pub server_name: String,
    pub tool_name: String,
    pub description: Option<String>,
    pub parameters: Value,
    pub definition_hash: String,
    pub header_bindings: Vec<XMcpHeaderBinding>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct McpObservedCatalogue {
    pub server_name: String,
    pub mcp_server_id: String,
    pub credential_mode: String,
    pub protocol_version: String,
    pub server_info: Option<Value>,
    pub instructions: Option<String>,
    pub capabilities: Option<Value>,
    pub tools: Vec<Value>,
}

#[derive(Debug)]
pub struct McpRegistry {
    servers: Vec<ResolvedMcpServer>,
    tools: Vec<McpToolSpec>,
    sessions: HashMap<String, McpServerSession>,
    client: Client,
    next_request_id: AtomicU64,
    enforcement: Option<McpEnforcement>,
    unavailable: Vec<McpUnavailableServer>,
    observed_catalogues: Vec<McpObservedCatalogue>,
}

#[derive(Debug, Clone)]
pub enum McpEnforcement {
    Enforce(McpAllowSnapshot),
    Observe(McpAllowSnapshot),
}

impl McpEnforcement {
    #[must_use]
    pub const fn snapshot(&self) -> &McpAllowSnapshot {
        match self {
            Self::Enforce(snapshot) | Self::Observe(snapshot) => snapshot,
        }
    }

    #[must_use]
    pub const fn blocks(&self) -> bool {
        matches!(self, Self::Enforce(_))
    }
}

impl McpRegistry {
    pub fn empty() -> Self {
        Self {
            servers: Vec::new(),
            tools: Vec::new(),
            sessions: HashMap::new(),
            client: crate::outbound::shared_client(),
            next_request_id: AtomicU64::new(MCP_FIRST_DYNAMIC_REQUEST_ID),
            enforcement: None,
            unavailable: Vec::new(),
            observed_catalogues: Vec::new(),
        }
    }

    pub async fn from_resolved(servers: Vec<ResolvedMcpServer>) -> anyhow::Result<Self> {
        Self::from_resolved_for_principal(servers, &McpPrincipalCredentials::none()).await
    }

    pub async fn from_resolved_for_principal(
        servers: Vec<ResolvedMcpServer>,
        credentials: &McpPrincipalCredentials,
    ) -> anyhow::Result<Self> {
        let client = crate::outbound::client_builder()
            .timeout(MCP_CLIENT_BACKSTOP_TIMEOUT)
            .build()
            .context("mcp http client")?;
        let mut tools = Vec::new();
        let mut sessions = HashMap::new();
        let mut unavailable: Vec<McpUnavailableServer> = Vec::new();
        let mut attempted: Vec<ResolvedMcpServer> = Vec::new();
        let mut observed_catalogues: Vec<McpObservedCatalogue> = Vec::new();

        for server in servers.into_iter().take(MAX_MCP_SERVERS) {
            let server = if server.credential_mode_kind().is_per_principal() {
                let Some(authorization) = credentials.authorization_for(&server.name) else {
                    unavailable.push(McpUnavailableServer {
                        server_name: server.name.clone(),
                        credential_mode: server
                            .credential_mode
                            .clone()
                            .unwrap_or_else(|| "unrecognised".to_string()),
                        reason: McpUnavailableReason::UserAuthorizationRequired,
                    });
                    continue;
                };
                ResolvedMcpServer {
                    headers: per_principal_headers(&server.headers, authorization),
                    ..server
                }
            } else {
                server
            };

            if server.server_type == "local" {
                warn!(
                    server = %server.name,
                    "mcp local servers are not supported in gateway mode"
                );
                unavailable.push(unavailable_row(
                    &server,
                    McpUnavailableReason::ServerMisconfigured,
                ));
                attempted.push(server);
                continue;
            }
            let Some(url) = server
                .url
                .as_deref()
                .filter(|u| !u.trim().is_empty())
                .map(str::to_string)
            else {
                warn!(server = %server.name, "mcp remote server has no url");
                unavailable.push(unavailable_row(
                    &server,
                    McpUnavailableReason::ServerMisconfigured,
                ));
                attempted.push(server);
                continue;
            };
            let policy_slug = server.policy_slug();
            let discovery = connect_and_list_tools(
                &client,
                &server.name,
                policy_slug.as_deref(),
                &url,
                &server.headers,
            );
            match tokio::time::timeout(server.connect_timeout(), discovery)
                .await
                .unwrap_or_else(|_| Err(anyhow::anyhow!("mcp discovery timed out")))
            {
                Ok(mut listed) => {
                    if let Some(catalogue) = observed_catalogue_for(&server, &listed) {
                        observed_catalogues.push(catalogue);
                    }
                    sessions.insert(server.name.clone(), listed.session);
                    if tools.len() + listed.specs.len() > MAX_MCP_TOOLS {
                        listed
                            .specs
                            .truncate(MAX_MCP_TOOLS.saturating_sub(tools.len()));
                    }
                    tools.append(&mut listed.specs);
                }
                Err(e) => {
                    let reason = discovery_failure_reason(&server, &e);
                    unavailable.push(unavailable_row(&server, reason));
                    warn!(
                        server = %server.name,
                        reason = reason.as_wire(),
                        error = %e,
                        "mcp tools/list failed"
                    );
                }
            }
            attempted.push(server);
        }

        Ok(Self {
            servers: attempted,
            tools,
            sessions,
            client,
            next_request_id: AtomicU64::new(MCP_FIRST_DYNAMIC_REQUEST_ID),
            enforcement: None,
            unavailable,
            observed_catalogues,
        })
    }

    #[must_use]
    pub fn observed_catalogues(&self) -> &[McpObservedCatalogue] {
        &self.observed_catalogues
    }

    pub fn retain_allowed(&mut self, enforcement: McpEnforcement) -> McpNarrowingReport {
        let mut report = McpNarrowingReport {
            offered: self.tools.len(),
            ..McpNarrowingReport::default()
        };
        for tool in &self.tools {
            match tool_verdict(enforcement.snapshot(), tool) {
                None => report.unmapped += 1,
                Some(McpAllowVerdict::Allowed) => report.retained += 1,
                Some(McpAllowVerdict::Denied) => report.denied += 1,
                Some(McpAllowVerdict::Drifted) => report.drifted += 1,
            }
        }
        self.enforcement = Some(enforcement);
        report
    }

    fn allowed_tools(&self) -> impl Iterator<Item = &McpToolSpec> {
        let enforcement = self.enforcement.as_ref();
        self.tools.iter().filter(move |tool| match enforcement {
            None => false,
            Some(active) if !active.blocks() => true,
            Some(active) => tool_verdict(active.snapshot(), tool)
                .is_some_and(|verdict| matches!(verdict, McpAllowVerdict::Allowed)),
        })
    }

    pub fn allowed_server_names(&self) -> Vec<String> {
        let mut names: Vec<String> = Vec::new();
        for tool in self.allowed_tools() {
            if !names.iter().any(|existing| existing == &tool.server_name) {
                names.push(tool.server_name.clone());
            }
        }
        names
    }

    pub fn offered_policy_names(&self) -> Vec<String> {
        self.tools
            .iter()
            .filter_map(|tool| tool.policy_name.clone())
            .collect()
    }

    #[must_use]
    pub fn with_unavailable(self, extra: Vec<McpUnavailableServer>) -> Self {
        let mut unavailable = self.unavailable;
        for row in extra {
            if unavailable
                .iter()
                .any(|existing| existing.server_name == row.server_name)
            {
                continue;
            }
            unavailable.push(row);
        }
        Self {
            unavailable,
            ..self
        }
    }

    pub fn unavailable_servers(&self) -> Vec<McpUnavailableServer> {
        let mut rows = self.unavailable.clone();
        let Some(enforcement) = self.enforcement.as_ref() else {
            return rows;
        };
        let allowed = self.allowed_server_names();
        for server in &self.servers {
            if allowed.iter().any(|name| name == &server.name) {
                continue;
            }
            if rows.iter().any(|row| row.server_name == server.name) {
                continue;
            }
            let reason = server
                .mcp_server_id
                .as_deref()
                .and_then(|id| enforcement.snapshot().unavailable_reason(id))
                .unwrap_or(McpUnavailableReason::ExcludedByGovernance);
            rows.push(unavailable_row(server, reason));
        }
        rows
    }

    pub fn servers_pending_user_authorisation(&self) -> Vec<&McpUnavailableServer> {
        self.unavailable
            .iter()
            .filter(|row| row.reason.is_user_authorisation())
            .collect()
    }

    pub fn unavailable_notice(&self) -> Option<String> {
        let rows = self.unavailable_servers();
        if rows.is_empty() {
            return None;
        }
        let listed: Vec<String> = rows
            .iter()
            .map(|row| format!("{} ({})", row.server_name, row.reason.model_hint()))
            .collect();
        Some(format!(
            "{UNAVAILABLE_NOTICE_PREFIX} {}. {UNAVAILABLE_NOTICE_SUFFIX}",
            listed.join(", ")
        ))
    }

    pub fn allowed_tool_specs(&self) -> Vec<&McpToolSpec> {
        self.allowed_tools().collect()
    }

    #[must_use]
    pub fn destructive_wire_names(&self) -> Vec<String> {
        let Some(enforcement) = self.enforcement.as_ref() else {
            return Vec::new();
        };
        self.allowed_tools()
            .filter(|tool| {
                tool.policy_name
                    .as_deref()
                    .is_some_and(|policy| enforcement.snapshot().is_destructive(policy))
            })
            .map(|tool| tool.wire_name.clone())
            .collect()
    }

    #[must_use]
    pub fn offers_session_approval(&self, wire_name: &str) -> bool {
        let Some(enforcement) = self.enforcement.as_ref() else {
            return false;
        };
        self.allowed_tools()
            .find(|tool| tool.wire_name == wire_name)
            .and_then(|tool| tool.policy_name.as_deref())
            .is_some_and(|policy| enforcement.snapshot().is_known_non_destructive(policy))
    }

    #[must_use]
    pub(crate) fn tool_effect(&self, wire_name: &str) -> crate::tool_policy::ToolEffect {
        use crate::tool_policy::ToolEffect;
        let Some(enforcement) = self.enforcement.as_ref() else {
            return ToolEffect::Unknown;
        };
        let Some(policy) = self
            .allowed_tools()
            .find(|tool| tool.wire_name == wire_name)
            .and_then(|tool| tool.policy_name.as_deref())
        else {
            return ToolEffect::Unknown;
        };
        let snapshot = enforcement.snapshot();
        if snapshot.is_forced(policy) {
            ToolEffect::Forced
        } else if snapshot.is_destructive(policy) {
            ToolEffect::Change
        } else if snapshot.is_read_only(policy) {
            ToolEffect::Read
        } else {
            ToolEffect::Unknown
        }
    }

    pub fn policy_version(&self) -> Option<&str> {
        self.enforcement
            .as_ref()
            .map(|active| active.snapshot().policy_version())
    }

    pub fn is_empty(&self) -> bool {
        self.allowed_tools().next().is_none()
    }

    pub fn tool_definitions(&self) -> Vec<ToolDefinition> {
        self.allowed_tools()
            .map(|t| ToolDefinition {
                r#type: "function".to_string(),
                function: ToolFunction {
                    name: t.wire_name.clone(),
                    description: t.description.clone(),
                    parameters: t.parameters.clone(),
                },
            })
            .collect()
    }

    #[must_use]
    pub fn capture_target(&self, wire_name: &str) -> Option<McpCaptureTarget> {
        let spec = self.find_tool(wire_name)?;
        let server = self
            .servers
            .iter()
            .find(|candidate| candidate.name == spec.server_name)
            .filter(|candidate| candidate.capture_payloads)?;
        let mcp_server_id = server
            .mcp_server_id
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())?;
        Some(McpCaptureTarget {
            mcp_server_id: mcp_server_id.to_string(),
            tool_name: spec.tool_name.clone(),
            wire_name: spec.wire_name.clone(),
        })
    }

    pub fn find_tool(&self, wire_name: &str) -> Option<&McpToolSpec> {
        self.tools.iter().find(|t| t.wire_name == wire_name)
    }

    pub fn authorise_call(&self, wire_name: &str) -> Result<&McpToolSpec, McpToolError> {
        let spec = self.find_tool(wire_name).ok_or(McpToolError::Denied)?;
        let enforcement = self.enforcement.as_ref().ok_or(McpToolError::Denied)?;
        let verdict = tool_verdict(enforcement.snapshot(), spec);
        if !enforcement.blocks() {
            if !matches!(verdict, Some(McpAllowVerdict::Allowed)) {
                warn!(
                    tool = %spec.wire_name,
                    "mcp governance observe: tool call would have been denied"
                );
            }
            return Ok(spec);
        }
        match verdict {
            Some(McpAllowVerdict::Allowed) => Ok(spec),
            Some(McpAllowVerdict::Drifted) => Err(McpToolError::DriftBlocked),
            Some(McpAllowVerdict::Denied) | None => Err(McpToolError::Denied),
        }
    }

    pub async fn call_tool(
        &self,
        wire_name: &str,
        arguments: &str,
    ) -> Result<String, McpToolError> {
        self.call_tool_detailed(wire_name, arguments)
            .await
            .map(|outcome| outcome.text)
    }

    pub async fn call_tool_detailed(
        &self,
        wire_name: &str,
        arguments: &str,
    ) -> Result<McpToolCallOutcome, McpToolError> {
        let spec = self.authorise_call(wire_name)?;
        let server = self
            .servers
            .iter()
            .find(|s| s.name == spec.server_name)
            .ok_or(McpToolError::Unavailable)?;
        let session = self
            .sessions
            .get(&spec.server_name)
            .ok_or(McpToolError::Unavailable)?;
        let url = server
            .url
            .as_deref()
            .filter(|u| !u.trim().is_empty())
            .ok_or(McpToolError::Unavailable)?;
        let args = wire::tool_arguments(arguments)?;
        let request_id = self.next_request_id.fetch_add(1, Ordering::Relaxed);
        let mirrored = if session.is_modern() {
            mirror_header_values(&spec.header_bindings, &args)
        } else {
            Vec::new()
        };
        let call = mcp_request_with_mirrored_headers(
            &self.client,
            url,
            &server.headers,
            Some(session),
            McpCall {
                method: wire::McpMethod::ToolsCall(wire::CallToolParams {
                    name: &spec.tool_name,
                    arguments: &args,
                }),
                id: request_id,
                mirrored: &mirrored,
            },
        );
        let result = tokio::time::timeout(server.tool_call_timeout(), call)
            .await
            .map_err(|_| McpToolError::Timeout)?
            .map_err(classify_mcp_transport_error)?;
        Ok(McpToolCallOutcome {
            text: format_tool_result(&result),
            is_error: result
                .get("isError")
                .and_then(Value::as_bool)
                .unwrap_or(false),
        })
    }
}

fn tool_verdict(snapshot: &McpAllowSnapshot, tool: &McpToolSpec) -> Option<McpAllowVerdict> {
    let policy_name = tool.policy_name.as_deref()?;
    Some(snapshot.verdict(policy_name, &tool.definition_hash))
}

fn classify_mcp_transport_error(error: anyhow::Error) -> McpToolError {
    if let Some(typed) = error.downcast_ref::<McpToolError>() {
        return typed.clone();
    }
    if error
        .chain()
        .filter_map(|cause| cause.downcast_ref::<reqwest::Error>())
        .any(reqwest::Error::is_timeout)
    {
        return McpToolError::Timeout;
    }
    McpToolError::Failed(error.to_string())
}

pub fn max_agentic_steps() -> u32 {
    MAX_AGENTIC_STEPS
}

fn sanitize_token(input: &str) -> String {
    input
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect()
}

#[must_use]
pub fn destructive_wire_names_in(access: &ResolvedMcpAccess) -> Vec<String> {
    access
        .allowed_tools
        .iter()
        .filter(|tool| tool.severity == ellmgate_gateway_api::mcp::McpToolSeverity::Destructive)
        .filter_map(|tool| {
            let server = access
                .servers
                .iter()
                .find(|server| server.mcp_server_id == tool.mcp_server_id)?;
            (!server.name.trim().is_empty() && !tool.tool_name.is_empty())
                .then(|| wire_tool_name(&server.name, &tool.tool_name))
        })
        .collect()
}

fn wire_tool_name(server_name: &str, tool_name: &str) -> String {
    format!(
        "{}_{}",
        sanitize_token(server_name),
        sanitize_token(tool_name)
    )
}

fn format_tool_result(result: &Value) -> String {
    if let Some(content) = result.get("content").and_then(|v| v.as_array()) {
        let mut parts = Vec::new();
        for item in content {
            if let Some(text) = item.get("text").and_then(|v| v.as_str()) {
                parts.push(text.to_string());
            } else {
                parts.push(item.to_string());
            }
        }
        if !parts.is_empty() {
            return parts.join("\n");
        }
    }
    result.to_string()
}

fn truncate(s: &str, max: usize) -> String {
    if s.len() <= max {
        return s.to_string();
    }
    let mut end = max;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}…", &s[..end])
}

pub type SharedMcpRegistry = Arc<McpRegistry>;

pub fn ensure_mcp_governance_startup() -> anyhow::Result<&'static str> {
    match crate::routes::chat::mcp_allowlists::mcp_governance_mode_from_env(chrono::Utc::now()) {
        Ok(mode) => Ok(mode.as_str()),
        Err(error) => anyhow::bail!("{}", error.operator_message()),
    }
}

#[cfg(test)]
mod availability_tests;
#[cfg(test)]
mod call_settings_tests;
#[cfg(test)]
mod governance_tests;
#[cfg(test)]
mod tests;

#[cfg(test)]
impl McpRegistry {
    pub(crate) fn for_test(tools: Vec<McpToolSpec>) -> Self {
        Self::for_test_with_servers(Vec::new(), tools, Vec::new())
    }

    pub(crate) fn for_test_with_servers(
        servers: Vec<ResolvedMcpServer>,
        tools: Vec<McpToolSpec>,
        unavailable: Vec<McpUnavailableServer>,
    ) -> Self {
        Self {
            servers,
            tools,
            sessions: HashMap::new(),
            client: Client::new(),
            next_request_id: AtomicU64::new(MCP_FIRST_DYNAMIC_REQUEST_ID),
            enforcement: None,
            unavailable,
            observed_catalogues: Vec::new(),
        }
    }
}
