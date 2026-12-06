use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SandboxScope {
    Hostname,
    Group,
    User,
}

impl SandboxScope {
    pub const ALL: [&'static str; 3] = ["hostname", "group", "user"];

    pub fn as_str(self) -> &'static str {
        match self {
            SandboxScope::Hostname => "hostname",
            SandboxScope::Group => "group",
            SandboxScope::User => "user",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SandboxMode {
    Off,
    Workspace,
    Strict,
}

impl SandboxMode {
    pub const ALL: [&'static str; 3] = ["off", "workspace", "strict"];

    pub fn as_str(self) -> &'static str {
        match self {
            SandboxMode::Off => "off",
            SandboxMode::Workspace => "workspace",
            SandboxMode::Strict => "strict",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ManagedSandboxSpec {
    pub mode: SandboxMode,
    pub allow_network: bool,
    pub allow_hosts: Vec<String>,
    pub allow_paths: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ManagedSandboxEntry {
    pub scope: SandboxScope,
    pub scope_id: String,
    pub spec: ManagedSandboxSpec,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SandboxSettings {
    pub entries: Vec<ManagedSandboxEntry>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ExportPurpose {
    Colleague,
    Support,
    Archive,
}

impl ExportPurpose {
    pub const ALL: [&'static str; 3] = ["colleague", "support", "archive"];
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ExportToolOutput {
    Truncated,
    None,
}

impl ExportToolOutput {
    pub const ALL: [&'static str; 2] = ["truncated", "none"];
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ExportSecretHandling {
    Redact,
    Block,
}

impl ExportSecretHandling {
    pub const ALL: [&'static str; 2] = ["redact", "block"];
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AdminContentAccess {
    Full,
    SupportAndHoldOnly,
}

impl AdminContentAccess {
    pub const ALL: [&'static str; 2] = ["full", "support_and_hold_only"];
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExportAudience {
    pub users: bool,
    pub roles: bool,
    pub departments: bool,
    pub include_sub_departments: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionTimeouts {
    pub agent_idle_timeout_minutes: u64,
    pub agent_absolute_timeout_hours: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionExportsSettings {
    pub enabled: bool,
    pub max_bundle_bytes: u64,
    pub default_ttl_days: u32,
    pub max_ttl_days: u32,
    pub allowed_purposes: Vec<ExportPurpose>,
    pub audience: ExportAudience,
    pub support_role_ids: Vec<String>,
    pub include_reasoning: bool,
    pub tool_output: ExportToolOutput,
    pub secret_handling: ExportSecretHandling,
    pub owner_can_delete: bool,
    pub admin_content_access: AdminContentAccess,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProxyCredentials {
    pub username: String,
    pub password: String,
}

impl std::fmt::Debug for ProxyCredentials {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("ProxyCredentials")
            .field("username", &self.username)
            .field("password", &"<redacted>")
            .finish()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NetworkProxySettings {
    pub url: String,
    pub bypass: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub credentials: Option<ProxyCredentials>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub share_credentials_with_tools: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub proxy_resolves_names: Option<bool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum HiveMindParticipation {
    Enabled,
    Mandatory,
}

impl HiveMindParticipation {
    pub const ALL: [&'static str; 2] = ["enabled", "mandatory"];
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HiveMindExtension {
    pub enabled: bool,
    pub participation_mode: HiveMindParticipation,
    pub collections: Vec<String>,
    pub projects: Vec<String>,
    pub teams: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Extensions {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hive_mind: Option<HiveMindExtension>,
}
