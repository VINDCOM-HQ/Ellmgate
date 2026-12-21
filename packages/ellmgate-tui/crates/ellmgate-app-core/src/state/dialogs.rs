use super::*;

impl AppState {
    pub(crate) fn submit_prompt_action(&mut self, state: PromptState) -> Option<Effect> {
        let input = state.input.trim().to_string();
        match state.action {
            PromptAction::RenameSession { session_id } => {
                if input.is_empty() {
                    self.toast("name cannot be empty");
                    return None;
                }
                self.toast("session renamed");
                Some(Effect::RenameSession {
                    session_id,
                    title: input,
                })
            }
            PromptAction::CreateCheckpoint {
                session_id,
                message_id,
            } => {
                let name = if input.is_empty() {
                    String::from("checkpoint")
                } else {
                    input
                };
                self.toast("checkpoint saved");
                Some(Effect::CreateCheckpoint {
                    session_id,
                    message_id,
                    name,
                })
            }
        }
    }

    pub(crate) fn confirm_action(&mut self, action: ConfirmAction) -> Option<Effect> {
        match action {
            ConfirmAction::DeleteSession { session_id } => {
                self.toast("session deleted");
                Some(Effect::DeleteSession { session_id })
            }
            ConfirmAction::RestoreCheckpoint {
                session_id,
                checkpoint_id,
            } => {
                self.loading = Some(session_id.clone());
                self.pending.clear();
                self.toast("restoring checkpoint");
                Some(Effect::RestoreCheckpoint {
                    session_id,
                    checkpoint_id,
                })
            }
            ConfirmAction::DeleteCheckpoint {
                session_id,
                checkpoint_id,
            } => {
                self.toast("checkpoint deleted");
                Some(Effect::DeleteCheckpoint {
                    session_id,
                    checkpoint_id,
                })
            }
            ConfirmAction::ForgetMemory { id } => {
                self.toast("memory forgotten");
                Some(Effect::MemoryForget { id })
            }
            ConfirmAction::RevokeMcpCredential { name } => self.revoke_mcp_credential(name),
            ConfirmAction::StopBackgroundProcess {
                session_id,
                process_id,
            } => {
                self.toast("stopping the process");
                Some(Effect::StopBackgroundProcess {
                    session_id,
                    process_id,
                })
            }
            ConfirmAction::DeleteLesson { lesson_id } => {
                Some(Effect::Harness(HarnessEffect::DeleteLesson { lesson_id }))
            }
            ConfirmAction::ClearLessons => Some(Effect::Harness(HarnessEffect::ClearLessons)),
        }
    }
}
