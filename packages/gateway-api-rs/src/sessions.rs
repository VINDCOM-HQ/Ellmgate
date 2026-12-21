use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::common::{Instant, PageLimits, PageSizeOutOfRange, is_false};

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CreateSessionRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub persona_id: Option<Uuid>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SessionSummary {
    pub id: Uuid,
    pub title: String,
    pub tags: Vec<String>,
    pub model_id: Option<String>,
    pub provider_id: Option<String>,
    pub active_leaf_id: Option<Uuid>,
    pub archived_at: Option<Instant>,
    pub folder_id: Option<Uuid>,
    pub created_at: Instant,
    pub updated_at: Instant,
    #[serde(default, skip_serializing_if = "is_false")]
    pub sealed_content_unavailable: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub shared: bool,
    pub policy_hold: Option<PolicyHold>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum PolicyHoldReason {
    PolicyBlocked,
    PolicyBlockLimit,
    SessionLimit,
}

impl PolicyHoldReason {
    pub const ALL: [Self; 3] = [
        Self::PolicyBlocked,
        Self::PolicyBlockLimit,
        Self::SessionLimit,
    ];

    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::PolicyBlocked => "policy_blocked",
            Self::PolicyBlockLimit => "policy_block_limit",
            Self::SessionLimit => "session_limit",
        }
    }

    #[must_use]
    pub fn from_name(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|reason| reason.as_str() == name)
    }

    #[must_use]
    pub const fn needs_acknowledgement(self) -> bool {
        matches!(self, Self::SessionLimit)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PolicyHold {
    pub class: String,
    pub held_at: Instant,
    pub reason: PolicyHoldReason,
    pub acknowledgement_required: bool,
}

impl PolicyHold {
    #[must_use]
    pub fn new(class: String, held_at: Instant, reason: PolicyHoldReason) -> Self {
        Self {
            class,
            held_at,
            reason,
            acknowledgement_required: reason.needs_acknowledgement(),
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UpdateSessionRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_leaf_id: Option<Uuid>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archived: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tags: Option<Vec<String>>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    #[cfg_attr(feature = "schema", schemars(with = "Option<Uuid>"))]
    pub folder_id: Option<Option<Uuid>>,
}

impl UpdateSessionRequest {
    #[must_use]
    pub const fn is_empty(&self) -> bool {
        self.title.is_none()
            && self.active_leaf_id.is_none()
            && self.archived.is_none()
            && self.tags.is_none()
            && self.folder_id.is_none()
    }
}

fn present<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(deserializer).map(Some)
}

pub const SESSION_PAGE: PageLimits = PageLimits {
    default: 50,
    max: 200,
};

pub const MESSAGE_PAGE: PageLimits = PageLimits {
    default: 200,
    max: 500,
};

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SessionListQuery {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cursor: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(
        feature = "schema",
        schemars(range(min = 1, max = 200), extend("default" = 50))
    )]
    pub limit: Option<u32>,
}

impl SessionListQuery {
    pub fn page_size(&self) -> Result<u32, PageSizeOutOfRange> {
        SESSION_PAGE.size(self.limit)
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MessageListQuery {
    #[serde(default, skip_serializing_if = "is_false")]
    pub include_persona_names: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cursor: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(
        feature = "schema",
        schemars(range(min = 1, max = 500), extend("default" = 200))
    )]
    pub limit: Option<u32>,
}

impl MessageListQuery {
    pub fn page_size(&self) -> Result<u32, PageSizeOutOfRange> {
        MESSAGE_PAGE.size(self.limit)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "lowercase")]
pub enum MessageRole {
    User,
    Assistant,
    System,
}

impl MessageRole {
    #[must_use]
    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "user" => Some(Self::User),
            "assistant" => Some(Self::Assistant),
            "system" => Some(Self::System),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum ToolEventStatus {
    Done,
    Error,
}

impl ToolEventStatus {
    #[must_use]
    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "done" => Some(Self::Done),
            "error" => Some(Self::Error),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct AttachmentView {
    pub id: Uuid,
    pub filename: String,
    pub mime: String,
    pub size_bytes: i64,
    #[serde(default, skip_serializing_if = "is_false")]
    pub sealed_content_unavailable: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ToolEventView {
    pub id: Uuid,
    pub tool_call_id: String,
    pub tool_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subagent_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt: Option<String>,
    pub content: String,
    pub status: ToolEventStatus,
    pub created_at: Instant,
    #[serde(default, skip_serializing_if = "is_false")]
    pub sealed_content_unavailable: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct MessageView {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub persona_name: Option<String>,
    pub id: Uuid,
    pub parent_id: Option<Uuid>,
    pub role: MessageRole,
    pub content: String,
    pub model_id: Option<String>,
    pub provider_id: Option<String>,
    pub tokens_prompt: i32,
    pub tokens_completion: i32,
    pub created_at: Instant,
    #[serde(default, skip_serializing_if = "is_false")]
    pub sealed_content_unavailable: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<AttachmentView>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tool_events: Vec<ToolEventView>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SummarizeSessionRequest {
    pub provider_id: String,
    pub model_id: String,
    #[serde(default, skip_serializing_if = "is_false")]
    pub auto: bool,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "lowercase")]
pub enum SessionDownloadFormat {
    #[default]
    Markdown,
}

impl SessionDownloadFormat {
    #[must_use]
    pub const fn media_type(self) -> &'static str {
        match self {
            Self::Markdown => "text/markdown",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SessionDownload {
    pub session_id: Uuid,
    pub title: String,
    pub format: SessionDownloadFormat,
    pub media_type: String,
    pub exported_at: Instant,
    pub message_count: u32,
    pub content: String,
    #[serde(default, skip_serializing_if = "is_false")]
    pub sealed_content_unavailable: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SummarizeResult {
    pub compacted: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt_tokens_after: Option<u32>,
}
