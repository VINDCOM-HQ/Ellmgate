use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

pub use crate::turn_failure::{SubagentFailureCode, TaskArgumentField, TurnFailureCode};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TextDelta {
    pub content: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ReasoningDelta {
    pub thinking: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ToolCallRequested {
    pub id: String,
    pub name: String,
    pub arguments: String,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TurnUsage {
    pub prompt_tokens: u32,
    pub completion_tokens: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning_tokens: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cache_read_tokens: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cache_write_tokens: Option<u32>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct RateLimitSnapshot {
    pub remaining_tokens: Option<u64>,
    pub limit_tokens: Option<u64>,
    pub reset_tokens_ms: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TurnFinished {
    pub finish_reason: TurnFinishReason,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub assistant_message_id: Option<uuid::Uuid>,
    pub refusal_class: Option<String>,
    pub policy_hold: Option<crate::sessions::PolicyHold>,
}

impl TurnFinished {
    #[must_use]
    pub const fn with_reason(finish_reason: TurnFinishReason) -> Self {
        Self {
            finish_reason,
            assistant_message_id: None,
            refusal_class: None,
            policy_hold: None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum TurnFinishReason {
    Stop,
    Length,
    ToolCalls,
    ContentFilter,
    PolicyBlocked,
    PolicyBlockLimit,
}

impl TurnFinishReason {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Stop => "stop",
            Self::Length => "length",
            Self::ToolCalls => "tool_calls",
            Self::ContentFilter => "content_filter",
            Self::PolicyBlocked => "policy_blocked",
            Self::PolicyBlockLimit => "policy_block_limit",
        }
    }

    #[must_use]
    pub const fn openai_str(self) -> &'static str {
        match self {
            Self::PolicyBlocked | Self::PolicyBlockLimit => "stop",
            other => other.as_str(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "lowercase")]
pub enum QuotaLimitKind {
    Tokens,
    Cost,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct QuotaLimit {
    pub name: Option<String>,
    pub kind: QuotaLimitKind,
    pub blocked_until: Option<crate::common::Instant>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TurnFailed {
    pub code: TurnFailureCode,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<QuotaLimit>,
}

impl TurnFailed {
    #[must_use]
    pub fn of(code: TurnFailureCode) -> Self {
        Self {
            code,
            message: code.message().to_string(),
            limit: None,
        }
    }

    #[must_use]
    pub fn quota(limit: QuotaLimit) -> Self {
        Self {
            limit: Some(limit),
            ..Self::of(TurnFailureCode::QuotaExceeded)
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ContextCompacted {
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ProviderRetried {
    pub stage: ProviderRetryStage,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum ProviderRetryStage {
    Waiting,
    Reopened,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "lowercase")]
pub enum ToolRunStatus {
    Done,
    Error,
}

impl ToolRunStatus {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Done => "done",
            Self::Error => "error",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ToolStarted {
    pub id: String,
    pub tool_name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ToolEnded {
    pub id: String,
    pub tool_name: String,
    pub status: ToolRunStatus,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SubagentStarted {
    pub id: String,
    pub subagent_type: String,
    pub description: String,
    pub prompt: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SubagentDelta {
    pub id: String,
    pub content: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SubagentDone {
    pub id: String,
    pub status: ToolRunStatus,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SubagentFailed {
    pub id: String,
    pub code: SubagentFailureCode,
    pub message: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub missing_fields: Vec<TaskArgumentField>,
}

impl SubagentFailed {
    #[must_use]
    pub fn of(id: impl Into<String>, code: SubagentFailureCode) -> Self {
        Self {
            id: id.into(),
            code,
            message: code.message().to_string(),
            missing_fields: Vec::new(),
        }
    }

    #[must_use]
    pub fn invalid_arguments(
        id: impl Into<String>,
        missing_fields: Vec<TaskArgumentField>,
    ) -> Self {
        Self {
            missing_fields,
            ..Self::of(id, SubagentFailureCode::InvalidArguments)
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum BudgetScope {
    Tenant,
    IntegrationKey,
    User,
    Role,
    Department,
}

impl BudgetScope {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Tenant => "tenant",
            Self::IntegrationKey => "integration_key",
            Self::User => "user",
            Self::Role => "role",
            Self::Department => "department",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum BudgetPeriod {
    Daily,
    Monthly,
}

impl BudgetPeriod {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Daily => "daily",
            Self::Monthly => "monthly",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum BudgetLimitKind {
    Requests,
    Tokens,
    Cost,
}

impl BudgetLimitKind {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Requests => "requests",
            Self::Tokens => "tokens",
            Self::Cost => "cost",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct BudgetWarned {
    pub scope: BudgetScope,
    pub period: BudgetPeriod,
    pub limit: BudgetLimitKind,
    pub period_start: crate::common::Instant,
}

macro_rules! turn_events {
    ($($variant:ident => $name:literal : $data:ty),+ $(,)?) => {
        #[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
        #[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
        #[serde(tag = "event", content = "data", deny_unknown_fields)]
        pub enum TurnEvent {
            $(
                #[serde(rename = $name)]
                $variant($data),
            )+
        }

        impl TurnEvent {
            pub const NAMES: &'static [&'static str] = &[$($name),+];

            #[must_use]
            pub const fn name(&self) -> &'static str {
                match self {
                    $(Self::$variant(_) => $name,)+
                }
            }

            pub fn data_json(&self) -> Result<String, serde_json::Error> {
                match self {
                    $(Self::$variant(data) => serde_json::to_string(data),)+
                }
            }
        }
    };
}

turn_events! {
    Delta => "turn.text.appended": TextDelta,
    Reasoning => "turn.reasoning.appended": ReasoningDelta,
    ToolCall => "turn.tool_call.requested": ToolCallRequested,
    Usage => "turn.usage.reported": TurnUsage,
    RateLimit => "turn.rate_limit.reported": RateLimitSnapshot,
    Done => "turn.finished": TurnFinished,
    Error => "turn.failed": TurnFailed,
    Compaction => "session.context.compacted": ContextCompacted,
    ProviderRetry => "turn.provider.retried": ProviderRetried,
    ToolStart => "turn.tool.started": ToolStarted,
    ToolEnd => "turn.tool.finished": ToolEnded,
    SubagentStart => "subagent.started": SubagentStarted,
    SubagentDelta => "subagent.text.appended": SubagentDelta,
    SubagentDone => "subagent.finished": SubagentDone,
    SubagentError => "subagent.failed": SubagentFailed,
    BudgetWarning => "turn.budget.warned": BudgetWarned,
    ApprovalRequested => "turn.approval.requested": crate::approvals::ToolApprovalRequested,
    ApprovalResolved => "turn.approval.resolved": crate::approvals::ToolApprovalResolved,
}

#[derive(Debug)]
pub enum TurnEventDecodeError {
    UnknownEvent(String),
    InvalidData(serde_json::Error),
}

impl std::fmt::Display for TurnEventDecodeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::UnknownEvent(_) => f.write_str("the turn stream sent an unknown event"),
            Self::InvalidData(_) => {
                f.write_str("the turn stream sent an event that does not match its schema")
            }
        }
    }
}

impl std::error::Error for TurnEventDecodeError {}

impl TurnEvent {
    pub const TERMINAL_NAMES: &'static [&'static str] = &["turn.finished", "turn.failed"];

    pub const NOTICE_SUFFIX: &'static str = ".warned";

    #[must_use]
    pub fn is_notice(name: &str) -> bool {
        let Some(topic) = name.strip_suffix(Self::NOTICE_SUFFIX) else {
            return false;
        };
        !topic.is_empty()
            && topic.split('.').all(|segment| {
                segment.starts_with(|first: char| first.is_ascii_lowercase())
                    && segment
                        .chars()
                        .all(|part| part.is_ascii_lowercase() || part == '_')
            })
    }

    #[must_use]
    pub fn is_terminal(name: &str) -> bool {
        Self::TERMINAL_NAMES.contains(&name)
    }

    #[must_use]
    pub fn is_known(name: &str) -> bool {
        Self::NAMES.contains(&name)
    }

    pub fn decode(event: &str, data: &str) -> Result<Self, TurnEventDecodeError> {
        if !Self::is_known(event) {
            return Err(TurnEventDecodeError::UnknownEvent(event.to_string()));
        }
        let data: Value = serde_json::from_str(data).map_err(TurnEventDecodeError::InvalidData)?;
        let tagged = Value::Object(Map::from_iter([
            (String::from("event"), Value::String(event.to_string())),
            (String::from("data"), data),
        ]));
        serde_json::from_value(tagged).map_err(TurnEventDecodeError::InvalidData)
    }
}
