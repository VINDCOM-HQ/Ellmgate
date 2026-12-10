use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DataAction {
    Redact,
    Block,
    Audit,
}

impl DataAction {
    pub const ALL: [&'static str; 3] = ["redact", "block", "audit"];
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum InjectionAction {
    Warn,
    Block,
    Audit,
}

impl InjectionAction {
    pub const ALL: [&'static str; 3] = ["warn", "block", "audit"];
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DetectionSensitivity {
    Low,
    Medium,
    High,
}

impl DetectionSensitivity {
    pub const ALL: [&'static str; 3] = ["low", "medium", "high"];
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PatternSeverity {
    Low,
    Medium,
    High,
    Critical,
}

impl PatternSeverity {
    pub const ALL: [&'static str; 4] = ["low", "medium", "high", "critical"];
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SecretScanning {
    pub enabled: bool,
    pub action: DataAction,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct InjectionDetection {
    pub enabled: bool,
    pub action: InjectionAction,
    pub sensitivity: DetectionSensitivity,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Toggle {
    pub enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CustomPattern {
    pub name: String,
    pub regex: String,
    pub severity: PatternSeverity,
    pub action: DataAction,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MaskedTerm {
    pub term: String,
    pub replacement: String,
    pub case_sensitive: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TermMasking {
    pub enabled: bool,
    pub terms: Vec<MaskedTerm>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PciProtection {
    pub enabled: bool,
    pub action: DataAction,
    pub validate_luhn: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PiiProtection {
    pub enabled: bool,
    pub action: DataAction,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ShadowAiSources {
    pub installed_apps: bool,
    pub cli_tools: bool,
    pub local_model_servers: bool,
    pub ide_extensions: bool,
    pub browser_extensions: bool,
    pub model_files: bool,
    pub sdk_packages: bool,
    #[serde(default, skip_serializing_if = "is_off")]
    pub ai_agents: bool,
    #[serde(default, skip_serializing_if = "is_off")]
    pub mcp_servers: bool,
    #[serde(default, skip_serializing_if = "is_off")]
    pub agent_plugins: bool,
    #[serde(default, skip_serializing_if = "is_off")]
    pub api_keys: bool,
    #[serde(default, skip_serializing_if = "is_off")]
    pub agent_posture: bool,
    #[serde(default, skip_serializing_if = "is_off")]
    pub account_type: bool,
}

const fn is_off(value: &bool) -> bool {
    !*value
}

impl ShadowAiSources {
    pub const OPTIONAL_KEYS: [&'static str; 6] = [
        "aiAgents",
        "mcpServers",
        "agentPlugins",
        "apiKeys",
        "agentPosture",
        "accountType",
    ];
    pub const KEYS: [&'static str; 7] = [
        "installedApps",
        "cliTools",
        "localModelServers",
        "ideExtensions",
        "browserExtensions",
        "modelFiles",
        "sdkPackages",
    ];
}

impl Default for ShadowAiSources {
    fn default() -> Self {
        Self {
            installed_apps: true,
            cli_tools: true,
            local_model_servers: true,
            ide_extensions: true,
            browser_extensions: false,
            model_files: true,
            sdk_packages: false,
            ai_agents: false,
            mcp_servers: false,
            agent_plugins: false,
            api_keys: false,
            agent_posture: false,
            account_type: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ShadowAiDiscovery {
    pub enabled: bool,
    pub scan_interval_minutes: u32,
    #[serde(default)]
    pub sources: ShadowAiSources,
    #[serde(default)]
    pub sdk_package_paths: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub work_email_domains: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SecuritySettings {
    pub enabled: bool,
    pub secret_scanning: SecretScanning,
    pub injection_detection: InjectionDetection,
    pub canary_tokens: Toggle,
    pub allowlist: Vec<String>,
    pub custom_patterns: Vec<CustomPattern>,
    pub term_masking: TermMasking,
    pub pci_protection: PciProtection,
    pub pii_protection: PiiProtection,
    pub shadow_ai_discovery: ShadowAiDiscovery,
    pub allow_open_telemetry_export: bool,
    pub allow_operational_log_export: bool,
    pub allow_observability_content_access: bool,
    pub redact_tool_output_secrets: bool,
}
