use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::event_data::*;
use crate::harness::HarnessTriggerRanEvent;
use crate::improvement::ImprovementProgressEvent;

macro_rules! engine_events {
    ($($variant:ident => $name:literal : $data:ty),+ $(,)?) => {
        #[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
        #[serde(tag = "event", content = "data")]
        pub enum EngineEvent {
            $(
                #[serde(rename = $name)]
                $variant($data),
            )+
        }

        impl EngineEvent {
            pub const NAMES: &'static [&'static str] = &[$($name),+];

            pub fn name(&self) -> &'static str {
                match self {
                    $(Self::$variant(_) => $name,)+
                }
            }
        }
    };
}

engine_events! {
    StreamOpened => "stream.opened": StreamOpenedEvent,
    StreamResyncRequired => "stream.resync_required": StreamResyncRequiredEvent,
    WorkspaceChanged => "workspace.changed": WorkspaceChangedEvent,
    MessageChanged => "message.changed": MessageChangedEvent,
    MessageDeleted => "message.deleted": MessageDeletedEvent,
    MessageBlockChanged => "message.block.changed": MessageBlockChangedEvent,
    MessageBlockDeleted => "message.block.deleted": MessageBlockDeletedEvent,
    ApprovalRequested => "approval.requested": ApprovalRequestedEvent,
    ApprovalResolved => "approval.resolved": ApprovalResolvedEvent,
    SessionActivityChanged => "session.activity.changed": SessionActivityChangedEvent,
    SessionTurnFinished => "session.turn.finished": SessionTurnFinishedEvent,
    QuestionRequested => "question.requested": QuestionRequestedEvent,
    QuestionAnswered => "question.answered": QuestionAnsweredEvent,
    QuestionDismissed => "question.dismissed": QuestionDismissedEvent,
    SessionContextCompacted => "session.context.compacted": SessionContextCompactedEvent,
    WorkspaceFileChanged => "workspace.file.changed": WorkspaceFileChangedEvent,
    SessionPlanChanged => "session.plan.changed": SessionPlanChangedEvent,
    McpAuthorizationRequired => "mcp_server.authorization.required": McpAuthorizationRequiredEvent,
    SessionOpened => "session.opened": SessionOpenedEvent,
    SessionChanged => "session.changed": SessionChangedEvent,
    SessionRemoved => "session.removed": SessionRemovedEvent,
    SessionTurnFailed => "session.turn.failed": SessionTurnFailedEvent,
    BackgroundTaskFinished => "session.background_task.finished": BackgroundTaskFinishedEvent,
    BackgroundTaskFailed => "session.background_task.failed": BackgroundTaskFailedEvent,
    SessionSecretDetected => "session.secret.detected": SessionSecretDetectedEvent,
    SessionDlpRedacted => "session.dlp.redacted": SessionDlpRedactedEvent,
    SessionAttachmentsOmitted => "session.attachments.omitted": SessionAttachmentsOmittedEvent,
    SessionBudgetWarned => "session.budget.warned": SessionBudgetWarnedEvent,
    SessionPolicyBlocked => "session.policy_blocked": SessionPolicyBlockedEvent,
    ClientCommandRequested => "client.command.requested": ClientCommandRequestedEvent,
    TerminalCreated => "terminal.created": TerminalCreatedEvent,
    TerminalChanged => "terminal.changed": TerminalChangedEvent,
    TerminalExited => "terminal.exited": TerminalExitedEvent,
    TerminalDeleted => "terminal.deleted": TerminalDeletedEvent,
    WorktreeCreated => "worktree.created": WorktreeCreatedEvent,
    WorktreeCreationFailed => "worktree.creation.failed": WorktreeCreationFailedEvent,
    ProvisioningChanged => "provisioning.changed": ProvisioningChangedEvent,
    SignInExpired => "sign_in.expired": SignInExpiredEvent,
    UsageStatusChanged => "usage.status.changed": UsageStatusChangedEvent,
    WorkspaceInstructionsSynced => "workspace.instructions.synced": WorkspaceInstructionsSyncedEvent,
    SettingsChanged => "settings.changed": SettingsChangedEvent,
    ConsoleHeartbeatRefused => "console.heartbeat.refused": ConsoleHeartbeatRefusedEvent,
    ImprovementProgress => "improvement.progress": ImprovementProgressEvent,
    HarnessTriggerRan => "harness.trigger.ran": HarnessTriggerRanEvent,
}

impl EngineEvent {
    pub fn is_known(name: &str) -> bool {
        Self::NAMES.contains(&name)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EventFrame {
    pub event: String,
    pub workspace: Option<String>,
    pub data: Value,
}

impl EventFrame {
    pub fn new(workspace: Option<String>, event: &EngineEvent) -> Result<Self, serde_json::Error> {
        let data = match serde_json::to_value(event)? {
            Value::Object(fields) => fields
                .get("data")
                .cloned()
                .unwrap_or_else(|| Value::Object(Map::new())),
            _ => Value::Object(Map::new()),
        };
        Ok(Self {
            event: event.name().to_string(),
            workspace,
            data,
        })
    }

    pub fn decode(&self) -> Result<Option<EngineEvent>, serde_json::Error> {
        if !EngineEvent::is_known(&self.event) {
            return Ok(None);
        }
        let tagged = Value::Object(Map::from_iter([
            ("event".to_string(), Value::String(self.event.clone())),
            ("data".to_string(), self.data.clone()),
        ]));
        serde_json::from_value(tagged).map(Some)
    }
}
