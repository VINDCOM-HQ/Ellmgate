use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(untagged)]
pub enum PersonaPermissionRule {
    Action(String),
    Patterns(BTreeMap<String, String>),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SelectablePersona {
    pub name: String,
    pub description: Option<String>,
    pub mode: Option<String>,
    pub hidden: bool,
    pub enabled: bool,
    #[serde(default)]
    pub permission: BTreeMap<String, PersonaPermissionRule>,
    pub color: Option<String>,
}
