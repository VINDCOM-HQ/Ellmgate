use serde::{Deserialize, Serialize};

use crate::models::ModelRef;
use crate::nullable;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MemorySettings {
    pub auto_compaction: bool,
    pub output_pruning: bool,
    #[serde(deserialize_with = "nullable::required")]
    pub compaction_threshold_percent: Option<u32>,
    #[serde(deserialize_with = "nullable::required")]
    pub compaction_model: Option<ModelRef>,
    #[serde(deserialize_with = "nullable::required")]
    pub local_session_retention_days: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MemoryPolicySettings {
    pub enabled: bool,
    pub retention_days: u32,
    pub max_facts_per_workspace: u32,
    pub disallowed_halls: Vec<String>,
    pub digest_tokens: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WebSearchMode {
    Blocklist,
    Allowlist,
}

impl WebSearchMode {
    pub const ALL: [&'static str; 2] = ["blocklist", "allowlist"];

    pub fn as_str(self) -> &'static str {
        match self {
            WebSearchMode::Blocklist => "blocklist",
            WebSearchMode::Allowlist => "allowlist",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WebEnforcement {
    Enforce,
    Observe,
}

impl WebEnforcement {
    pub const ALL: [&'static str; 2] = ["enforce", "observe"];

    pub fn as_str(self) -> &'static str {
        match self {
            WebEnforcement::Enforce => "enforce",
            WebEnforcement::Observe => "observe",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CategoryPackRef {
    pub version: String,
    pub sha256: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThreatFeedPackRef {
    pub sha256: String,
    pub entry_count: u64,
    pub updated_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WebSearchSettings {
    pub mode: WebSearchMode,
    pub blocked_domains: Vec<String>,
    pub allowed_domains: Vec<String>,
    pub blocked_categories: Vec<String>,
    #[serde(deserialize_with = "nullable::required")]
    pub category_pack: Option<CategoryPackRef>,
    #[serde(deserialize_with = "nullable::required")]
    pub threat_feed_pack: Option<ThreatFeedPackRef>,
    pub enabled: bool,
    pub enforcement: WebEnforcement,
    pub record_search_terms: bool,
    pub allow_local_services: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DocumentSettings {
    pub page_previews_to_model: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum UsageLimitType {
    Tokens,
    Cost,
    Both,
}

impl UsageLimitType {
    pub const ALL: [&'static str; 3] = ["tokens", "cost", "both"];
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum UsageLimitPeriod {
    Daily,
    Monthly,
}

impl UsageLimitPeriod {
    pub const ALL: [&'static str; 2] = ["daily", "monthly"];
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UsageLimit {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub limit_type: UsageLimitType,
    pub period: UsageLimitPeriod,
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

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ModelRates {
    pub input_per_million: f64,
    pub output_per_million: f64,
    pub cache_read_per_million: f64,
    pub cache_write_per_million: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AdvisorSensitivity {
    Strict,
    Balanced,
    Permissive,
}

impl AdvisorSensitivity {
    pub const ALL: [&'static str; 3] = ["strict", "balanced", "permissive"];
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AdvisorCheck {
    Hallucinations,
    LogicErrors,
    SecurityRisks,
    DestructiveOps,
}

impl AdvisorCheck {
    pub const ALL: [&'static str; 4] = [
        "hallucinations",
        "logic_errors",
        "security_risks",
        "destructive_ops",
    ];
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SafeCommandCategory {
    NetworkDiagnostics,
    SystemInfo,
    DevTools,
    FileInspection,
    PackageManagers,
}

impl SafeCommandCategory {
    pub const ALL: [&'static str; 5] = [
        "network_diagnostics",
        "system_info",
        "dev_tools",
        "file_inspection",
        "package_managers",
    ];
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AdvisorSettings {
    pub enabled: bool,
    pub sensitivity: AdvisorSensitivity,
    pub check_categories: Vec<AdvisorCheck>,
    pub safe_command_categories: Vec<SafeCommandCategory>,
    #[serde(deserialize_with = "nullable::required")]
    pub model: Option<String>,
    pub max_tokens: u32,
    pub high_risk_tools: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "u32", into = "u32")]
pub struct AgentsMdVersion;

impl AgentsMdVersion {
    pub const VALUE: u32 = 1;
}

impl TryFrom<u32> for AgentsMdVersion {
    type Error = String;

    fn try_from(value: u32) -> Result<Self, Self::Error> {
        if value == Self::VALUE {
            Ok(AgentsMdVersion)
        } else {
            Err(format!("agentsMd version must be {}", Self::VALUE))
        }
    }
}

impl From<AgentsMdVersion> for u32 {
    fn from(_: AgentsMdVersion) -> Self {
        AgentsMdVersion::VALUE
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AgentsMdTemplate {
    pub version: AgentsMdVersion,
    pub name: String,
    pub sha256: String,
    pub content: String,
}
