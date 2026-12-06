use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(untagged)]
pub enum PermissionRule {
    Action(String),
    Patterns(BTreeMap<String, String>),
}

pub type PersonaPermissions = BTreeMap<String, PermissionRule>;

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct SelectablePersona {
    pub name: String,
    pub description: Option<String>,
    pub mode: Option<String>,
    pub hidden: bool,
    pub enabled: bool,
    pub permission: PersonaPermissions,
    pub color: Option<String>,
}

impl From<super::PersonaInfo> for SelectablePersona {
    fn from(persona: super::PersonaInfo) -> Self {
        Self {
            name: persona.name,
            description: persona.description,
            mode: persona.mode,
            hidden: persona.hidden,
            enabled: persona.enabled,
            permission: persona.permission,
            color: persona.color,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConsoleChatProvider {
    pub id: String,
    pub name: String,
    pub models: BTreeMap<String, ellmgate_gateway_api::providers::ChatProviderModel>,
    pub default_model_id: String,
    pub auth_type: Option<ellmgate_gateway_api::ProviderAuthType>,
}

impl ConsoleChatProvider {
    #[must_use]
    pub fn into_listed(self) -> ellmgate_gateway_api::ChatProvider {
        ellmgate_gateway_api::ChatProvider {
            id: self.id,
            name: self.name,
            models: self.models,
            default_model_id: self.default_model_id,
            auth_type: self.auth_type,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct SkillSummary {
    pub name: String,
    pub description: Option<String>,
    pub disabled: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct SkillSummaries {
    pub data: Vec<SkillSummary>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ManagedCommand {
    pub id: uuid::Uuid,
    pub name: String,
    pub template: String,
    pub description: Option<String>,
    pub agent: Option<String>,
    pub model: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ManagedCommands {
    pub data: Vec<ManagedCommand>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct DeclarativePluginTool {
    pub name: String,
    pub description: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct DeclarativePluginSummary {
    pub id: uuid::Uuid,
    pub name: String,
    pub description: Option<String>,
    pub enabled: bool,
    pub tools: Vec<DeclarativePluginTool>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct DeclarativePluginSummaries {
    pub data: Vec<DeclarativePluginSummary>,
}
