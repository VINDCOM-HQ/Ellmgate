use std::path::{Path, PathBuf};

use ellmgate_engine_api::approval::*;
use ellmgate_engine_api::block::*;
use ellmgate_engine_api::catalog::*;
use ellmgate_engine_api::client_audit::*;
use ellmgate_engine_api::client_command::*;
use ellmgate_engine_api::common::*;
use ellmgate_engine_api::device_report::*;
use ellmgate_engine_api::enrollment::*;
use ellmgate_engine_api::errors::*;
use ellmgate_engine_api::event_data::*;
use ellmgate_engine_api::events::*;
use ellmgate_engine_api::harness::*;
use ellmgate_engine_api::improvement::*;
use ellmgate_engine_api::mcp::*;
use ellmgate_engine_api::memory::*;
use ellmgate_engine_api::message::*;
use ellmgate_engine_api::recovery_notice::*;
use ellmgate_engine_api::session::*;
use ellmgate_engine_api::session_export::*;
use ellmgate_engine_api::settings::*;
use ellmgate_engine_api::sub_agent::*;
use ellmgate_engine_api::terminal::*;
use ellmgate_engine_api::tool_metadata::*;
use ellmgate_engine_api::turn_error::*;
use ellmgate_engine_api::version::*;
use ellmgate_engine_api::workspace::*;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::Value;

pub struct TypedFrame {
    workspace: Option<String>,
    event: EngineEvent,
}

impl<'de> Deserialize<'de> for TypedFrame {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let frame = EventFrame::deserialize(deserializer)?;
        let event = frame
            .decode()
            .map_err(serde::de::Error::custom)?
            .ok_or_else(|| serde::de::Error::custom(format!("unknown event {}", frame.event)))?;
        Ok(Self {
            workspace: frame.workspace,
            event,
        })
    }
}

impl Serialize for TypedFrame {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        EventFrame::new(self.workspace.clone(), &self.event)
            .map_err(serde::ser::Error::custom)?
            .serialize(serializer)
    }
}

fn cycle<T: DeserializeOwned + Serialize>(value: &Value) -> Result<Value, String> {
    let typed: T = serde_json::from_value(value.clone()).map_err(|error| error.to_string())?;
    serde_json::to_value(&typed).map_err(|error| error.to_string())
}

macro_rules! schema_table {
    ($($name:literal => $ty:ty),+ $(,)?) => {
        pub const SCHEMAS: &[&str] = &[$($name),+];

        pub fn round_trip(schema: &str, value: &Value) -> Option<Result<Value, String>> {
            match schema {
                $($name => Some(cycle::<$ty>(value)),)+
                _ => None,
            }
        }
    };
}

schema_table! {
    "AgentMentionBlock" => MessageBlock,
    "AgentMentionBlockInput" => MessageBlockInput,
    "AgentProfile" => AgentProfile,
    "AgentProfileList" => AgentProfileList,
    "AgentSession" => AgentSession,
    "AppendPromptClientCommand" => ClientCommand,
    "ApplyPatchToolMetadata" => ToolMetadata,
    "ApprovalDecision" => ApprovalDecision,
    "ApprovalMetadata" => ApprovalMetadata,
    "ApprovalRequest" => ApprovalRequest,
    "ApprovalRequestList" => ApprovalRequestList,
    "ApprovalRequestedEvent" => ApprovalRequestedEvent,
    "ApprovalRequestedFrame" => TypedFrame,
    "ApprovalResolvedEvent" => ApprovalResolvedEvent,
    "ApprovalResolvedFrame" => TypedFrame,
    "AttachmentBlock" => MessageBlock,
    "AttachmentBlockInput" => MessageBlockInput,
    "AttachmentOrigin" => AttachmentOrigin,
    "BackgroundProcess" => BackgroundProcess,
    "BackgroundProcessList" => BackgroundProcessList,
    "BackgroundTaskFailedEvent" => BackgroundTaskFailedEvent,
    "BackgroundTaskFailedFrame" => TypedFrame,
    "BackgroundTaskFinishedEvent" => BackgroundTaskFinishedEvent,
    "BackgroundTaskFinishedFrame" => TypedFrame,
    "ChangeSummary" => ChangeSummary,
    "Checkpoint" => Checkpoint,
    "CheckpointList" => CheckpointList,
    "ChildSessionList" => ChildSessionList,
    "ClearPromptClientCommand" => ClientCommand,
    "ClientAuditAccepted" => ClientAuditAccepted,
    "ClientAuditEvent" => ClientAuditEvent,
    "ClientAuditEventBatch" => ClientAuditEventBatch,
    "ClientAuditKind" => ClientAuditKind,
    "ClientAuditReason" => ClientAuditReason,
    "ClientCommand" => ClientCommand,
    "ClientCommandRequest" => ClientCommandRequest,
    "ClientCommandRequestedEvent" => ClientCommandRequestedEvent,
    "ClientCommandRequestedFrame" => TypedFrame,
    "CompactSessionRequest" => CompactSessionRequest,
    "CompactionSettings" => CompactionSettings,
    "ConsoleHeartbeatRefusedEvent" => ConsoleHeartbeatRefusedEvent,
    "ConsoleHeartbeatRefusedFrame" => TypedFrame,
    "ContextCompactionBlock" => MessageBlock,
    "CreateCheckpointRequest" => CreateCheckpointRequest,
    "CreateSessionExportRequest" => CreateSessionExportRequest,
    "CreateSessionRequest" => CreateSessionRequest,
    "CreateTerminalRequest" => CreateTerminalRequest,
    "CreateWorktreeRequest" => CreateWorktreeRequest,
    "DelegationBlock" => MessageBlock,
    "DelegationBlockInput" => MessageBlockInput,
    "DepartmentAudience" => DepartmentAudience,
    "DeviceReport" => DeviceReport,
    "DeviceReportDetail" => DeviceReportDetail,
    "DeviceReportItem" => DeviceReportItem,
    "DeviceReportList" => DeviceReportList,
    "DiffStats" => DiffStats,
    "EditToolMetadata" => ToolMetadata,
    "EffectiveSettings" => EffectiveSettings,
    "EffortPolicy" => EffortPolicy,
    "EngineEventName" => String,
    "EngineVersionInfo" => EngineVersionInfo,
    "ExecutionStatus" => ExecutionStatus,
    "EnrollmentCompletionRequest" => EnrollmentCompletionRequest,
    "EnrollmentConfirmed" => EnrollmentConfirmed,
    "EnrollmentLinkStart" => EnrollmentStartRequest,
    "EnrollmentPrepared" => EnrollmentPrepared,
    "EnrollmentStartRequest" => EnrollmentStartRequest,
    "EnrollmentState" => EnrollmentState,
    "EnrollmentStatus" => EnrollmentStatus,
    "EnrollmentTokenStart" => EnrollmentStartRequest,
    "EnrollmentUnenrolled" => EnrollmentUnenrolled,
    "EnrollmentUserKeyStatus" => EnrollmentUserKeyStatus,
    "ErrorBody" => ErrorBody,
    "ErrorResponse" => ErrorResponse,
    "EventFrame" => TypedFrame,
    "FileChange" => FileChange,
    "FileChangeList" => FileChangeList,
    "FileChangesBlock" => MessageBlock,
    "FileOrigin" => AttachmentOrigin,
    "FilePatch" => FilePatch,
    "ForkSessionRequest" => ForkSessionRequest,
    "GlobToolMetadata" => ToolMetadata,
    "GrepToolMetadata" => ToolMetadata,
    "InstructionsBackup" => InstructionsBackup,
    "LicenseSummary" => LicenseSummary,
    "LineWindow" => LineWindow,
    "ListToolMetadata" => ToolMetadata,
    "ManagedInstructions" => ManagedInstructions,
    "McpAuthorizationRequiredEvent" => McpAuthorizationRequiredEvent,
    "McpAuthorizationRequiredFrame" => TypedFrame,
    "McpAuthorizationStarted" => McpAuthorizationStarted,
    "McpAuthorizationState" => McpAuthorizationState,
    "McpAuthorizationStatus" => McpAuthorizationStatus,
    "McpInventory" => McpInventory,
    "McpInventoryTool" => McpInventoryTool,
    "McpPendingAuthorization" => McpPendingAuthorization,
    "McpResourceInfo" => McpResourceInfo,
    "ManagedLogging" => ManagedLogging,
    "McpResourceList" => McpResourceList,
    "McpResourceOrigin" => AttachmentOrigin,
    "McpServerConnected" => McpServerState,
    "McpServerCredentialError" => McpServerState,
    "McpServerDisabled" => McpServerState,
    "McpServerFailed" => McpServerState,
    "McpServerList" => McpServerList,
    "McpServerNeedsAuthorization" => McpServerState,
    "McpServerNeedsClientRegistration" => McpServerState,
    "McpServerState" => McpServerState,
    "McpToolMetadata" => ToolMetadata,
    "MemoryDigest" => MemoryDigest,
    "MemoryDigestEntry" => MemoryDigestEntry,
    "MemoryFact" => MemoryFact,
    "MemoryList" => MemoryList,
    "MemoryStatus" => MemoryStatus,
    "HarnessLesson" => HarnessLesson,
    "HarnessLessonList" => HarnessLessonList,
    "LessonEvidence" => LessonEvidence,
    "LessonKind" => LessonKind,
    "LessonStatus" => LessonStatus,
    "LessonProvenance" => LessonProvenance,
    "LessonsCleared" => LessonsCleared,
    "ImprovementPhase" => ImprovementPhase,
    "ImprovementProbeStatus" => ImprovementProbeStatus,
    "ImprovementProgressEvent" => ImprovementProgressEvent,
    "ImprovementProgressFrame" => TypedFrame,
    "ProbeLabel" => ProbeLabel,
    "HarnessTriggerEvent" => HarnessTriggerEvent,
    "HarnessCheckLabel" => HarnessCheckLabel,
    "HarnessCheckSubAgentLabel" => HarnessCheckSubAgentLabel,
    "HarnessTriggerAction" => HarnessTriggerAction,
    "HarnessTriggerOutcome" => HarnessTriggerOutcome,
    "HarnessTriggerRanEvent" => HarnessTriggerRanEvent,
    "HarnessTriggerRanFrame" => TypedFrame,
    "TriggerResult" => TriggerResult,
    "TriggerResultList" => TriggerResultList,
    "UsageTotals" => UsageTotals,
    "PersonaUsage" => PersonaUsage,
    "SessionUsage" => SessionUsage,
    "SubAgentStatus" => SubAgentStatus,
    "SubAgentRun" => SubAgentRun,
    "SubAgentRunList" => SubAgentRunList,
    "ProbeProgress" => ProbeProgress,
    "MessageBlock" => MessageBlock,
    "MessageBlockChangedEvent" => MessageBlockChangedEvent,
    "MessageBlockChangedFrame" => TypedFrame,
    "MessageBlockDeletedEvent" => MessageBlockDeletedEvent,
    "MessageBlockDeletedFrame" => TypedFrame,
    "MessageBlockInput" => MessageBlockInput,
    "MessageChangedEvent" => MessageChangedEvent,
    "MessageChangedFrame" => TypedFrame,
    "MessageDeletedEvent" => MessageDeletedEvent,
    "MessageDeletedFrame" => TypedFrame,
    "MessageList" => MessageList,
    "Modalities" => Modalities,
    "ModelApi" => ModelApi,
    "ModelCapabilities" => ModelCapabilities,
    "ModelCost" => ModelCost,
    "ModelInfo" => ModelInfo,
    "ModelLimits" => ModelLimits,
    "ModelPricing" => ModelPricing,
    "ModelRef" => ModelRef,
    "ModelSuggestion" => ModelSuggestion,
    "OfficeWriteToolMetadata" => ToolMetadata,
    "OpenViewClientCommand" => ClientCommand,
    "PatchHunk" => PatchHunk,
    "PatchedFile" => PatchedFile,
    "PathList" => PathList,
    "PlanItem" => PlanItem,
    "PlanItemList" => PlanItemList,
    "PolicyHold" => PolicyHold,
    "PromptMessage" => SessionMessage,
    "PromptSummary" => PromptSummary,
    "ProviderInfo" => ProviderInfo,
    "ProviderList" => ProviderList,
    "ProvisioningChangedEvent" => ProvisioningChangedEvent,
    "ProvisioningChangedFrame" => TypedFrame,
    "ProvisioningResult" => ProvisioningResult,
    "QuestionAnsweredEvent" => QuestionAnsweredEvent,
    "QuestionAnsweredFrame" => TypedFrame,
    "QuestionChoice" => QuestionChoice,
    "QuestionDismissedEvent" => QuestionDismissedEvent,
    "QuestionDismissedFrame" => TypedFrame,
    "QuestionItem" => QuestionItem,
    "QuestionPrompt" => QuestionPrompt,
    "QuestionPromptList" => QuestionPromptList,
    "QuestionRequestedEvent" => QuestionRequestedEvent,
    "QuestionRequestedFrame" => TypedFrame,
    "QuestionResponse" => QuestionResponse,
    "QuestionToolMetadata" => ToolMetadata,
    "ReadToolMetadata" => ToolMetadata,
    "ReasoningBlock" => MessageBlock,
    "RecallMemoriesRequest" => RecallMemoriesRequest,
    "RecallToolMetadata" => ToolMetadata,
    "RecalledMemory" => RecalledMemory,
    "RecalledMemoryList" => RecalledMemoryList,
    "RememberToolMetadata" => ToolMetadata,
    "RecoveryNotice" => RecoveryNotice,
    "RecoveryNoticeList" => RecoveryNoticeList,
    "ReplyMessage" => SessionMessage,
    "RepositoryInstructions" => RepositoryInstructions,
    "RepositoryInstructionsState" => RepositoryInstructionsState,
    "RetryAttemptBlock" => MessageBlock,
    "RewindPreview" => RewindPreview,
    "RewindRequest" => RewindRequest,
    "RoutingCondition" => RoutingCondition,
    "RoutingRule" => RoutingRule,
    "RunCommandClientCommand" => ClientCommand,
    "RunShellCommandRequest" => RunShellCommandRequest,
    "RunSlashCommandRequest" => RunSlashCommandRequest,
    "SecretFinding" => SecretFinding,
    "SelectSessionClientCommand" => ClientCommand,
    "SendMessageRequest" => SendMessageRequest,
    "SessionActivity" => SessionActivity,
    "SessionActivityChangedEvent" => SessionActivityChangedEvent,
    "SessionActivityChangedFrame" => TypedFrame,
    "SessionActivityList" => SessionActivityList,
    "SessionBusy" => SessionActivity,
    "SessionChangedEvent" => SessionChangedEvent,
    "SessionChangedFrame" => TypedFrame,
    "SessionContextCompactedEvent" => SessionContextCompactedEvent,
    "SessionContextCompactedFrame" => TypedFrame,
    "SessionBudgetWarnedEvent" => SessionBudgetWarnedEvent,
    "SessionBudgetWarnedFrame" => TypedFrame,
    "SessionDlpRedactedEvent" => SessionDlpRedactedEvent,
    "SessionDlpRedactedFrame" => TypedFrame,
    "SessionAttachmentsOmittedEvent" => SessionAttachmentsOmittedEvent,
    "SessionAttachmentsOmittedFrame" => TypedFrame,
    "SessionExportAudience" => SessionExportAudience,
    "SessionExportAudienceCandidates" => SessionExportAudienceCandidates,
    "SessionExportAudienceCounts" => SessionExportAudienceCounts,
    "SessionExportAudienceDepartment" => SessionExportAudienceDepartment,
    "SessionExportAudienceFlags" => SessionExportAudienceFlags,
    "SessionExportAudienceRole" => SessionExportAudienceRole,
    "SessionExportAudienceUser" => SessionExportAudienceUser,
    "SessionExportList" => SessionExportList,
    "SessionExportOwner" => SessionExportOwner,
    "SessionExportPermissions" => SessionExportPermissions,
    "SessionExportPolicy" => SessionExportPolicy,
    "SessionExportPolicyStatus" => SessionExportPolicyStatus,
    "SessionExportPreview" => SessionExportPreview,
    "SessionExportPreviewRequest" => SessionExportPreviewRequest,
    "SessionExportProducer" => SessionExportProducer,
    "SessionExportReceipt" => SessionExportReceipt,
    "SessionExportRedaction" => SessionExportRedaction,
    "SessionExportRevocation" => SessionExportRevocation,
    "SessionExportStats" => SessionExportStats,
    "SessionExportSummary" => SessionExportSummary,
    "SessionExportSummaryStats" => SessionExportSummaryStats,
    "SessionIdle" => SessionActivity,
    "SessionList" => SessionList,
    "SessionMessage" => SessionMessage,
    "SessionOpenedEvent" => SessionOpenedEvent,
    "SessionOpenedFrame" => TypedFrame,
    "SessionPolicyBlockedEvent" => SessionPolicyBlockedEvent,
    "SessionPolicyBlockedFrame" => TypedFrame,
    "SessionPlanChangedEvent" => SessionPlanChangedEvent,
    "SessionPlanChangedFrame" => TypedFrame,
    "SessionRemovedEvent" => SessionRemovedEvent,
    "SessionRemovedFrame" => TypedFrame,
    "SessionRetrying" => SessionActivity,
    "SessionRewind" => SessionRewind,
    "SessionSearchHit" => SessionSearchHit,
    "SessionSearchMatch" => SessionSearchMatch,
    "SessionSearchPage" => SessionSearchPage,
    "SessionSearchRequest" => SessionSearchRequest,
    "SessionSearchToolMetadata" => ToolMetadata,
    "SessionSecretDetectedEvent" => SessionSecretDetectedEvent,
    "SessionSecretDetectedFrame" => TypedFrame,
    "SessionTurnFailedEvent" => SessionTurnFailedEvent,
    "SessionTurnFailedFrame" => TypedFrame,
    "SessionTurnFinishedEvent" => SessionTurnFinishedEvent,
    "SessionTurnFinishedFrame" => TypedFrame,
    "SettingsChangedEvent" => SettingsChangedEvent,
    "SettingsChangedFrame" => TypedFrame,
    "ShellToolMetadata" => ToolMetadata,
    "ShowNoticeClientCommand" => ClientCommand,
    "SignInCredential" => SignInCredential,
    "SignInExpiredEvent" => SignInExpiredEvent,
    "SignInExpiredFrame" => TypedFrame,
    "SignInSettings" => SignInSettings,
    "SignInStatus" => SignInStatus,
    "Skill" => Skill,
    "SkillList" => SkillList,
    "SlashCommand" => SlashCommand,
    "SlashCommandList" => SlashCommandList,
    "SteerTurnRequest" => SteerTurnRequest,
    "SteerTurnResult" => SteerTurnResult,
    "StepFinishedBlock" => MessageBlock,
    "StepStartedBlock" => MessageBlock,
    "StreamOpenedEvent" => StreamOpenedEvent,
    "StreamOpenedFrame" => TypedFrame,
    "StreamResyncRequiredEvent" => StreamResyncRequiredEvent,
    "StreamResyncRequiredFrame" => TypedFrame,
    "SubmitPromptClientCommand" => ClientCommand,
    "SymbolOrigin" => AttachmentOrigin,
    "SystemDiagnostics" => SystemDiagnostics,
    "SystemHealth" => SystemHealth,
    "TaskToolMetadata" => ToolMetadata,
    "TeammateOutcome" => TeammateOutcome,
    "TeammatesToolMetadata" => ToolMetadata,
    "Terminal" => Terminal,
    "TerminalChangedEvent" => TerminalChangedEvent,
    "TerminalChangedFrame" => TypedFrame,
    "TerminalCreatedEvent" => TerminalCreatedEvent,
    "TerminalCreatedFrame" => TypedFrame,
    "TerminalDeletedEvent" => TerminalDeletedEvent,
    "TerminalDeletedFrame" => TypedFrame,
    "TerminalExitedEvent" => TerminalExitedEvent,
    "TerminalExitedFrame" => TypedFrame,
    "TerminalExitedMessage" => TerminalServerMessage,
    "TerminalList" => TerminalList,
    "TerminalServerMessage" => TerminalServerMessage,
    "TerminalSize" => TerminalSize,
    "TextBlock" => MessageBlock,
    "TextBlockInput" => MessageBlockInput,
    "TextPosition" => TextPosition,
    "TextRange" => TextRange,
    "TextSearchMatch" => TextSearchMatch,
    "TextSearchMatchList" => TextSearchMatchList,
    "TextSearchSubmatch" => TextSearchSubmatch,
    "TextSpan" => TextSpan,
    "Timestamp" => u64,
    "TodoToolMetadata" => ToolMetadata,
    "TokenUsage" => TokenUsage,
    "ToolCallBlock" => MessageBlock,
    "ToolCallFailed" => ToolCallProgress,
    "ToolCallProgress" => ToolCallProgress,
    "ToolCallQueued" => ToolCallProgress,
    "ToolCallRef" => ToolCallRef,
    "ToolCallRunning" => ToolCallProgress,
    "ToolCallSucceeded" => ToolCallProgress,
    "ToolDescriptor" => ToolDescriptor,
    "ToolMetadata" => ToolMetadata,
    "ToolPage" => ToolPage,
    "ToolRule" => ToolRule,
    "ToolRuleEffect" => ToolRuleEffect,
    "ToolRuleSet" => ToolRuleSet,
    "TurnAccepted" => TurnAccepted,
    "TurnError" => TurnError,
    "TurnErrorCode" => TurnErrorCode,
    "TurnErrorDetails" => TurnErrorDetails,
    "TurnQuotaLimit" => TurnQuotaLimit,
    "QuotaErrorDetails" => QuotaErrorDetails,
    "ProviderErrorDetails" => ProviderErrorDetails,
    "UpstreamErrorDetails" => UpstreamErrorDetails,
    "DeviceKeyErrorDetails" => DeviceKeyErrorDetails,
    "LicenseBlockDetails" => LicenseBlockDetails,
    "TurnRefusalDetails" => TurnRefusalDetails,
    "UnsupportedBlock" => MessageBlock,
    "UpdateSessionRequest" => UpdateSessionRequest,
    "UpdateTerminalRequest" => UpdateTerminalRequest,
    "UpdateWorkspaceRequest" => UpdateWorkspaceRequest,
    "UsageStatusChangedEvent" => UsageStatusChangedEvent,
    "UsageStatusChangedFrame" => TypedFrame,
    "VcsState" => VcsState,
    "WorkingDirectory" => WorkingDirectory,
    "Workspace" => Workspace,
    "WorkspaceChangedEvent" => WorkspaceChangedEvent,
    "WorkspaceChangedFrame" => TypedFrame,
    "WorkspaceCommands" => WorkspaceCommands,
    "WorkspaceEntry" => WorkspaceEntry,
    "WorkspaceEntryList" => WorkspaceEntryList,
    "WorkspaceFileChange" => WorkspaceFileChange,
    "WorkspaceFileChangeList" => WorkspaceFileChangeList,
    "WorkspaceFileChangedEvent" => WorkspaceFileChangedEvent,
    "WorkspaceFileChangedFrame" => TypedFrame,
    "WorkspaceFileContent" => WorkspaceFileContent,
    "WorkspaceIcon" => WorkspaceIcon,
    "WorkspaceInstructions" => WorkspaceInstructions,
    "WorkspaceInstructionsSyncedEvent" => WorkspaceInstructionsSyncedEvent,
    "WorkspaceInstructionsSyncedFrame" => TypedFrame,
    "WorkspaceList" => WorkspaceList,
    "WorkspacePaths" => WorkspacePaths,
    "WorkspaceSnapshotBlock" => MessageBlock,
    "WorkspaceWorktree" => WorkspaceWorktree,
    "WorktreeCreatedEvent" => WorktreeCreatedEvent,
    "WorktreeCreatedFrame" => TypedFrame,
    "WorktreeCreationFailedEvent" => WorktreeCreationFailedEvent,
    "WorktreeCreationFailedFrame" => TypedFrame,
    "WorktreeList" => WorktreeList,
    "WorktreeRef" => WorktreeRef,
    "WriteToolMetadata" => ToolMetadata,
}

pub fn same_json(left: &Value, right: &Value) -> bool {
    match (left, right) {
        (Value::Number(a), Value::Number(b)) => match (a.as_f64(), b.as_f64()) {
            (Some(x), Some(y)) => x == y,
            _ => a == b,
        },
        (Value::Array(a), Value::Array(b)) => {
            a.len() == b.len() && a.iter().zip(b).all(|(x, y)| same_json(x, y))
        }
        (Value::Object(a), Value::Object(b)) => {
            a.len() == b.len()
                && a.iter()
                    .all(|(key, x)| b.get(key).is_some_and(|y| same_json(x, y)))
        }
        _ => left == right,
    }
}

pub struct Fixture {
    pub path: PathBuf,
    pub schema: String,
    pub value: Value,
}

pub fn load_fixtures(dir: &Path) -> Vec<Fixture> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut fixtures: Vec<Fixture> = entries
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "json"))
        .map(|path| {
            let name = path
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or_default()
                .to_string();
            let schema = name.split('.').next().unwrap_or_default().to_string();
            let text = std::fs::read_to_string(&path)
                .unwrap_or_else(|error| panic!("{} is unreadable: {error}", path.display()));
            let value = serde_json::from_str(&text)
                .unwrap_or_else(|error| panic!("{} is not JSON: {error}", path.display()));
            Fixture {
                path,
                schema,
                value,
            }
        })
        .collect();
    fixtures.sort_by(|a, b| a.path.cmp(&b.path));
    fixtures
}

pub fn check_fixtures(fixtures: &[Fixture]) -> Vec<String> {
    fixtures
        .iter()
        .filter_map(|fixture| {
            let label = fixture.path.display().to_string();
            match round_trip(&fixture.schema, &fixture.value) {
                None => Some(format!("{label}: no DTO for schema {}", fixture.schema)),
                Some(Err(error)) => Some(format!("{label}: {error}")),
                Some(Ok(output)) if !same_json(&output, &fixture.value) => Some(format!(
                    "{label}: round trip changed the payload to {output}"
                )),
                Some(Ok(_)) => None,
            }
        })
        .collect()
}
