use serde::{Deserialize, Serialize};

use crate::common::List;
use crate::timestamp::Timestamp;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HarnessTriggerEvent {
    FileChanged,
    SubagentFinished,
    CheckFailed,
    BeforeFinish,
}

impl HarnessTriggerEvent {
    pub const ALL: [Self; 4] = [
        Self::FileChanged,
        Self::SubagentFinished,
        Self::CheckFailed,
        Self::BeforeFinish,
    ];

    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::FileChanged => "file_changed",
            Self::SubagentFinished => "subagent_finished",
            Self::CheckFailed => "check_failed",
            Self::BeforeFinish => "before_finish",
        }
    }

    #[must_use]
    pub fn from_name(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|event| event.as_str() == name)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessCheckLabel {
    pub script: String,
    pub event: HarnessTriggerEvent,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessCheckSubAgentLabel {
    pub persona: String,
    pub event: HarnessTriggerEvent,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HarnessTriggerAction {
    RunScript,
    DelegateCheck,
    Remind,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HarnessTriggerOutcome {
    Passed,
    Failed,
    Delegated,
    Reminded,
    Rejected,
    Denied,
    Stopped,
    NotRun,
    Limit,
    UnknownScript,
    DigestMismatch,
    StageFailed,
    UnsupportedShell,
    DelegationRefused,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HarnessTriggerRanEvent {
    pub result_id: String,
    pub session_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub root_session_id: Option<String>,
    pub event: HarnessTriggerEvent,
    pub action: HarnessTriggerAction,
    pub name: String,
    pub outcome: HarnessTriggerOutcome,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub child_session_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TriggerResult {
    #[serde(flatten)]
    pub ran: HarnessTriggerRanEvent,
    pub created_at: Timestamp,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message_id: Option<String>,
}

pub type TriggerResultList = List<TriggerResult>;
