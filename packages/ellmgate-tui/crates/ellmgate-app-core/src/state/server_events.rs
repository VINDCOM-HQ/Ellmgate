use ellmgate_engine_api::block::{MessageBlock, ToolCallProgress};
use ellmgate_engine_api::client_command::ClientCommand;
use ellmgate_engine_api::event_data::SessionTurnFailedEvent;
use ellmgate_engine_api::message::SessionMessage;
use ellmgate_engine_api::session::{AgentSession, SessionActivity};

use crate::message_view::BlockView;

use super::*;

pub(crate) fn event_session_id(event: &EngineEvent) -> Option<&str> {
    match event {
        EngineEvent::SessionActivityChanged(changed) => Some(changed.activity.session_id()),
        EngineEvent::SessionTurnFinished(finished) => Some(&finished.session_id),
        EngineEvent::MessageChanged(changed) => Some(match &changed.message {
            SessionMessage::User(message) => &message.session_id,
            SessionMessage::Assistant(message) => &message.session_id,
        }),
        EngineEvent::MessageBlockChanged(changed) => Some(changed.block.session_id()),
        _ => None,
    }
}

pub(crate) fn drains_queue(event: &EngineEvent) -> bool {
    matches!(
        event,
        EngineEvent::SessionActivityChanged(_)
            | EngineEvent::SessionTurnFinished(_)
            | EngineEvent::MessageChanged(_)
            | EngineEvent::MessageBlockChanged(_)
    )
}

pub(crate) fn is_interaction(event: &EngineEvent) -> bool {
    matches!(
        event,
        EngineEvent::ApprovalRequested(_)
            | EngineEvent::ApprovalResolved(_)
            | EngineEvent::QuestionRequested(_)
            | EngineEvent::QuestionAnswered(_)
            | EngineEvent::QuestionDismissed(_)
            | EngineEvent::ClientCommandRequested(_)
    )
}

pub(crate) fn turn_refusal(event: &EngineEvent) -> Option<ellmgate_client::TurnRefusal> {
    match event {
        EngineEvent::SessionTurnFailed(failed) => {
            ellmgate_client::classify_turn_error(&failed.error)
        }
        _ => None,
    }
}

fn mode_switch(tool: &str) -> Option<Option<&'static str>> {
    match tool {
        "plan_enter" => Some(Some("plan")),
        "spec_enter" => Some(Some("spec")),
        "harness_enter" => Some(Some("harness")),
        "plan_exit" | "spec_exit" | "harness_exit" => Some(None),
        _ => None,
    }
}

impl AppState {
    fn apply_activity(&mut self, activity: &SessionActivity) {
        let session_id = activity.session_id().to_string();
        let is_current = self.current_session_id().as_deref() == Some(session_id.as_str());
        tracing::debug!(
            session_id = %session_id,
            is_current,
            "tui: session activity received"
        );
        match activity {
            SessionActivity::Idle(_) => {
                self.busy.remove(&session_id);
            }
            SessionActivity::Busy(_) | SessionActivity::Retrying(_) => {
                self.busy.insert(session_id);
            }
        }
        if is_current {
            self.retry = match activity {
                SessionActivity::Retrying(retrying) => Some(RetryStatus {
                    attempt: retrying.attempt,
                    message: retrying.message.clone(),
                    next_ms: Some(retrying.next_attempt_at.as_millis()),
                }),
                _ => None,
            };
        }
    }

    fn apply_turn_failed(&mut self, failed: &SessionTurnFailedEvent) {
        if let Some(session_id) = failed.session_id.as_deref() {
            self.busy.remove(session_id);
        }
        if ellmgate_client::classify_turn_error(&failed.error).is_some() {
            return;
        }
        let message = super::session_error::session_error_text(&failed.error);
        if super::session_error::is_account_suspended(&failed.error) {
            self.notify(message.clone());
        }
        self.toast(message);
    }

    fn apply_session_changed(&mut self, session: &AgentSession) {
        if self.current_session_id().as_deref() == Some(session.id.as_str())
            && let Some(changes) = session
                .change_summary
                .as_ref()
                .and_then(|summary| summary.changes.as_ref())
        {
            self.session_diff = changes
                .iter()
                .map(|change| (change.path.clone(), change.additions, change.deletions))
                .collect();
        }
        self.upsert_session(session.clone());
    }

    fn apply_client_command(&mut self, command: &ClientCommand) {
        match command {
            ClientCommand::AppendPrompt(append) if !append.text.is_empty() => {
                self.composer.insert_str(&append.text);
            }
            ClientCommand::ShowNotice(notice) if !notice.message.trim().is_empty() => {
                self.toast(notice.message.clone());
            }
            _ => {}
        }
    }

    fn apply_block(&mut self, block: &MessageBlock) {
        let for_current = self
            .transcript
            .as_ref()
            .is_some_and(|transcript| transcript.session_id == block.session_id());
        if let MessageBlock::ToolCall(tool) = block
            && for_current
            && matches!(tool.progress, ToolCallProgress::Succeeded(_))
            && self.last_plan_switch.as_deref() != Some(tool.id.as_str())
            && let Some(agent) = mode_switch(&tool.tool_name)
        {
            self.selected_agent = agent.map(str::to_string);
            self.last_plan_switch = Some(tool.id.clone());
        }
        if let Some(transcript) = &mut self.transcript {
            transcript.upsert_block(block.clone());
        }
    }

    fn apply_message(&mut self, message: &SessionMessage) {
        let entry = crate::message_view::Entry::new(message.clone());
        if entry.is_auth_error() {
            tracing::warn!(
                message_id = %entry.id(),
                session_id = %entry.session_id(),
                "tui: gateway rejected the request as unauthorized -- prompting for reauth"
            );
            self.auth_state = AuthState::ReauthInProgress {
                reason: "session expired".into(),
            };
            self.reauth_pending = true;
        } else if let Some(error) = entry.error_message() {
            tracing::warn!(
                message_id = %entry.id(),
                session_id = %entry.session_id(),
                "tui: message error surfaced to user"
            );
            let key = format!("err:{}", entry.id());
            self.notify_once(&key, format!("Error: {error}"));
        }
        if let Some(transcript) = &mut self.transcript {
            transcript.upsert_message(message.clone());
        }
        tracing::debug!(
            context_used = ?self.transcript.as_ref().and_then(|t| t.context_used()),
            context_limit = ?self.context_limit(),
            context_percent = ?self.context_percent(),
            "tui: context display recomputed after message update"
        );
    }

    fn apply_interaction_event(&mut self, event: &EngineEvent) -> bool {
        match event {
            EngineEvent::ApprovalRequested(requested) => {
                if !self
                    .permissions
                    .iter()
                    .any(|p| p.id == requested.approval.id)
                {
                    self.permissions.push_back(requested.approval.clone());
                }
            }
            EngineEvent::ApprovalResolved(resolved) => {
                self.permissions.retain(|p| p.id != resolved.approval_id);
            }
            EngineEvent::QuestionRequested(requested) => {
                let question = &requested.question;
                if !question.items.is_empty() && !self.questions.iter().any(|q| q.id == question.id)
                {
                    self.questions
                        .push_back(QuestionState::new(question.clone()));
                }
            }
            EngineEvent::QuestionAnswered(answered) => {
                self.questions.retain(|q| q.id != answered.question_id);
            }
            EngineEvent::QuestionDismissed(dismissed) => {
                self.questions.retain(|q| q.id != dismissed.question_id);
            }
            EngineEvent::ClientCommandRequested(request) => {
                self.apply_client_command(&request.command)
            }
            EngineEvent::SessionActivityChanged(changed) => self.apply_activity(&changed.activity),
            EngineEvent::SessionTurnFinished(finished) => {
                self.busy.remove(&finished.session_id);
            }
            EngineEvent::SessionTurnFailed(failed) => self.apply_turn_failed(failed),
            EngineEvent::SessionContextCompacted(compacted) => {
                let current = self.current_session_id();
                if current.is_none() || current.as_deref() == Some(compacted.session_id.as_str()) {
                    self.toast(COMPACTED_NOTICE);
                }
            }
            EngineEvent::SessionDlpRedacted(redacted) => {
                if let Some(notice) = super::security_notice::redaction_notice(redacted) {
                    self.toast(notice);
                }
            }
            EngineEvent::SessionBudgetWarned(warned) => {
                self.show_budget_notice(warned);
            }
            EngineEvent::SessionAttachmentsOmitted(omitted) => {
                if let Some(notice) = super::attachment_notice::attachment_notice(omitted) {
                    self.toast(notice);
                }
            }
            EngineEvent::SessionSecretDetected(detected) => {
                if let Some(notice) = super::security_notice::secret_notice(detected) {
                    self.toast(notice);
                }
            }
            EngineEvent::WorkspaceInstructionsSynced(synced) => {
                if let Some(notice) = super::agents_md_notice::agents_md_notice(synced) {
                    self.notify(notice.clone());
                    self.toast(notice);
                }
            }
            EngineEvent::SessionPolicyBlocked(blocked) => self.note_policy_blocked(blocked),
            EngineEvent::SessionOpened(opened) => self.upsert_session(opened.session.clone()),
            EngineEvent::SessionChanged(changed) => self.apply_session_changed(&changed.session),
            EngineEvent::SessionRemoved(removed) => self.remove_session(&removed.session.id),
            _ => return false,
        }
        true
    }

    pub(crate) fn apply_server_event(&mut self, event: &EngineEvent) {
        self.note_server_activity(std::time::Instant::now());
        if self.apply_interaction_event(event) || self.transcript.is_none() {
            return;
        }
        match event {
            EngineEvent::MessageBlockChanged(changed) => self.apply_block(&changed.block),
            EngineEvent::MessageChanged(changed) => self.apply_message(&changed.message),
            EngineEvent::MessageDeleted(deleted) => {
                if let Some(transcript) = &mut self.transcript {
                    transcript.remove_message(&deleted.message_id);
                }
            }
            EngineEvent::MessageBlockDeleted(deleted) => {
                if let Some(transcript) = &mut self.transcript {
                    transcript.remove_block(&deleted.message_id, &deleted.block_id);
                }
            }
            _ => {}
        }
    }
}

#[cfg(test)]
#[path = "server_events_mode_switch_tests.rs"]
mod mode_switch_tests;
