use serde::{Deserialize, Serialize};

use crate::rule_id::RuleId;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PermissionAction {
    Allow,
    Deny,
    Ask,
    AskAllowSession,
    AskEveryTime,
}

impl PermissionAction {
    pub const ALL: [&'static str; 5] = [
        "allow",
        "deny",
        "ask",
        "ask_allow_session",
        "ask_every_time",
    ];

    pub fn prompts_user(self) -> bool {
        matches!(
            self,
            PermissionAction::Ask
                | PermissionAction::AskAllowSession
                | PermissionAction::AskEveryTime
        )
    }

    pub fn accepts_session_reply(self) -> bool {
        matches!(
            self,
            PermissionAction::Ask | PermissionAction::AskAllowSession
        )
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum IntentKind {
    Delete,
    Write,
    Read,
    Network,
    Env,
}

impl IntentKind {
    pub const ALL: [&'static str; 5] = ["delete", "write", "read", "network", "env"];
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PolicyRule {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rule_id: Option<RuleId>,
    pub permission: String,
    pub pattern: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub intent: Option<IntentKind>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path_pattern: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recursive: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub force: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url_pattern: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub env_pattern: Option<String>,
    pub action: PermissionAction,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub on_block: Option<OnBlock>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OnBlock {
    EndTurn,
    Continue,
}

impl OnBlock {
    pub const ALL: [&'static str; 2] = ["end_turn", "continue"];
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PolicyControl {
    pub id: String,
    pub version: u32,
    #[serde(default)]
    pub params: serde_json::Map<String, serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub on_block: Option<OnBlock>,
}

pub const POLICY_BLOCK_LIMIT_MIN: u32 = 1;
pub const POLICY_BLOCK_LIMIT_MAX: u32 = 10;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PolicyBlock {
    pub default: OnBlock,
    pub allow_policy_override: bool,
    pub per_turn_limit: u32,
    pub per_session_limit: u32,
}
