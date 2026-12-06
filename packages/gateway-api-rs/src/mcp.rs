use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use uuid::Uuid;

use crate::common::Instant;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct McpInventoryQuery {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub servers: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub persona: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct McpInventoryFunction {
    pub name: String,
    pub description: Option<String>,
    pub parameters: Map<String, Value>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum McpToolSeverity {
    Read,
    #[default]
    Unknown,
    Destructive,
    Forced,
}

impl McpToolSeverity {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Read => "read",
            Self::Unknown => "unknown",
            Self::Destructive => "destructive",
            Self::Forced => "forced",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum McpGateRequirementValue {
    None,
    HumanGate,
}

impl McpGateRequirementValue {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::HumanGate => "human_gate",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct McpInventoryTool {
    pub wire_name: String,
    pub policy_name: String,
    pub server_name: String,
    pub severity: McpToolSeverity,
    pub definition_hash: String,
    pub gate_requirement: McpGateRequirementValue,
    pub function: McpInventoryFunction,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct McpInventoryServer {
    pub server_name: String,
    pub gate_requirement: McpGateRequirementValue,
    pub tool_count: u64,
    pub generation: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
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
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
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
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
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
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct McpPendingServer {
    pub server_name: String,
    pub credential_mode: McpCredentialMode,
    pub reason: McpUnavailableReason,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct McpInventoryPayload {
    pub generation: String,
    pub policy_version: String,
    pub governance_mode: McpGovernanceMode,
    pub servers: Vec<McpInventoryServer>,
    pub tools: Vec<McpInventoryTool>,
    pub servers_pending_authorization: Vec<McpPendingServer>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct McpToolCallRequest {
    pub tool: String,
    #[serde(default)]
    pub arguments: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub generation: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gate: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub persona: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct McpCallPayload {
    pub tool: String,
    pub policy_name: String,
    pub result: String,
    pub is_error: bool,
    pub generation: String,
    pub generation_stale: bool,
    pub gate: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum McpCredentialState {
    Active,
    ReauthenticationRequired,
    Revoked,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum McpAudienceBinding {
    ProviderAsserted,
    GatewayOnly,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum McpTokenType {
    Bearer,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct McpCredentialStatus {
    pub mcp_server_id: String,
    pub purpose: String,
    pub audience: String,
    pub issuer: Option<String>,
    pub audience_binding: McpAudienceBinding,
    pub state: McpCredentialState,
    pub token_type: McpTokenType,
    pub scope: Option<String>,
    pub access_token_expires_at: Option<Instant>,
    pub refreshable: bool,
    pub rotation_generation: i64,
    pub connected_at: Instant,
    pub updated_at: Instant,
    pub revoked_at: Option<Instant>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct BeginAuthorizationResult {
    pub authorization_id: Uuid,
    pub server: String,
    pub launch_url: String,
    pub expires_at: Instant,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum AuthorizationStatus {
    Initiated,
    Launched,
    Completed,
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct AuthorizationStatusPayload {
    pub authorization_id: Uuid,
    pub status: AuthorizationStatus,
}
