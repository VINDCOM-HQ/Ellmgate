use serde::{Deserialize, Serialize};

use crate::common::List;
use crate::timestamp::Timestamp;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerSummary {
    pub server_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_count: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gate_requirement: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServerProblem {
    pub server_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_count: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gate_requirement: Option<String>,
    pub code: McpServerProblemCode,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum McpServerProblemCode {
    McpServerUnavailable,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum McpServerState {
    Connected(McpServerSummary),
    Disabled(McpServerSummary),
    Failed(McpServerProblem),
    NeedsAuthorization(McpServerSummary),
    NeedsClientRegistration(McpServerProblem),
    CredentialError(McpServerProblem),
}

impl McpServerState {
    pub fn server_name(&self) -> &str {
        match self {
            Self::Connected(state) | Self::Disabled(state) | Self::NeedsAuthorization(state) => {
                &state.server_name
            }
            Self::Failed(state)
            | Self::NeedsClientRegistration(state)
            | Self::CredentialError(state) => &state.server_name,
        }
    }
}

pub type McpServerList = List<McpServerState>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum McpCredentialMode {
    None,
    TenantShared,
    PerUserOauth,
    Ema,
    IdentityForward,
}

impl McpCredentialMode {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::TenantShared => "tenant_shared",
            Self::PerUserOauth => "per_user_oauth",
            Self::Ema => "ema",
            Self::IdentityForward => "identity_forward",
        }
    }

    #[must_use]
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "none" => Some(Self::None),
            "tenant_shared" => Some(Self::TenantShared),
            "per_user_oauth" => Some(Self::PerUserOauth),
            "ema" => Some(Self::Ema),
            "identity_forward" => Some(Self::IdentityForward),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum McpUnavailableReason {
    UserAuthorizationRequired,
    CredentialUnavailable,
    ServerMisconfigured,
    ServerUnreachable,
    ExcludedByGovernance,
}

impl McpUnavailableReason {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::UserAuthorizationRequired => "user_authorization_required",
            Self::CredentialUnavailable => "credential_unavailable",
            Self::ServerMisconfigured => "server_misconfigured",
            Self::ServerUnreachable => "server_unreachable",
            Self::ExcludedByGovernance => "excluded_by_governance",
        }
    }

    #[must_use]
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "user_authorization_required" => Some(Self::UserAuthorizationRequired),
            "credential_unavailable" => Some(Self::CredentialUnavailable),
            "server_misconfigured" => Some(Self::ServerMisconfigured),
            "server_unreachable" => Some(Self::ServerUnreachable),
            "excluded_by_governance" => Some(Self::ExcludedByGovernance),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum McpGovernanceMode {
    Observe,
    Enforce,
}

impl McpGovernanceMode {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Observe => "observe",
            Self::Enforce => "enforce",
        }
    }

    #[must_use]
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "observe" => Some(Self::Observe),
            "enforce" => Some(Self::Enforce),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpPendingAuthorization {
    pub server_name: String,
    pub credential_mode: McpCredentialMode,
    pub reason: McpUnavailableReason,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct McpInventoryTool {
    pub wire_name: String,
    pub server_name: String,
    pub severity: McpToolSeverity,
    pub gate_requirement: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum McpToolSeverity {
    Read,
    Unknown,
    Destructive,
    Forced,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum McpInventoryProblem {
    SignInRequired,
    AccessRefused,
    PersonaUnavailable,
    GatewayUnavailable,
}

impl McpInventoryProblem {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::SignInRequired => "sign_in_required",
            Self::AccessRefused => "access_refused",
            Self::PersonaUnavailable => "persona_unavailable",
            Self::GatewayUnavailable => "gateway_unavailable",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpInventory {
    pub generation: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub policy_version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub governance_mode: Option<McpGovernanceMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub issued_at: Option<Timestamp>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_age_seconds: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub age_ms: Option<u64>,
    pub stale: bool,
    pub loaded: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refresh_problem: Option<McpInventoryProblem>,
    pub servers: Vec<McpServerState>,
    pub tools: Vec<McpInventoryTool>,
    pub servers_pending_authorization: Vec<McpPendingAuthorization>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpResourceInfo {
    pub name: String,
    pub uri: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media_type: Option<String>,
    pub server_name: String,
}

pub type McpResourceList = List<McpResourceInfo>;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpAuthorizationStarted {
    pub flow_id: String,
    pub server_name: String,
    pub launch_url: String,
    pub expires_at: Timestamp,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum McpAuthorizationState {
    Initiated,
    Launched,
    Completed,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpAuthorizationStatus {
    pub flow_id: String,
    pub server_name: String,
    pub status: McpAuthorizationState,
}
