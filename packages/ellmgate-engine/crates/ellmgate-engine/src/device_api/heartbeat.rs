use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

pub(crate) const HEARTBEAT_PATH: &str = "/api/v1/device/heartbeats";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum BlockedReason {
    AccountSuspended,
    RegistrationRevoked,
    LicenseNotActivated,
    QuotaExceeded,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum AgentType {
    Tui,
    Desktop,
    Vscode,
    Webui,
}

impl AgentType {
    pub(crate) fn from_name(name: &str) -> Option<Self> {
        match name {
            "tui" => Some(Self::Tui),
            "desktop" => Some(Self::Desktop),
            "vscode" => Some(Self::Vscode),
            "webui" => Some(Self::Webui),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ConfigStatus {
    ConfigFormatUnsupported,
    EngineUpdateRequired,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct PresentedDevice {
    pub id: String,
    pub secret: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct HeartbeatRequest {
    pub hostname: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub machine_upn: Option<String>,
    pub agent_type: AgentType,
    pub agent_version: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub engine_version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub config_status: Option<ConfigStatus>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub config_contract: Option<u32>,
    pub session_count: u64,
    pub uptime_seconds: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device: Option<PresentedDevice>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub execution: Option<ExecutionReport>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ExecutionReport {
    pub elevated: bool,
    pub kinds: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct IssuedDevice {
    pub id: String,
    pub secret: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum LicenseTier {
    Community,
    Enterprise,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum LicenseStatus {
    Active,
    Suspended,
    Expired,
    Revoked,
    GracePeriod,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum LicenseWarning {
    LicenseEnforcementActive,
    LicenseExpiring,
    GracePeriodActive,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct LicenseState {
    pub tier: LicenseTier,
    pub licensed: bool,
    pub features: BTreeMap<String, bool>,
    pub expires_at: Option<String>,
    pub status: LicenseStatus,
    pub warnings: Vec<LicenseWarning>,
    pub grace_period_until: Option<String>,
    pub enforced: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum LimitType {
    Tokens,
    Cost,
    Both,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum LimitPeriod {
    Daily,
    Monthly,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct UsageLimit {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub limit_type: LimitType,
    pub period: LimitPeriod,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_cost_micro_cents: Option<u64>,
    pub current_tokens: u64,
    pub current_cost_micro_cents: u64,
    pub period_starts_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub period_ends_at: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct HeartbeatResponse {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub device: Option<IssuedDevice>,
    pub config_version: String,
    pub server_time: String,
    pub usage_limits: Vec<UsageLimit>,
    pub blocked: bool,
    pub blocked_reason: Option<BlockedReason>,
    pub blocked_until: Option<String>,
    pub license: LicenseState,
}
