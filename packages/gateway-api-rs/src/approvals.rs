use serde::{Deserialize, Serialize};

pub const ARGUMENTS_SUMMARY_MAX_CHARS: usize = 2000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ToolApprovalRequested {
    pub id: String,
    pub tool_name: String,
    pub server_name: String,
    pub arguments_summary: String,
    pub session_approval: bool,
    pub expires_at: crate::common::Instant,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum ToolApprovalOutcome {
    AllowedOnce,
    AllowedForSession,
    Denied,
    TimedOut,
}

impl ToolApprovalOutcome {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::AllowedOnce => "allowed_once",
            Self::AllowedForSession => "allowed_for_session",
            Self::Denied => "denied",
            Self::TimedOut => "timed_out",
        }
    }

    #[must_use]
    pub const fn allows(self) -> bool {
        matches!(self, Self::AllowedOnce | Self::AllowedForSession)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ToolApprovalResolved {
    pub id: String,
    pub outcome: ToolApprovalOutcome,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum ToolApprovalDecisionKind {
    AllowOnce,
    AllowAlways,
    Deny,
}

impl ToolApprovalDecisionKind {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::AllowOnce => "allow_once",
            Self::AllowAlways => "allow_always",
            Self::Deny => "deny",
        }
    }

    #[must_use]
    pub const fn outcome(self) -> ToolApprovalOutcome {
        match self {
            Self::AllowOnce => ToolApprovalOutcome::AllowedOnce,
            Self::AllowAlways => ToolApprovalOutcome::AllowedForSession,
            Self::Deny => ToolApprovalOutcome::Denied,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ToolApprovalDecision {
    pub decision: ToolApprovalDecisionKind,
}
