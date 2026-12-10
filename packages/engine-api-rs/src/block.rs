use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;

use crate::common::{JsonObject, ModelRef, TokenUsage};
use crate::message::TurnError;
use crate::timestamp::Timestamp;
use crate::tool_metadata::ToolMetadata;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextSpan {
    pub value: String,
    pub start: u64,
    pub end: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextPosition {
    pub line: u64,
    pub character: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextRange {
    pub start: TextPosition,
    pub end: TextPosition,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileOrigin {
    pub path: String,
    pub excerpt: TextSpan,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SymbolOrigin {
    pub path: String,
    pub range: TextRange,
    pub name: String,
    pub symbol_kind: u64,
    pub excerpt: TextSpan,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpResourceOrigin {
    pub server_name: String,
    pub uri: String,
    pub excerpt: TextSpan,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AttachmentOrigin {
    File(FileOrigin),
    Symbol(SymbolOrigin),
    McpResource(McpResourceOrigin),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCallQueued {
    pub input: JsonObject,
    pub raw_input: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCallRunning {
    pub input: JsonObject,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    pub started_at: Timestamp,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCallSucceeded {
    pub input: JsonObject,
    pub output: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub metadata: Option<ToolMetadata>,
    pub started_at: Timestamp,
    pub ended_at: Timestamp,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compacted_at: Option<Timestamp>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attachments: Option<Vec<ToolAttachment>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ToolAttachment {
    Attachment(AttachmentBlock),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolFailure {
    Error,
    PermissionRejected,
    PermissionDenied,
    QuestionDismissed,
    PolicyDenied,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RefusalSource {
    Organisation,
    Agent,
    BuiltIn,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RefusalClass {
    FileDelete,
    FileWrite,
    FilePermission,
    FileRead,
    NetworkOutbound,
    NetworkListen,
    ProcessControl,
    PackageInstall,
    SystemAdmin,
    PrivilegeEscalation,
    ArbitraryCode,
    ContainerExec,
    GitDestructive,
    DestructiveIo,
    DiskWriteBulk,
    Opaque,
    ReadOnly,
    NoShell,
    Command,
    Tool,
    ElevatedExecution,
}

impl RefusalClass {
    pub const ALL: [RefusalClass; 21] = [
        Self::FileDelete,
        Self::FileWrite,
        Self::FilePermission,
        Self::FileRead,
        Self::NetworkOutbound,
        Self::NetworkListen,
        Self::ProcessControl,
        Self::PackageInstall,
        Self::SystemAdmin,
        Self::PrivilegeEscalation,
        Self::ArbitraryCode,
        Self::ContainerExec,
        Self::GitDestructive,
        Self::DestructiveIo,
        Self::DiskWriteBulk,
        Self::Opaque,
        Self::ReadOnly,
        Self::NoShell,
        Self::Command,
        Self::Tool,
        Self::ElevatedExecution,
    ];

    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::FileDelete => "file_delete",
            Self::FileWrite => "file_write",
            Self::FilePermission => "file_permission",
            Self::FileRead => "file_read",
            Self::NetworkOutbound => "network_outbound",
            Self::NetworkListen => "network_listen",
            Self::ProcessControl => "process_control",
            Self::PackageInstall => "package_install",
            Self::SystemAdmin => "system_admin",
            Self::PrivilegeEscalation => "privilege_escalation",
            Self::ArbitraryCode => "arbitrary_code",
            Self::ContainerExec => "container_exec",
            Self::GitDestructive => "git_destructive",
            Self::DestructiveIo => "destructive_io",
            Self::DiskWriteBulk => "disk_write_bulk",
            Self::Opaque => "opaque",
            Self::ReadOnly => "read_only",
            Self::NoShell => "no_shell",
            Self::Command => "command",
            Self::Tool => "tool",
            Self::ElevatedExecution => "elevated_execution",
        }
    }

    #[must_use]
    pub fn from_name(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|class| class.as_str() == name)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCallFailed {
    pub input: JsonObject,
    pub error_message: String,
    pub failure: ToolFailure,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub feedback: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refusal_source: Option<RefusalSource>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refusal_class: Option<RefusalClass>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub policy_detail: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub metadata: Option<ToolMetadata>,
    pub started_at: Timestamp,
    pub ended_at: Timestamp,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum ToolCallProgress {
    Queued(ToolCallQueued),
    Running(ToolCallRunning),
    Succeeded(ToolCallSucceeded),
    Failed(ToolCallFailed),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextBlock {
    pub id: String,
    pub session_id: String,
    pub message_id: String,
    pub order: u64,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub synthetic: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ignored: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_at: Option<Timestamp>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<Timestamp>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReasoningBlock {
    pub id: String,
    pub session_id: String,
    pub message_id: String,
    pub order: u64,
    pub text: String,
    pub started_at: Timestamp,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<Timestamp>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentBlock {
    pub id: String,
    pub session_id: String,
    pub message_id: String,
    pub order: u64,
    pub media_type: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_name: Option<String>,
    pub url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<AttachmentOrigin>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCallBlock {
    pub id: String,
    pub session_id: String,
    pub message_id: String,
    pub order: u64,
    pub call_id: String,
    pub tool_name: String,
    pub executor: ToolExecutor,
    pub progress: ToolCallProgress,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolExecutor {
    Engine,
    Gateway,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StepStartedBlock {
    pub id: String,
    pub session_id: String,
    pub message_id: String,
    pub order: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub snapshot_ref: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FinishReason {
    Stop,
    Length,
    ToolCalls,
    ContentFilter,
    PolicyBlocked,
    PolicyBlockLimit,
    Unknown,
}

impl FinishReason {
    #[must_use]
    pub fn from_reported(value: &str) -> Self {
        match value {
            "stop" => Self::Stop,
            "length" => Self::Length,
            "tool_calls" => Self::ToolCalls,
            "content_filter" => Self::ContentFilter,
            "policy_blocked" => Self::PolicyBlocked,
            "policy_block_limit" => Self::PolicyBlockLimit,
            _ => Self::Unknown,
        }
    }

    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Stop => "stop",
            Self::Length => "length",
            Self::ToolCalls => "tool_calls",
            Self::ContentFilter => "content_filter",
            Self::PolicyBlocked => "policy_blocked",
            Self::PolicyBlockLimit => "policy_block_limit",
            Self::Unknown => "unknown",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StepFinishedBlock {
    pub id: String,
    pub session_id: String,
    pub message_id: String,
    pub order: u64,
    pub finish_reason: FinishReason,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub snapshot_ref: Option<String>,
    pub cost: f64,
    pub usage: TokenUsage,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSnapshotBlock {
    pub id: String,
    pub session_id: String,
    pub message_id: String,
    pub order: u64,
    pub snapshot_ref: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileChangesBlock {
    pub id: String,
    pub session_id: String,
    pub message_id: String,
    pub order: u64,
    pub snapshot_ref: String,
    pub paths: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentMentionBlock {
    pub id: String,
    pub session_id: String,
    pub message_id: String,
    pub order: u64,
    pub agent_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mention: Option<TextSpan>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DelegationBlock {
    pub id: String,
    pub session_id: String,
    pub message_id: String,
    pub order: u64,
    pub prompt: String,
    pub description: String,
    pub agent_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<ModelRef>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command_name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RetryAttemptBlock {
    pub id: String,
    pub session_id: String,
    pub message_id: String,
    pub order: u64,
    pub attempt: u64,
    pub error: TurnError,
    pub created_at: Timestamp,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextCompactionBlock {
    pub id: String,
    pub session_id: String,
    pub message_id: String,
    pub order: u64,
    pub automatic: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnsupportedBlock {
    pub id: String,
    pub session_id: String,
    pub message_id: String,
    pub order: u64,
    pub source_type: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum MessageBlock {
    Text(TextBlock),
    Reasoning(ReasoningBlock),
    Attachment(AttachmentBlock),
    ToolCall(ToolCallBlock),
    StepStarted(StepStartedBlock),
    StepFinished(StepFinishedBlock),
    WorkspaceSnapshot(WorkspaceSnapshotBlock),
    FileChanges(FileChangesBlock),
    AgentMention(AgentMentionBlock),
    Delegation(DelegationBlock),
    RetryAttempt(RetryAttemptBlock),
    ContextCompaction(ContextCompactionBlock),
    Unsupported(UnsupportedBlock),
}

impl MessageBlock {
    pub const TYPES: [&'static str; 13] = [
        "text",
        "reasoning",
        "attachment",
        "tool_call",
        "step_started",
        "step_finished",
        "workspace_snapshot",
        "file_changes",
        "agent_mention",
        "delegation",
        "retry_attempt",
        "context_compaction",
        "unsupported",
    ];

    pub fn type_name(&self) -> &'static str {
        match self {
            Self::Text(_) => "text",
            Self::Reasoning(_) => "reasoning",
            Self::Attachment(_) => "attachment",
            Self::ToolCall(_) => "tool_call",
            Self::StepStarted(_) => "step_started",
            Self::StepFinished(_) => "step_finished",
            Self::WorkspaceSnapshot(_) => "workspace_snapshot",
            Self::FileChanges(_) => "file_changes",
            Self::AgentMention(_) => "agent_mention",
            Self::Delegation(_) => "delegation",
            Self::RetryAttempt(_) => "retry_attempt",
            Self::ContextCompaction(_) => "context_compaction",
            Self::Unsupported(_) => "unsupported",
        }
    }

    pub fn from_value(value: Value) -> Result<Self, serde_json::Error> {
        let kind = value
            .get("type")
            .and_then(Value::as_str)
            .map(str::to_string)
            .ok_or_else(|| <serde_json::Error as serde::de::Error>::missing_field("type"))?;
        decode_block(&kind, value)
    }
}

fn decode_block(kind: &str, value: Value) -> Result<MessageBlock, serde_json::Error> {
    use serde_json::from_value;
    Ok(match kind {
        "text" => MessageBlock::Text(from_value(value)?),
        "reasoning" => MessageBlock::Reasoning(from_value(value)?),
        "attachment" => MessageBlock::Attachment(from_value(value)?),
        "tool_call" => MessageBlock::ToolCall(from_value(value)?),
        "step_started" => MessageBlock::StepStarted(from_value(value)?),
        "step_finished" => MessageBlock::StepFinished(from_value(value)?),
        "workspace_snapshot" => MessageBlock::WorkspaceSnapshot(from_value(value)?),
        "file_changes" => MessageBlock::FileChanges(from_value(value)?),
        "agent_mention" => MessageBlock::AgentMention(from_value(value)?),
        "delegation" => MessageBlock::Delegation(from_value(value)?),
        "retry_attempt" => MessageBlock::RetryAttempt(from_value(value)?),
        "context_compaction" => MessageBlock::ContextCompaction(from_value(value)?),
        "unsupported" => MessageBlock::Unsupported(from_value(value)?),
        other => MessageBlock::Unsupported(unsupported_from(other, value)?),
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BlockHeader {
    id: String,
    session_id: String,
    message_id: String,
    order: u64,
}

fn unsupported_from(kind: &str, value: Value) -> Result<UnsupportedBlock, serde_json::Error> {
    let header: BlockHeader = serde_json::from_value(value)?;
    Ok(UnsupportedBlock {
        id: header.id,
        session_id: header.session_id,
        message_id: header.message_id,
        order: header.order,
        source_type: kind.to_string(),
    })
}

impl<'de> Deserialize<'de> for MessageBlock {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = Value::deserialize(deserializer)?;
        Self::from_value(value).map_err(serde::de::Error::custom)
    }
}
