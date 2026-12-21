use std::sync::Arc;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use crate::entitlement::SignedEntitlementToken;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ValidatedIntegrationKey {
    pub key_id: uuid::Uuid,
    pub tenant_id: String,
    pub acting_user_id: String,
    pub agent_registration_id: Option<uuid::Uuid>,
    pub role_ids: Arc<[uuid::Uuid]>,
    pub label: String,
    pub allowed_model_ids: Arc<[String]>,
    pub rate_limit_rpm: Option<u32>,
    pub ip_allowlist: Arc<[String]>,
    pub mcp_server_names: Arc<[String]>,
    pub allow_client_declared_tools: bool,
    pub client_execution_rules: super::ClientExecutionRules,
    pub plant_canary_tokens: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SkillContent {
    pub name: String,
    pub content: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PersonaInfo {
    pub id: uuid::Uuid,
    pub name: String,
    pub description: Option<String>,
    pub mode: Option<String>,
    pub color: Option<String>,
    pub system_prompt: String,
    pub enabled: bool,
    pub hidden: bool,
    pub model: Option<PersonaModelRef>,
    #[serde(default)]
    pub model_strategy: PersonaModelStrategy,
    #[serde(default)]
    pub routing_rules: Vec<serde_json::Value>,
    pub permission: super::PersonaPermissions,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PersonaModelStrategy {
    #[default]
    Inherit,
    UserChoice,
    Fixed,
    Routed,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PersonaModelRef {
    pub provider_id: String,
    pub model_id: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PersonaApp {
    Desktop,
    Tui,
    Vscode,
    Webui,
    Bots,
    Organisation,
}

impl PersonaApp {
    #[must_use]
    pub fn as_query(self) -> &'static str {
        match self {
            Self::Desktop => "desktop",
            Self::Tui => "tui",
            Self::Vscode => "vscode",
            Self::Webui => "webui",
            Self::Bots => "bots",
            Self::Organisation => "organisation",
        }
    }

    #[must_use]
    pub fn for_caller(client_type: Option<&str>, delegated_bot: bool) -> Self {
        if delegated_bot {
            return Self::Bots;
        }
        match client_type {
            Some("desktop") => Self::Desktop,
            Some("tui") => Self::Tui,
            Some("vscode") => Self::Vscode,
            Some("webui") => Self::Webui,
            _ => Self::Organisation,
        }
    }

    #[must_use]
    pub fn client_renders_persona(self) -> bool {
        matches!(self, Self::Desktop | Self::Tui | Self::Vscode | Self::Bots)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ManagedToolPolicyRule {
    #[serde(
        default,
        rename = "ruleId",
        deserialize_with = "super::policy_rule_id::optional_policy_rule_id"
    )]
    pub rule_id: Option<String>,
    pub permission: String,
    pub pattern: String,
    pub action: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ManagedAgentTool {
    pub name: String,
    pub description: String,
    pub parameters: serde_json::Value,
    pub policy_rules: Vec<ManagedToolPolicyRule>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum LicenseState {
    Active,
    Suspended,
    Expired,
    Revoked,
    GracePeriod,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum LicenseTier {
    Community,
    Enterprise,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LicenseStatus {
    pub status: LicenseState,
    pub enforced: bool,
    pub licensed: bool,
    pub tier: LicenseTier,
    pub expires_at: Option<DateTime<Utc>>,
    pub entitlement_token: Option<SignedEntitlementToken>,
    pub audit_trail: Option<bool>,
}

impl LicenseStatus {
    pub fn is_usable(&self) -> bool {
        self.licensed
            && matches!(
                self.status,
                LicenseState::Active | LicenseState::GracePeriod
            )
    }

    pub fn chat_audit_licensed(&self) -> bool {
        self.audit_trail.unwrap_or(true)
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UserStatus {
    pub enabled: bool,
    pub tenant_enabled: bool,
    #[serde(default)]
    pub suspended: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PrincipalResolveRequest {
    pub issuer: String,
    pub tenant_directory_id: String,
    pub subject: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub email: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub display_name: Option<String>,
    pub groups: Vec<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ObservedMcpCatalogueSubmission {
    pub observed_by_user_id: uuid::Uuid,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub protocol_version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub server_info: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub instructions: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub capabilities: Option<serde_json::Value>,
    pub tools: Vec<serde_json::Value>,
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ResolvedPrincipal {
    pub tenant_id: uuid::Uuid,
    pub user_id: uuid::Uuid,
    pub enabled: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ResolvedDeclarativeWire {
    pub manifest: ellmgate_declarative::ManifestDocument,
    pub secrets: std::collections::BTreeMap<String, String>,
    #[serde(rename = "allowedHosts")]
    pub allowed_hosts: Vec<String>,
}
