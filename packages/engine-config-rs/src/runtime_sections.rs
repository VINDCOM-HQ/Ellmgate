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

pub const EXTENSION_KEY_PATTERN: &str = "^[a-z][A-Za-z0-9]{0,63}$";
pub const EXTENSION_KEY_MAX_LEN: usize = 64;

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct ExtensionKey(String);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InvalidExtensionKey;

impl std::fmt::Display for InvalidExtensionKey {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            formatter,
            "an extension section name must match {EXTENSION_KEY_PATTERN}"
        )
    }
}

impl std::error::Error for InvalidExtensionKey {}

impl ExtensionKey {
    pub fn as_str(&self) -> &str {
        &self.0
    }

    fn is_valid(key: &str) -> bool {
        let mut characters = key.chars();
        key.len() <= EXTENSION_KEY_MAX_LEN
            && characters
                .next()
                .is_some_and(|first| first.is_ascii_lowercase())
            && characters.all(|rest| rest.is_ascii_alphanumeric())
    }
}

impl TryFrom<String> for ExtensionKey {
    type Error = InvalidExtensionKey;

    fn try_from(key: String) -> Result<Self, Self::Error> {
        if Self::is_valid(&key) {
            Ok(Self(key))
        } else {
            Err(InvalidExtensionKey)
        }
    }
}

impl From<ExtensionKey> for String {
    fn from(key: ExtensionKey) -> Self {
        key.0
    }
}

pub type ExtensionSectionBody = serde_json::Map<String, serde_json::Value>;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Extensions {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shadow_ai_catalogue: Option<serde_json::Map<String, serde_json::Value>>,
    #[serde(flatten)]
    pub sections: std::collections::BTreeMap<ExtensionKey, ExtensionSectionBody>,
}

impl Extensions {
    pub fn section(&self, key: &str) -> Option<&ExtensionSectionBody> {
        self.sections
            .iter()
            .find(|(name, _)| name.as_str() == key)
            .map(|(_, body)| body)
    }
}
