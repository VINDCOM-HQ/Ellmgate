use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AdvisorConfigManaged {
    pub enabled: bool,
    pub sensitivity: String,
    pub check_categories: Vec<String>,
    pub safe_command_categories: Vec<String>,
    pub model: Option<String>,
    pub max_tokens: u32,
    pub high_risk_tools: Vec<String>,
}

impl AdvisorConfigManaged {
    #[must_use]
    pub fn high_risk_tools(&self) -> crate::advisor::HighRiskTools {
        crate::advisor::HighRiskTools::with_extra(self.high_risk_tools.iter())
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DlpProtection {
    pub enabled: bool,
    pub action: String,
    #[serde(default)]
    pub validate_luhn: bool,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DlpTerm {
    pub id: String,
    pub term: String,
    pub replacement: String,
    pub case_sensitive: bool,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DlpTermMasking {
    pub enabled: bool,
    pub terms: Vec<DlpTerm>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DlpCustomPattern {
    pub id: String,
    pub name: String,
    pub regex: String,
    pub severity: String,
    pub action: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DlpSecretScanning {
    pub enabled: bool,
    pub action: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DlpInjectionDetection {
    pub enabled: bool,
    pub action: String,
    pub sensitivity: String,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum CanaryAction {
    #[default]
    Alert,
    Block,
}

impl CanaryAction {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Alert => "alert",
            Self::Block => "block",
        }
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DlpCanaryTokens {
    pub enabled: bool,
    #[serde(default)]
    pub action: CanaryAction,
    #[serde(default)]
    pub plant: Option<secrecy::SecretString>,
    #[serde(default)]
    pub digests: Vec<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DlpConfigManaged {
    #[serde(rename = "pciProtection")]
    pub pci: DlpProtection,
    #[serde(rename = "piiProtection")]
    pub pii: DlpProtection,
    #[serde(rename = "termMasking")]
    pub term_masking: DlpTermMasking,
    #[serde(rename = "customPatterns")]
    pub custom_patterns: Vec<DlpCustomPattern>,
    #[serde(rename = "secretScanning")]
    pub secret_scanning: DlpSecretScanning,
    #[serde(rename = "injectionDetection")]
    pub injection_detection: DlpInjectionDetection,
    pub allowlist: Vec<String>,
    #[serde(rename = "canaryTokens", default)]
    pub canary_tokens: DlpCanaryTokens,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AttachmentPolicy {
    pub enabled: bool,
    pub max_file_bytes: u64,
    pub max_total_bytes: u64,
    pub max_file_count: u32,
    #[serde(default)]
    pub allowed_mime_types: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum WebAccessMode {
    #[default]
    Blocklist,
    Allowlist,
}

fn null_as_default<'de, D, T>(deserializer: D) -> std::result::Result<T, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Default + Deserialize<'de>,
{
    Option::<T>::deserialize(deserializer).map(Option::unwrap_or_default)
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WebAccessPolicy {
    pub enabled: bool,
    #[serde(default, deserialize_with = "null_as_default")]
    pub mode: WebAccessMode,
    #[serde(default, deserialize_with = "null_as_default")]
    pub blocked_domains: Vec<String>,
    #[serde(default, deserialize_with = "null_as_default")]
    pub allowed_domains: Vec<String>,
    #[serde(default)]
    pub enforcement: WebAccessEnforcement,
    #[serde(default)]
    pub record_search_terms: bool,
    #[serde(default, deserialize_with = "null_as_default")]
    pub blocked_categories: Vec<String>,
    #[serde(default)]
    pub category_pack: Option<CategoryPackRef>,
    #[serde(default)]
    pub threat_feed_pack: Option<ThreatFeedPackRef>,
    #[serde(default)]
    pub allow_local_services: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CategoryPackRef {
    pub version: String,
    pub sha256: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ThreatFeedPackRef {
    pub sha256: String,
    #[serde(default)]
    pub entry_count: u64,
    #[serde(default)]
    pub updated_at: Option<String>,
}

fn default_policy_language() -> String {
    "en-US".to_string()
}

fn default_policy_formality() -> String {
    "neutral".to_string()
}

fn null_as_default_language<'de, D>(deserializer: D) -> std::result::Result<String, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Option::<String>::deserialize(deserializer)
        .map(|value| value.unwrap_or_else(default_policy_language))
}

fn null_as_default_formality<'de, D>(deserializer: D) -> std::result::Result<String, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Option::<String>::deserialize(deserializer)
        .map(|value| value.unwrap_or_else(default_policy_formality))
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LanguagePolicyManaged {
    #[serde(
        default = "default_policy_language",
        deserialize_with = "null_as_default_language"
    )]
    pub language: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spelling: Option<String>,
    #[serde(
        default = "default_policy_formality",
        deserialize_with = "null_as_default_formality"
    )]
    pub formality: String,
    #[serde(default, deserialize_with = "null_as_default")]
    pub forbidden_characters: Vec<String>,
    #[serde(default, deserialize_with = "null_as_default")]
    pub forbidden_phrases: Vec<String>,
    #[serde(default, deserialize_with = "null_as_default")]
    pub style_guide: String,
    #[serde(default, deserialize_with = "null_as_default")]
    pub enabled: bool,
}

impl Default for LanguagePolicyManaged {
    fn default() -> Self {
        Self {
            language: default_policy_language(),
            spelling: None,
            formality: default_policy_formality(),
            forbidden_characters: Vec::new(),
            forbidden_phrases: Vec::new(),
            style_guide: String::new(),
            enabled: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CompactionModelRef {
    pub provider_id: String,
    pub model_id: String,
}

fn default_auto_compaction() -> bool {
    true
}

fn null_as_auto_compaction<'de, D>(deserializer: D) -> std::result::Result<bool, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Option::<bool>::deserialize(deserializer).map(|value| value.unwrap_or(true))
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ContextPolicyManaged {
    #[serde(
        default = "default_auto_compaction",
        deserialize_with = "null_as_auto_compaction"
    )]
    pub auto_compaction: bool,
    #[serde(default)]
    pub compaction_threshold_percent: Option<u8>,
    #[serde(default)]
    pub compaction_model: Option<CompactionModelRef>,
    #[serde(default)]
    pub gateway_session_retention_days: Option<u32>,
}

impl Default for ContextPolicyManaged {
    fn default() -> Self {
        Self {
            auto_compaction: true,
            compaction_threshold_percent: None,
            compaction_model: None,
            gateway_session_retention_days: None,
        }
    }
}

impl ContextPolicyManaged {
    pub fn threshold_ratio(&self) -> Option<f64> {
        self.compaction_threshold_percent
            .filter(|percent| (50..=95).contains(percent))
            .map(|percent| f64::from(percent) / 100.0)
    }

    pub fn session_retention_days(&self) -> Option<u32> {
        self.gateway_session_retention_days
            .filter(|days| (1..=3650).contains(days))
    }
}

impl WebAccessPolicy {
    pub fn is_observing(&self) -> bool {
        self.enforcement == WebAccessEnforcement::Observe
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum WebAccessEnforcement {
    #[default]
    Enforce,
    Observe,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum WebAccessEventKind {
    Search,
    Fetch,
    ShellEgress,
    Mcp,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum WebAccessOutcome {
    Allowed,
    Blocked,
    WouldBlock,
    Error,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebAccessEvent {
    pub occurred_at: String,
    pub user_subject: String,
    pub kind: WebAccessEventKind,
    pub outcome: WebAccessOutcome,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub host: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub query: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result_count: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub withheld_count: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<ellmgate_gateway_api::web::WebAccessDetail>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub category_id: Option<String>,
    pub client_reported: bool,
}
