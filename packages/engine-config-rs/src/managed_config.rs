use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::agents::{ClientAppName, DefaultAgents, EffortPolicy, Persona};
use crate::harness::{ImprovementPolicy, SubagentPolicy};
use crate::logging_section::ManagedLogging;
use crate::models::{ApprovedModel, GatewaySettings, ProviderDefault};
use crate::permissions::PolicyRule;
use crate::policy_sections::{
    AdvisorSettings, AgentsMdTemplate, DocumentSettings, MemoryPolicySettings, MemorySettings,
    ModelRates, UsageLimit, WebSearchSettings,
};
use crate::runtime_sections::{
    Extensions, NetworkProxySettings, SandboxSettings, SessionExportsSettings, SessionTimeouts,
};
use crate::sections::{DeclarativePlugin, ManagedCommand, ManagedMcpServer, ManagedSkill};
use crate::security_section::SecuritySettings;

pub const FORMAT_VERSION: u32 = 2;

pub const ENGINE_CONTRACT: u32 = 3;

pub const RETIRED_KEYS: [&str; 10] = [
    "$schema",
    "configVersion",
    "autoApprovePermissions",
    "automationPolicy",
    "defaultAgent",
    "instructions",
    "permission",
    "permissionIntents",
    "tools",
    "experimental",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LicenseBlockedReason {
    LicenseNotActivated,
    LicenseExpired,
    LicenseSuspended,
    LicenseRevoked,
}

impl LicenseBlockedReason {
    pub const ALL: [&'static str; 4] = [
        "license_not_activated",
        "license_expired",
        "license_suspended",
        "license_revoked",
    ];
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ManagedConfigV2 {
    pub format_version: u32,
    pub version: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub required_engine_contract: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub license_blocked_reason: Option<LicenseBlockedReason>,
    pub tool_permissions: Vec<PolicyRule>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub controls: Vec<crate::permissions::PolicyControl>,
    pub approved_models: Vec<ApprovedModel>,
    pub provider_defaults: Vec<ProviderDefault>,
    pub enabled_providers: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gateway: Option<GatewaySettings>,
    pub personas: Vec<Persona>,
    pub default_agents: DefaultAgents,
    pub disabled_native_agents: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort_policy: Option<EffortPolicy>,
    pub mcp_servers: Vec<ManagedMcpServer>,
    pub declarative_plugins: Vec<DeclarativePlugin>,
    pub managed_skills: Vec<ManagedSkill>,
    pub commands: Vec<ManagedCommand>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub memory: Option<MemorySettings>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub memory_policy: Option<MemoryPolicySettings>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub web_search: Option<WebSearchSettings>,
    pub usage_limits: Vec<UsageLimit>,
    pub model_pricing: BTreeMap<String, ModelRates>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub security: Option<SecuritySettings>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sandbox: Option<SandboxSettings>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub advisor: Option<AdvisorSettings>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agents_md: Option<AgentsMdTemplate>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_exports: Option<SessionExportsSettings>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_timeouts: Option<SessionTimeouts>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub config_ttl_hours: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub network_proxy: Option<NetworkProxySettings>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trusted_ca_certificates: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub policy_block: Option<crate::permissions::PolicyBlock>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub elevated_execution: Option<crate::elevated_execution::ElevatedExecution>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub logging: Option<ManagedLogging>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub documents: Option<DocumentSettings>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audit_fingerprint: Option<AuditFingerprintKey>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audit_recording: Option<AuditRecording>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub agent_availability: BTreeMap<String, Vec<ClientAppName>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subagent_policy: Option<SubagentPolicy>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub improvement_policy: Option<ImprovementPolicy>,
    pub extensions: Extensions,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AuditDestination {
    #[default]
    Both,
    OsLog,
    Console,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AuditDetail {
    #[default]
    Decisions,
    Full,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AuditRecording {
    pub detail: AuditDetail,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub destination: Option<AuditDestination>,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AuditFingerprintKey {
    #[serde(default)]
    pub scheme: u32,
    pub version: u32,
    pub key: String,
}

pub const AUDIT_FINGERPRINT_SCHEME: u32 = 2;

impl Drop for AuditFingerprintKey {
    fn drop(&mut self) {
        zeroize::Zeroize::zeroize(&mut self.key);
    }
}

impl std::fmt::Debug for AuditFingerprintKey {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("AuditFingerprintKey")
            .field("scheme", &self.scheme)
            .field("version", &self.version)
            .field("key", &"redacted")
            .finish()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BootstrapRole {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BootstrapUser {
    pub id: String,
    pub entra_object_id: String,
    pub email: String,
    pub display_name: String,
    pub enabled: bool,
    pub roles: Vec<BootstrapRole>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionAssuranceLevel {
    IdpAuthTime,
    EngineTracked,
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConfigSigningPublicKey {
    pub kid: String,
    pub public_key: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BootstrapTenant {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub idp_directory_id: String,
    pub config_ttl_hours: u32,
    pub config_signing_public_key: ConfigSigningPublicKey,
    pub agent_idle_timeout_minutes: u32,
    pub agent_absolute_timeout_hours: u32,
    pub agent_session_assurance: SessionAssuranceLevel,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BootstrapBodyV2 {
    pub tenant: BootstrapTenant,
    pub user: BootstrapUser,
    pub config: ManagedConfigV2,
}
