use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PermissionAction {
    Allow,
    Deny,
    Ask,
    AskAllowSession,
}

impl PermissionAction {
    pub const ALL: [&'static str; 4] = ["allow", "deny", "ask", "ask_allow_session"];

    pub fn prompts_user(self) -> bool {
        matches!(
            self,
            PermissionAction::Ask | PermissionAction::AskAllowSession
        )
    }

    pub fn accepts_session_reply(self) -> bool {
        matches!(self, PermissionAction::AskAllowSession)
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
}
