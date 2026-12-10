use serde::{Deserialize, Serialize};

use crate::common::ModelRef;
use crate::session_export::SessionExportPolicy;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CompactionSettings {
    pub auto_disabled_by_organisation: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EffortLevel {
    Off,
    Low,
    Medium,
    High,
    Max,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DefaultEffort {
    Auto,
    Off,
    Low,
    Medium,
    High,
    Max,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EffortPolicy {
    pub max_effort: EffortLevel,
    pub default_effort: DefaultEffort,
    pub allow_auto: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LogLevel {
    Error,
    Warn,
    Info,
    Debug,
}

impl LogLevel {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Error => "error",
            Self::Warn => "warn",
            Self::Info => "info",
            Self::Debug => "debug",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LoggingComponent {
    Engine,
    Tui,
    Desktop,
    Vscode,
    Netproxy,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LoggingComponents {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub engine: Option<LogLevel>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tui: Option<LogLevel>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub desktop: Option<LogLevel>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vscode: Option<LogLevel>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub netproxy: Option<LogLevel>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ManagedLogging {
    pub level: LogLevel,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub components: Option<LoggingComponents>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub debug_until: Option<String>,
}

impl ManagedLogging {
    #[must_use]
    pub fn level_for(&self, component: LoggingComponent) -> LogLevel {
        let components = self.components.unwrap_or_default();
        match component {
            LoggingComponent::Engine => components.engine,
            LoggingComponent::Tui => components.tui,
            LoggingComponent::Desktop => components.desktop,
            LoggingComponent::Vscode => components.vscode,
            LoggingComponent::Netproxy => components.netproxy,
        }
        .unwrap_or(self.level)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EffectiveSettings {
    pub default_model: Option<ModelRef>,
    pub compaction: CompactionSettings,
    pub session_exports: Option<SessionExportPolicy>,
    pub effort_policy: Option<EffortPolicy>,
    pub logging: Option<ManagedLogging>,
    pub execution: ExecutionStatus,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ElevatedExecutionMode {
    Refuse,
    Approve,
    Allow,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PrivilegeKind {
    SystemAccount,
    ServiceAccount,
    Administrators,
    FullToken,
    HighIntegrity,
    PrivilegedGroup,
    PrivilegedRight,
    Root,
    Capabilities,
    UsernsRoot,
    Undetermined,
    UnsupportedOs,
    Elevatable,
    SilentElevation,
    RootEquivalentGroup,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExecutionStatus {
    pub elevated: bool,
    pub kinds: Vec<PrivilegeKind>,
    pub effective: ElevatedExecutionMode,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LicenseBlockedReason {
    LicenseNotActivated,
    LicenseExpired,
    LicenseSuspended,
    LicenseRevoked,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProvisioningResult {
    pub license_blocked_reason: Option<LicenseBlockedReason>,
    pub approved_model_count: u64,
    pub enabled_provider_count: u64,
    pub cached: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticPaths {
    pub home_path: String,
    pub data_path: String,
    pub config_path: String,
    pub state_path: String,
    pub cache_path: String,
    pub log_path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeInfo {
    pub platform: String,
    pub arch: String,
    pub pid: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemDiagnostics {
    pub engine_version: String,
    pub log_level: String,
    pub paths: DiagnosticPaths,
    pub runtime: RuntimeInfo,
}
