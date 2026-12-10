use std::collections::{HashMap, HashSet};

use thiserror::Error;

use super::ResolvedMcpAccess;
use gateway_core::service_refusal::ServiceRefusal;

pub const MCP_TOOL_TIMEOUT_CODE: &str = "mcp_tool_timeout";

pub const MCP_TOOL_TIMEOUT: ServiceRefusal = ServiceRefusal::new(
    axum::http::StatusCode::GATEWAY_TIMEOUT,
    MCP_TOOL_TIMEOUT_CODE,
    "The MCP tool did not answer within the time its server allows.",
);

#[derive(Debug, Clone, PartialEq, Eq, Error)]
pub enum McpToolError {
    #[error("mcp authorization required")]
    AuthRequired,
    #[error("mcp tool denied")]
    Denied,
    #[error("mcp tool definition drift")]
    DriftBlocked,
    #[error("mcp interactive gate required")]
    GateRequired,
    #[error("mcp protocol revision not supported")]
    ProtocolUnsupported,
    #[error("mcp server requested interactive input")]
    InputRequired,
    #[error("mcp server unavailable")]
    Unavailable,
    #[error("mcp tool arguments are not a JSON object")]
    InvalidArguments,
    #[error("the MCP tool timed out before it answered")]
    Timeout,
    #[error("mcp tool call failed: {0}")]
    Failed(String),
}

impl McpToolError {
    #[must_use]
    pub const fn is_transport_level(&self) -> bool {
        matches!(
            self,
            Self::AuthRequired | Self::Denied | Self::DriftBlocked | Self::GateRequired
        )
    }

    #[must_use]
    pub const fn governance_code(&self) -> &'static str {
        match self {
            Self::AuthRequired => "mcp_authorization_required",
            Self::Denied => "mcp_tool_denied",
            Self::DriftBlocked => "mcp_definition_drift",
            Self::GateRequired => "mcp_gate_required",
            Self::ProtocolUnsupported => "mcp_protocol_unsupported",
            Self::InputRequired => "mcp_input_required",
            Self::Unavailable => "mcp_server_unavailable",
            Self::InvalidArguments => "invalid_request",
            Self::Timeout => MCP_TOOL_TIMEOUT_CODE,
            Self::Failed(_) => "mcp_tool_failed",
        }
    }

    #[must_use]
    pub fn to_gateway_error(&self) -> Option<crate::error::GatewayError> {
        match self {
            Self::AuthRequired => Some(crate::error::GatewayError::McpAuthorizationRequired),
            Self::Denied => Some(crate::error::GatewayError::Forbidden(
                crate::error::ForbiddenReason::McpToolDenied,
            )),
            Self::DriftBlocked => Some(crate::error::GatewayError::Forbidden(
                crate::error::ForbiddenReason::McpDefinitionDrift,
            )),
            Self::GateRequired => Some(crate::error::GatewayError::Forbidden(
                crate::error::ForbiddenReason::McpGateRequired,
            )),
            Self::InvalidArguments => Some(crate::error::GatewayError::BadRequest(
                crate::error::BadRequestInfo::with_param(
                    "tool arguments must be a JSON object",
                    "arguments",
                ),
            )),
            Self::Timeout => Some(crate::error::GatewayError::Refused(MCP_TOOL_TIMEOUT)),
            Self::ProtocolUnsupported
            | Self::InputRequired
            | Self::Unavailable
            | Self::Failed(_) => None,
        }
    }

    #[must_use]
    pub fn from_anyhow(error: &anyhow::Error) -> Option<Self> {
        error.downcast_ref::<Self>().cloned()
    }
}

#[derive(Debug, Clone, Default)]
pub struct McpAllowSnapshot {
    allowed: HashSet<String>,
    destructive: HashSet<String>,
    non_destructive: HashSet<String>,
    read_only: HashSet<String>,
    forced: HashSet<String>,
    approved_hashes: HashMap<String, String>,
    unavailable_reasons: HashMap<String, McpUnavailableReason>,
    policy_version: String,
}

impl McpAllowSnapshot {
    #[must_use]
    pub fn from_decision(decided_allowed: &[String], access: &ResolvedMcpAccess) -> Self {
        let allowed: HashSet<String> = decided_allowed.iter().cloned().collect();
        let approved_hashes = access
            .allowed_tools
            .iter()
            .filter(|tool| allowed.contains(&tool.wire_name))
            .map(|tool| (tool.wire_name.clone(), tool.definition_hash.clone()))
            .collect();
        let destructive = access
            .allowed_tools
            .iter()
            .filter(|tool| allowed.contains(&tool.wire_name))
            .filter(|tool| tool.severity == ellmgate_gateway_api::mcp::McpToolSeverity::Destructive)
            .map(|tool| tool.wire_name.clone())
            .collect();
        let non_destructive = access
            .allowed_tools
            .iter()
            .filter(|tool| allowed.contains(&tool.wire_name))
            .filter(|tool| {
                matches!(
                    tool.severity,
                    ellmgate_gateway_api::mcp::McpToolSeverity::Read
                        | ellmgate_gateway_api::mcp::McpToolSeverity::Unknown
                )
            })
            .map(|tool| tool.wire_name.clone())
            .collect();
        let with_severity = |severity: ellmgate_gateway_api::mcp::McpToolSeverity| {
            access
                .allowed_tools
                .iter()
                .filter(|tool| allowed.contains(&tool.wire_name))
                .filter(|tool| tool.severity == severity)
                .map(|tool| tool.wire_name.clone())
                .collect::<HashSet<String>>()
        };
        let read_only = with_severity(ellmgate_gateway_api::mcp::McpToolSeverity::Read);
        let forced = with_severity(ellmgate_gateway_api::mcp::McpToolSeverity::Forced);
        let unavailable_reasons = access
            .servers
            .iter()
            .filter(|server| !server.mcp_server_id.is_empty())
            .filter_map(|server| {
                let reason = server.unavailable_reason?;
                Some((server.mcp_server_id.clone(), reason))
            })
            .collect();
        Self {
            allowed,
            destructive,
            non_destructive,
            read_only,
            forced,
            approved_hashes,
            unavailable_reasons,
            policy_version: access.policy_version.clone(),
        }
    }

    #[must_use]
    pub fn policy_version(&self) -> &str {
        &self.policy_version
    }

    #[must_use]
    pub fn is_destructive(&self, policy_name: &str) -> bool {
        self.destructive.contains(policy_name)
    }

    #[must_use]
    pub fn is_read_only(&self, policy_name: &str) -> bool {
        self.read_only.contains(policy_name)
    }

    #[must_use]
    pub fn is_forced(&self, policy_name: &str) -> bool {
        self.forced.contains(policy_name)
    }

    #[must_use]
    pub fn is_known_non_destructive(&self, policy_name: &str) -> bool {
        self.non_destructive.contains(policy_name)
    }

    #[must_use]
    pub fn unavailable_reason(&self, mcp_server_id: &str) -> Option<McpUnavailableReason> {
        self.unavailable_reasons.get(mcp_server_id).copied()
    }

    #[must_use]
    pub fn verdict(&self, policy_name: &str, definition_hash: &str) -> McpAllowVerdict {
        if !self.allowed.contains(policy_name) {
            return McpAllowVerdict::Denied;
        }
        match self.approved_hashes.get(policy_name) {
            Some(approved) if approved.is_empty() => McpAllowVerdict::Allowed,
            Some(approved) if approved == definition_hash => McpAllowVerdict::Allowed,
            Some(_) => McpAllowVerdict::Drifted,
            None => McpAllowVerdict::Denied,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum McpAllowVerdict {
    Allowed,
    Denied,
    Drifted,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct McpNarrowingReport {
    pub offered: usize,
    pub retained: usize,
    pub denied: usize,
    pub drifted: usize,
    pub unmapped: usize,
}

pub use gateway_core::mcp::{MCP_REASON_USER_AUTHORIZATION_REQUIRED, McpUnavailableReason};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct McpUnavailableServer {
    pub server_name: String,
    pub credential_mode: String,
    pub reason: McpUnavailableReason,
}
