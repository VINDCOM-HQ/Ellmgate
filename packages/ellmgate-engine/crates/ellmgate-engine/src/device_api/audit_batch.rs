use ellmgate_engine_api::client_audit::{ClientAuditKind, ClientAuditReason};
use serde::{Deserialize, Serialize};

pub(crate) const AUDIT_PATH: &str = "/api/v1/device/audit-events";
pub(crate) const REPORT_PATH: &str = "/api/v1/device/audit-reports";
pub(crate) const MAX_BATCH_SIZE: usize = 200;
const MAX_DEVICE_ID_LEN: usize = 128;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum AuditAgentType {
    Tui,
    Desktop,
    Vscode,
}

impl AuditAgentType {
    pub(crate) fn from_name(name: &str) -> Option<Self> {
        match name {
            "tui" => Some(Self::Tui),
            "desktop" => Some(Self::Desktop),
            "vscode" => Some(Self::Vscode),
            _ => None,
        }
    }

    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Self::Tui => "tui",
            Self::Desktop => "desktop",
            Self::Vscode => "vscode",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ToolCallCategory {
    ToolCall,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ToolCallAction {
    Allowed,
    Denied,
    AskApproved,
    AskRejected,
    Executed,
    RepeatedBlock,
    ElevatedRefused,
    ElevatedSession,
    TriggerFired,
    TriggerRefused,
    LoopStarted,
    LoopCandidate,
    LoopSelected,
    LoopFinished,
    LessonStored,
    LessonRefused,
    LessonRetired,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ToolCallOutcome {
    Success,
    Error,
    Cancelled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum RuleSource {
    Admin,
    User,
    Default,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct AuditActor {
    pub entra_object_id: String,
    pub email: String,
    pub display_name: String,
    pub roles: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct AuditMachine {
    pub hostname: String,
    pub os_version: String,
    pub agent_version: String,
    pub agent_type: AuditAgentType,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ToolCallDetails {
    pub session_id: String,
    pub tool_name: String,
    pub rule_source: RuleSource,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pattern: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outcome: Option<ToolCallOutcome>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub latency_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub class: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blocks: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub index: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost_micro_usd: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tokens: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ToolCallAuditEvent {
    pub event_id: u64,
    pub timestamp: String,
    pub tenant_id: String,
    pub actor: AuditActor,
    pub machine: AuditMachine,
    pub category: ToolCallCategory,
    pub action: ToolCallAction,
    pub details: ToolCallDetails,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ClientRecordCategory {
    Auth,
    Config,
    Security,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum SecurityMatchType {
    ClientCheck,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum SecuritySeverity {
    High,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum SecurityActionTaken {
    Block,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ClientRecordDetails {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<ClientAuditReason>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub match_type: Option<SecurityMatchType>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub severity: Option<SecuritySeverity>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action_taken: Option<SecurityActionTaken>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub first_sequence: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_sequence: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dropped_count: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ClientAuditRecord {
    pub event_id: u64,
    pub timestamp: String,
    pub tenant_id: String,
    pub actor: AuditActor,
    pub machine: AuditMachine,
    pub category: ClientRecordCategory,
    pub action: ClientAuditKind,
    pub details: ClientRecordDetails,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub(crate) enum DeviceAuditEvent {
    ToolCall(ToolCallAuditEvent),
    Client(ClientAuditRecord),
}

impl DeviceAuditEvent {
    pub(crate) fn machine(&self) -> &AuditMachine {
        match self {
            Self::ToolCall(event) => &event.machine,
            Self::Client(record) => &record.machine,
        }
    }

    pub(crate) fn event_id(&self) -> u64 {
        match self {
            Self::ToolCall(event) => event.event_id,
            Self::Client(record) => record.event_id,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct AuditBatchEntry {
    pub sequence: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub event: Option<DeviceAuditEvent>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub record: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct AuditBatch {
    pub device_id: String,
    pub agent_type: AuditAgentType,
    pub events: Vec<AuditBatchEntry>,
}

impl AuditBatch {
    pub(crate) fn is_valid(&self) -> bool {
        !self.device_id.is_empty()
            && self.device_id.len() <= MAX_DEVICE_ID_LEN
            && !self.events.is_empty()
            && self.events.len() <= MAX_BATCH_SIZE
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct AuditBatchAccepted {
    pub accepted: u64,
    pub duplicate: u64,
}
