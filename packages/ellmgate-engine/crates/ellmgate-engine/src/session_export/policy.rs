use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::bundle::CEILING_BUNDLE_BYTES;

const MIN_BUNDLE_BYTES: u64 = 64 * 1024;
const DEFAULT_BUNDLE_BYTES: u64 = 10 * 1024 * 1024;
const ARCHIVE_MAX_TTL_DAYS: u32 = 3650;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Purpose {
    Colleague,
    Support,
    Archive,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum ToolOutputMode {
    Truncated,
    None,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AudienceFlags {
    pub users: bool,
    pub roles: bool,
    pub departments: bool,
    pub include_sub_departments: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Policy {
    pub enabled: bool,
    pub max_bundle_bytes: u64,
    pub default_ttl_days: u32,
    pub max_ttl_days: u32,
    pub allowed_purposes: Vec<Purpose>,
    pub audience: AudienceFlags,
    pub support_role_ids: Vec<String>,
    pub include_reasoning: bool,
    pub tool_output: ToolOutputMode,
    pub secret_handling: String,
    pub owner_can_delete: bool,
    pub admin_content_access: String,
}

impl Policy {
    pub(crate) fn disabled() -> Self {
        Policy {
            enabled: false,
            max_bundle_bytes: DEFAULT_BUNDLE_BYTES,
            default_ttl_days: 30,
            max_ttl_days: 90,
            allowed_purposes: vec![Purpose::Colleague],
            audience: AudienceFlags {
                users: true,
                roles: true,
                departments: true,
                include_sub_departments: true,
            },
            support_role_ids: Vec::new(),
            include_reasoning: false,
            tool_output: ToolOutputMode::Truncated,
            secret_handling: String::from("redact"),
            owner_can_delete: true,
            admin_content_access: String::from("full"),
        }
    }

    fn is_coherent(&self) -> bool {
        (MIN_BUNDLE_BYTES..=CEILING_BUNDLE_BYTES as u64).contains(&self.max_bundle_bytes)
            && (1..=ARCHIVE_MAX_TTL_DAYS).contains(&self.default_ttl_days)
            && (1..=ARCHIVE_MAX_TTL_DAYS).contains(&self.max_ttl_days)
            && self.default_ttl_days <= self.max_ttl_days
            && !self.allowed_purposes.is_empty()
    }

    pub(crate) fn from_value(value: Option<&Value>) -> Self {
        value
            .cloned()
            .and_then(|raw| serde_json::from_value::<Policy>(raw).ok())
            .filter(Policy::is_coherent)
            .unwrap_or_else(Policy::disabled)
    }

    pub(crate) fn from_settings(
        settings: Option<&ellmgate_engine_config::SessionExportsSettings>,
    ) -> Self {
        let value = settings.and_then(|settings| serde_json::to_value(settings).ok());
        Self::from_value(value.as_ref())
    }

    pub(crate) fn allows_purpose(&self, purpose: Purpose) -> bool {
        self.allowed_purposes.contains(&purpose)
    }

    pub(crate) fn bundle_cap(&self) -> usize {
        usize::try_from(self.max_bundle_bytes)
            .unwrap_or(CEILING_BUNDLE_BYTES)
            .min(CEILING_BUNDLE_BYTES)
    }
}

pub(crate) fn current() -> Policy {
    crate::config_get::session_exports_policy()
}
