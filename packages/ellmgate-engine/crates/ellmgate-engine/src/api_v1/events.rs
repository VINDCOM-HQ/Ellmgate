use ellmgate_engine_api::approval::ApprovalDecisionKind;
use ellmgate_engine_api::event_data::{
    BackgroundTaskFailedEvent, BackgroundTaskFailureCode, BackgroundTaskFinishedEvent,
    ConsoleHeartbeatRefusedEvent, FileWatchChange, InstructionsSyncAction,
    McpAuthorizationRequiredEvent, MessageBlockChangedEvent, MessageBlockDeletedEvent,
    MessageChangedEvent, MessageDeletedEvent, ProvisioningChangedEvent, QuestionAnsweredEvent,
    QuestionDismissedEvent, QuestionRequestedEvent, SecretFinding, SessionActivityChangedEvent,
    SessionAttachmentsOmittedEvent, SessionBudgetWarnedEvent, SessionDlpRedactedEvent,
    SessionEnvelope, SessionExpiryReason, SessionPlanChangedEvent, SessionPolicyBlockedEvent,
    SessionRef, SessionSecretDetectedEvent, SessionTurnFailedEvent, SettingsChangedEvent,
    SignInExpiredCode, SignInExpiredEvent, StreamOpenedEvent, StreamResyncRequiredEvent,
    TerminalDeletedEvent, TerminalEnvelope, TerminalExitedEvent, UsageStatusChangedEvent,
    WorkspaceChangedEvent, WorkspaceFileChangedEvent, WorkspaceInstructionsSyncedEvent,
    WorktreeCreatedEvent, WorktreeCreationFailedEvent,
};
use ellmgate_engine_api::session::{SessionActivity, SessionBusy, SessionIdle, SessionRetrying};
use ellmgate_engine_api::{EngineEvent, EventFrame, Timestamp};
use serde_json::Value;

use super::map::fields::{number, opt_bool, opt_text, text, typed};
use super::map::{block, message, resources, session};
use crate::event_kind::EventKind;

fn info(properties: &Value) -> &Value {
    properties.get("info").unwrap_or(properties)
}

fn session_id(properties: &Value) -> String {
    text(properties, "sessionId")
}

fn timestamp(value: &Value, key: &str) -> Option<Timestamp> {
    match value.get(key)? {
        Value::Number(number) => number.as_u64().map(Timestamp::from_millis),
        Value::String(text) => Timestamp::parse(text).ok(),
        _ => None,
    }
}

pub(crate) fn activity(session_id: String, status: &Value) -> SessionActivity {
    match status.get("type").and_then(Value::as_str) {
        Some("busy") => SessionActivity::Busy(SessionBusy { session_id }),
        Some("retry") => SessionActivity::Retrying(SessionRetrying {
            session_id,
            attempt: number(status, "attempt"),
            message: text(status, "message"),
            next_attempt_at: Timestamp::from_millis(number(status, "next")),
        }),
        _ => SessionActivity::Idle(SessionIdle { session_id }),
    }
}

fn decision(reply: &str) -> ApprovalDecisionKind {
    match reply {
        "once" => ApprovalDecisionKind::AllowOnce,
        "always" => ApprovalDecisionKind::AllowAlways,
        _ => ApprovalDecisionKind::Deny,
    }
}

fn answers(properties: &Value) -> Vec<Vec<String>> {
    properties
        .get("answers")
        .and_then(Value::as_array)
        .map(|rows| {
            rows.iter()
                .map(|row| {
                    row.as_array()
                        .map(|labels| {
                            labels
                                .iter()
                                .filter_map(Value::as_str)
                                .map(str::to_string)
                                .collect()
                        })
                        .unwrap_or_default()
                })
                .collect()
        })
        .unwrap_or_default()
}

fn file_change(properties: &Value) -> FileWatchChange {
    match properties.get("event").and_then(Value::as_str) {
        Some("add") => FileWatchChange::Added,
        Some("unlink") => FileWatchChange::Removed,
        _ => FileWatchChange::Changed,
    }
}

fn sync_action(properties: &Value) -> InstructionsSyncAction {
    match properties.get("action").and_then(Value::as_str) {
        Some("created") => InstructionsSyncAction::Created,
        Some("replaced") => InstructionsSyncAction::Replaced,
        Some("updated") => InstructionsSyncAction::Updated,
        _ => InstructionsSyncAction::Failed,
    }
}

fn findings(properties: &Value) -> Vec<SecretFinding> {
    properties
        .get("findings")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    Some(SecretFinding {
                        kind: serde_json::from_value(item.get("kind")?.clone()).ok()?,
                        severity: ellmgate_engine_api::event_data::SecretSeverity::parse(&text(
                            item, "severity",
                        ))?,
                        line: number(item, "line"),
                        occurrences: number(item, "occurrences"),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

fn expiry_reason(properties: &Value) -> SessionExpiryReason {
    match properties.get("reason").and_then(Value::as_str) {
        Some("absolute") => SessionExpiryReason::Absolute,
        _ => SessionExpiryReason::Idle,
    }
}

fn session_event(properties: &Value) -> SessionEnvelope {
    SessionEnvelope {
        session: session::session(info(properties)),
    }
}

fn message_events(kind: EventKind, properties: &Value) -> Option<EngineEvent> {
    Some(match kind {
        EventKind::MessageChanged => EngineEvent::MessageChanged(MessageChangedEvent {
            message: message::message(info(properties), None),
        }),
        EventKind::MessageDeleted => EngineEvent::MessageDeleted(MessageDeletedEvent {
            session_id: session_id(properties),
            message_id: text(properties, "messageId"),
        }),
        EventKind::MessageBlockChanged => {
            EngineEvent::MessageBlockChanged(MessageBlockChangedEvent {
                block: block::block(properties.get("part")?),
                text_delta: opt_text(properties, "delta"),
            })
        }
        EventKind::MessageBlockDeleted => {
            EngineEvent::MessageBlockDeleted(MessageBlockDeletedEvent {
                session_id: session_id(properties),
                message_id: text(properties, "messageId"),
                block_id: text(properties, "partId"),
            })
        }
        _ => return None,
    })
}

fn session_events(kind: EventKind, properties: &Value) -> Option<EngineEvent> {
    Some(match kind {
        EventKind::SessionOpened => EngineEvent::SessionOpened(session_event(properties)),
        EventKind::SessionChanged => EngineEvent::SessionChanged(session_event(properties)),
        EventKind::SessionRemoved => EngineEvent::SessionRemoved(session_event(properties)),
        EventKind::SessionActivityChanged => {
            EngineEvent::SessionActivityChanged(SessionActivityChangedEvent {
                activity: activity(
                    session_id(properties),
                    properties.get("status").unwrap_or(&Value::Null),
                ),
            })
        }
        EventKind::TurnFinished => EngineEvent::SessionTurnFinished(SessionRef {
            session_id: session_id(properties),
        }),
        EventKind::ContextCompacted => EngineEvent::SessionContextCompacted(SessionRef {
            session_id: session_id(properties),
        }),
        EventKind::TurnFailed => EngineEvent::SessionTurnFailed(SessionTurnFailedEvent {
            session_id: Some(session_id(properties)).filter(|id| !id.is_empty()),
            message_id: opt_text(properties, "messageId"),
            error: super::turn_error::from_internal(
                properties.get("error").unwrap_or(&Value::Null),
            ),
        }),
        EventKind::SessionDlpRedacted => EngineEvent::SessionDlpRedacted(SessionDlpRedactedEvent {
            session_id: session_id(properties),
            redaction_count: number(properties, "redactions"),
        }),
        EventKind::SessionAttachmentsOmitted => {
            EngineEvent::SessionAttachmentsOmitted(SessionAttachmentsOmittedEvent {
                session_id: session_id(properties),
                omitted_count: number(properties, "omitted"),
            })
        }
        EventKind::SessionSecretDetected => {
            EngineEvent::SessionSecretDetected(SessionSecretDetectedEvent {
                session_id: session_id(properties),
                reason: properties
                    .get("reason")
                    .cloned()
                    .and_then(|value| serde_json::from_value(value).ok())
                    .unwrap_or(ellmgate_engine_api::event_data::SecretDetectionReason::Findings),
                findings: findings(properties),
                blocked: opt_bool(properties, "blocked"),
            })
        }
        EventKind::BackgroundTaskFinished => {
            EngineEvent::BackgroundTaskFinished(BackgroundTaskFinishedEvent {
                session_id: session_id(properties),
                parent_session_id: text(properties, "parentId"),
                title: text(properties, "title"),
                result: text(properties, "result"),
            })
        }
        EventKind::BackgroundTaskFailed => {
            EngineEvent::BackgroundTaskFailed(BackgroundTaskFailedEvent {
                session_id: session_id(properties),
                parent_session_id: text(properties, "parentId"),
                title: text(properties, "title"),
                code: BackgroundTaskFailureCode::BackgroundTaskFailed,
            })
        }
        EventKind::PlanChanged => EngineEvent::SessionPlanChanged(SessionPlanChangedEvent {
            session_id: session_id(properties),
            items: properties
                .get("todos")
                .and_then(Value::as_array)
                .map(|items| items.iter().filter_map(session::plan_item).collect())
                .unwrap_or_default(),
        }),
        _ => return None,
    })
}

fn interaction_events(kind: EventKind, properties: &Value) -> Option<EngineEvent> {
    use ellmgate_engine_api::event_data::{ApprovalRequestedEvent, ApprovalResolvedEvent};
    Some(match kind {
        EventKind::ApprovalRequested => EngineEvent::ApprovalRequested(ApprovalRequestedEvent {
            approval: resources::approval(properties),
        }),
        EventKind::ApprovalResolved => EngineEvent::ApprovalResolved(ApprovalResolvedEvent {
            session_id: session_id(properties),
            approval_id: text(properties, "requestId"),
            decision: decision(&text(properties, "reply")),
        }),
        EventKind::QuestionRequested => EngineEvent::QuestionRequested(QuestionRequestedEvent {
            question: resources::question(properties),
        }),
        EventKind::QuestionAnswered => EngineEvent::QuestionAnswered(QuestionAnsweredEvent {
            session_id: session_id(properties),
            question_id: text(properties, "requestId"),
            answers: answers(properties),
        }),
        EventKind::QuestionDismissed => EngineEvent::QuestionDismissed(QuestionDismissedEvent {
            session_id: session_id(properties),
            question_id: text(properties, "requestId"),
        }),
        EventKind::McpAuthorizationRequired => {
            EngineEvent::McpAuthorizationRequired(McpAuthorizationRequiredEvent {
                session_id: session_id(properties),
                tool_name: text(properties, "toolName"),
                server_name: text(properties, "serverName"),
                credential_mode: opt_text(properties, "credentialMode")
                    .as_deref()
                    .and_then(ellmgate_engine_api::mcp::McpCredentialMode::parse),
                reason: ellmgate_engine_api::mcp::McpUnavailableReason::parse(&text(
                    properties, "reason",
                ))?,
            })
        }
        EventKind::ClientCommandRequested => {
            EngineEvent::ClientCommandRequested(serde_json::from_value(properties.clone()).ok()?)
        }
        _ => return None,
    })
}

fn workspace_events(kind: EventKind, properties: &Value) -> Option<EngineEvent> {
    Some(match kind {
        EventKind::WorkspaceChanged => EngineEvent::WorkspaceChanged(WorkspaceChangedEvent {
            workspace: resources::workspace(info(properties)),
        }),
        EventKind::WorkspaceFileChanged => {
            EngineEvent::WorkspaceFileChanged(WorkspaceFileChangedEvent {
                path: text(properties, "file"),
                change: file_change(properties),
            })
        }
        EventKind::WorkspaceInstructionsSynced => {
            EngineEvent::WorkspaceInstructionsSynced(WorkspaceInstructionsSyncedEvent {
                action: sync_action(properties),
                worktree_path: text(properties, "worktree"),
                template_name: text(properties, "templateName"),
                backup_path: opt_text(properties, "backupPath"),
                backup_dir: opt_text(properties, "backupDir"),
                reason: typed(properties, "reason"),
            })
        }
        EventKind::TerminalCreated => EngineEvent::TerminalCreated(TerminalEnvelope {
            terminal: resources::terminal(info(properties)),
        }),
        EventKind::TerminalChanged => EngineEvent::TerminalChanged(TerminalEnvelope {
            terminal: resources::terminal(info(properties)),
        }),
        EventKind::TerminalExited => EngineEvent::TerminalExited(TerminalExitedEvent {
            terminal_id: text(properties, "id"),
            exit_code: properties
                .get("exitCode")
                .and_then(Value::as_i64)
                .unwrap_or(0),
        }),
        EventKind::TerminalDeleted => EngineEvent::TerminalDeleted(TerminalDeletedEvent {
            terminal_id: text(properties, "id"),
        }),
        EventKind::WorktreeCreated => EngineEvent::WorktreeCreated(WorktreeCreatedEvent {
            name: text(properties, "name"),
            branch: text(properties, "branch"),
        }),
        EventKind::WorktreeCreationFailed => {
            EngineEvent::WorktreeCreationFailed(WorktreeCreationFailedEvent {
                reason: serde_json::from_value(properties.get("reason")?.clone()).ok()?,
            })
        }
        _ => return None,
    })
}

fn engine_events(kind: EventKind, properties: &Value) -> Option<EngineEvent> {
    Some(match kind {
        EventKind::StreamOpened => EngineEvent::StreamOpened(StreamOpenedEvent {
            api_revision: super::API_REVISION,
        }),
        EventKind::StreamResyncRequired => {
            EngineEvent::StreamResyncRequired(StreamResyncRequiredEvent {})
        }
        EventKind::UsageStatusChanged => EngineEvent::UsageStatusChanged(UsageStatusChangedEvent {
            blocked: opt_bool(properties, "blocked").unwrap_or(false),
            reason: typed(properties, "reason"),
            blocked_until: timestamp(properties, "blockedUntil"),
            license: typed(properties, "license"),
        }),
        EventKind::ProvisioningChanged => {
            EngineEvent::ProvisioningChanged(ProvisioningChangedEvent {})
        }
        EventKind::SignInExpired => EngineEvent::SignInExpired(SignInExpiredEvent {
            code: SignInExpiredCode::SessionExpired,
            reason: expiry_reason(properties),
        }),
        EventKind::ConsoleHeartbeatRefused => {
            EngineEvent::ConsoleHeartbeatRefused(ConsoleHeartbeatRefusedEvent {})
        }
        EventKind::SettingsChanged => EngineEvent::SettingsChanged(SettingsChangedEvent {}),
        _ => return None,
    })
}

fn closed<T: serde::de::DeserializeOwned>(properties: &Value, name: &str) -> Option<T> {
    serde_json::from_value(properties.get(name)?.clone()).ok()
}

fn budget_warned(properties: &Value) -> Option<EngineEvent> {
    Some(EngineEvent::SessionBudgetWarned(SessionBudgetWarnedEvent {
        session_id: Some(session_id(properties)).filter(|id| !id.is_empty())?,
        scope: closed(properties, "scope")?,
        period: closed(properties, "period")?,
        limit: closed(properties, "limit")?,
        period_start: timestamp(properties, "periodStart")?,
    }))
}

fn policy_blocked(properties: &Value) -> Option<EngineEvent> {
    let hold = crate::policy_block::hold_from(properties.get("hold")?)?;
    Some(EngineEvent::SessionPolicyBlocked(
        SessionPolicyBlockedEvent {
            session_id: Some(session_id(properties)).filter(|id| !id.is_empty())?,
            message_id: opt_text(properties, "messageId").filter(|id| !id.is_empty()),
            hold,
        },
    ))
}

fn notice_events(kind: EventKind, properties: &Value) -> Option<EngineEvent> {
    match kind {
        EventKind::SessionBudgetWarned => budget_warned(properties),
        EventKind::PolicyBlocked => policy_blocked(properties),
        _ => None,
    }
}

fn improvement_events(kind: EventKind, properties: &Value) -> Option<EngineEvent> {
    match kind {
        EventKind::ImprovementProgress => crate::improvement::progress::from_properties(properties)
            .map(EngineEvent::ImprovementProgress),
        EventKind::HarnessTriggerRan => {
            super::map::harness::trigger_ran(properties).map(EngineEvent::HarnessTriggerRan)
        }
        _ => None,
    }
}

pub(crate) fn engine_event(kind: EventKind, properties: &Value) -> Option<EngineEvent> {
    notice_events(kind, properties)
        .or_else(|| improvement_events(kind, properties))
        .or_else(|| engine_events(kind, properties))
        .or_else(|| session_events(kind, properties))
        .or_else(|| message_events(kind, properties))
        .or_else(|| interaction_events(kind, properties))
        .or_else(|| workspace_events(kind, properties))
}

pub(crate) fn frame(
    kind: EventKind,
    workspace: Option<String>,
    properties: &Value,
) -> Option<EventFrame> {
    let event = engine_event(kind, properties)?;
    EventFrame::new(workspace, &event).ok()
}

#[cfg(test)]
#[path = "events_tests.rs"]
mod tests;
