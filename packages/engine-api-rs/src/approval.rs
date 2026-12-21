use crate::common::{List, ToolCallRef};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalRequest {
    pub id: String,
    pub session_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub root_session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub probe: Option<crate::improvement::ProbeLabel>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub harness_check: Option<crate::harness::HarnessCheckLabel>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub harness_check_sub_agent: Option<crate::harness::HarnessCheckSubAgentLabel>,
    pub permission: String,
    pub patterns: Vec<String>,
    pub metadata: ApprovalMetadata,
    pub always_patterns: Vec<String>,
    #[serde(default)]
    pub allow_for_session: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub forced: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_call: Option<ToolCallRef>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ApprovalSeverity {
    Normal,
    Destructive,
    Forced,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ApprovalMetadata {
    pub mcp: bool,
    pub severity: ApprovalSeverity,
    pub session_approval: bool,
}

pub type ApprovalRequestList = List<ApprovalRequest>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ApprovalDecisionKind {
    AllowOnce,
    AllowAlways,
    Deny,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ApprovalDecision {
    pub decision: ApprovalDecisionKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub automated: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuestionChoice {
    pub label: String,
    pub description: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuestionItem {
    pub text: String,
    pub heading: String,
    pub choices: Vec<QuestionChoice>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allow_multiple: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allow_custom: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuestionPrompt {
    pub id: String,
    pub session_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub root_session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub probe: Option<crate::improvement::ProbeLabel>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub harness_check: Option<crate::harness::HarnessCheckLabel>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub harness_check_sub_agent: Option<crate::harness::HarnessCheckSubAgentLabel>,
    pub items: Vec<QuestionItem>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_call: Option<ToolCallRef>,
}

pub type QuestionPromptList = List<QuestionPrompt>;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct QuestionResponse {
    pub answers: Vec<Vec<String>>,
}
