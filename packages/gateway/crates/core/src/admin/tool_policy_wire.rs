use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PolicyOnBlock {
    EndTurn,
    Continue,
}

impl PolicyOnBlock {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::EndTurn => "end_turn",
            Self::Continue => "continue",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ToolPolicyRule {
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "super::policy_rule_id::optional_policy_rule_id"
    )]
    pub rule_id: Option<String>,
    pub permission: String,
    pub pattern: String,
    pub action: String,
    pub position: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub on_block: Option<PolicyOnBlock>,
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct StoredPolicyControl {
    pub id: String,
    pub version: u32,
    #[serde(default)]
    pub params: Map<String, Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub on_block: Option<PolicyOnBlock>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PolicyBlockSettings {
    pub default: PolicyOnBlock,
    pub allow_policy_override: bool,
    pub per_turn_limit: u32,
    pub per_session_limit: u32,
}

impl Default for PolicyBlockSettings {
    fn default() -> Self {
        Self {
            default: PolicyOnBlock::EndTurn,
            allow_policy_override: false,
            per_turn_limit: 2,
            per_session_limit: 5,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ToolPolicy {
    pub rules: Vec<ToolPolicyRule>,
    pub controls: Vec<StoredPolicyControl>,
    pub policy_block: PolicyBlockSettings,
}
