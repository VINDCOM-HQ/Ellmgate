use ellmgate_engine_api::block::RefusalClass;
use ellmgate_engine_api::event_data::SessionPolicyBlockedEvent;
use ellmgate_tui_core::state::ConfigState;

use super::*;

pub const RETRY_PROMPT: &str = "Try that again.";
pub const CONTINUE_PROMPT: &str = "Continue without that action.";
pub const POLICY_HOLD_LABEL: &str = "POLICY HOLD";
pub const POLICY_HOLD_TITLE: &str = "Paused by your organisation's policy";
pub const POLICY_STOP_TITLE: &str = "Organisation policy";
pub const SEND_PAUSED_NOTICE: &str =
    "This chat is paused. Choose Retry or Continue without it before you send anything else.";
const ACKNOWLEDGE_FAILED: &str =
    "The chat could not be resumed. Check your connection and try again.";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HoldChoice {
    Retry,
    Continue,
}

impl HoldChoice {
    fn other(self) -> Self {
        match self {
            Self::Retry => Self::Continue,
            Self::Continue => Self::Retry,
        }
    }

    fn retries(self) -> bool {
        self == Self::Retry
    }

    pub fn prompt(self) -> &'static str {
        match self {
            Self::Retry => RETRY_PROMPT,
            Self::Continue => CONTINUE_PROMPT,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PolicyHoldView {
    pub title: &'static str,
    pub sentence: String,
    pub selected: HoldChoice,
    pub acknowledging: bool,
    pub held: bool,
    pub retry: bool,
}

impl AppState {
    fn held_class(&self, session_id: &str) -> Option<RefusalClass> {
        self.sessions
            .iter()
            .find(|session| session.id == session_id)
            .and_then(|session| session.policy_hold.as_ref())
            .filter(|hold| hold.acknowledgement_required)
            .map(|hold| hold.class)
    }

    pub fn session_held(&self, session_id: &str) -> bool {
        self.held_class(session_id).is_some()
    }

    fn open_session_id(&self) -> Option<String> {
        self.transcript
            .as_ref()
            .map(|transcript| transcript.session_id.clone())
    }

    pub fn current_session_held(&self) -> bool {
        self.open_session_id()
            .is_some_and(|session_id| self.session_held(&session_id))
    }

    pub(crate) fn take_hold_refusal(&mut self) -> bool {
        self.policy_hold_refused.take().is_some()
    }

    pub fn policy_hold_view(&self) -> Option<PolicyHoldView> {
        let session_id = self.open_session_id()?;
        let Some(class) = self.held_class(&session_id) else {
            return self.policy_stop_view();
        };
        if self.policy_hold_hidden.as_deref() == Some(session_id.as_str()) {
            return None;
        }
        let retry = self.retry_offered(Some(class));
        Some(PolicyHoldView {
            title: POLICY_HOLD_TITLE,
            sentence: crate::policy_text::session_hold_notice(Some(class)),
            selected: Self::offered_choice(self.policy_hold_choice, retry),
            acknowledging: self.policy_hold_acknowledging.as_deref() == Some(session_id.as_str()),
            held: true,
            retry,
        })
    }

    pub(super) fn offered_choice(selected: HoldChoice, retry: bool) -> HoldChoice {
        if retry {
            selected
        } else {
            HoldChoice::Continue
        }
    }

    pub fn policy_hold_shown(&self) -> bool {
        self.overlay.is_none()
            && self.permissions.is_empty()
            && self.questions.is_empty()
            && self.policy_hold_view().is_some()
    }

    pub(crate) fn hold_blocks_send(&mut self) -> bool {
        if !self.current_session_held() {
            return false;
        }
        self.policy_hold_hidden = None;
        self.toast(SEND_PAUSED_NOTICE);
        true
    }

    fn replace_session_hold(
        &mut self,
        session_id: &str,
        hold: Option<ellmgate_engine_api::session::PolicyHold>,
    ) {
        let Some(session) = self
            .sessions
            .iter()
            .find(|session| session.id == session_id)
            .cloned()
        else {
            return;
        };
        self.upsert_session(AgentSession {
            policy_hold: hold,
            ..session
        });
    }

    pub(crate) fn note_policy_blocked(&mut self, event: &SessionPolicyBlockedEvent) {
        self.replace_session_hold(&event.session_id, Some(event.hold.clone()));
        if event.hold.acknowledgement_required {
            self.policy_hold_hidden = None;
            self.policy_hold_choice = HoldChoice::Retry;
            self.notify(crate::policy_text::session_hold_notice(Some(
                event.hold.class,
            )));
        }
    }

    pub(crate) fn policy_hold_key(&mut self, code: KeyCode) -> Option<Effect> {
        let session_id = self.open_session_id()?;
        let view = self.policy_hold_view()?;
        if view.acknowledging {
            return None;
        }
        let choice = match code {
            KeyCode::Up
            | KeyCode::Down
            | KeyCode::Char('k')
            | KeyCode::Char('j')
            | KeyCode::Tab => {
                if view.retry {
                    self.policy_hold_choice = view.selected.other();
                }
                return None;
            }
            KeyCode::Enter => view.selected,
            KeyCode::Char('r') | KeyCode::Char('R') if view.retry => HoldChoice::Retry,
            KeyCode::Char('c') | KeyCode::Char('C') => HoldChoice::Continue,
            KeyCode::Esc => {
                if view.held {
                    self.policy_hold_hidden = Some(session_id);
                } else {
                    self.dismiss_policy_stop();
                }
                return None;
            }
            _ => return None,
        };
        if view.held {
            self.acknowledge_hold(session_id, choice)
        } else {
            self.send_policy_choice(session_id, choice)
        }
    }

    pub(super) fn send_policy_choice(
        &mut self,
        session_id: String,
        choice: HoldChoice,
    ) -> Option<Effect> {
        self.policy_hold_choice = HoldChoice::Retry;
        self.focus = Focus::Composer;
        if let Some(transcript) = &mut self.transcript {
            transcript.scroll_to_bottom();
        }
        self.busy.insert(session_id.clone());
        Some(Effect::SendPrompt {
            session_id,
            text: String::from(choice.prompt()),
            model: self.selected_model.clone(),
            agent: self.selected_agent.clone(),
            variant: self.send_variant(),
            mentions: Vec::new(),
        })
    }

    fn acknowledge_hold(&mut self, session_id: String, choice: HoldChoice) -> Option<Effect> {
        self.policy_hold_choice = choice;
        self.policy_hold_acknowledging = Some(session_id.clone());
        Some(Effect::AcknowledgePolicyHold {
            session_id,
            retry: choice.retries(),
        })
    }

    fn hold_acknowledged(&mut self, session_id: String, retry: bool) -> Option<Effect> {
        self.policy_hold_acknowledging = None;
        self.policy_hold_refused = None;
        self.policy_hold_hidden = None;
        self.replace_session_hold(&session_id, None);
        if self.open_session_id().as_deref() != Some(session_id.as_str()) {
            self.policy_hold_choice = HoldChoice::Retry;
            return None;
        }
        let choice = if retry {
            HoldChoice::Retry
        } else {
            HoldChoice::Continue
        };
        self.send_policy_choice(session_id, choice)
    }

    pub(super) fn apply_policy_event(&mut self, event: AppEvent) -> Option<Effect> {
        match event {
            AppEvent::SessionApprovalRefused(approval_id) => {
                self.session_approval_refused(&approval_id)
            }
            AppEvent::PolicyHoldRefused(session_id) => {
                self.policy_hold_hidden = None;
                self.policy_hold_refused = Some(session_id.clone());
                Some(Effect::RefreshSession { session_id })
            }
            AppEvent::SessionRefreshed(session) => {
                self.upsert_session(session);
                None
            }
            AppEvent::PolicyHoldAcknowledged { session_id, retry } => {
                self.hold_acknowledged(session_id, retry)
            }
            AppEvent::PolicyHoldAcknowledgeFailed(session_id) => {
                if self.policy_hold_acknowledging.as_deref() == Some(session_id.as_str()) {
                    self.policy_hold_acknowledging = None;
                }
                self.toast(ACKNOWLEDGE_FAILED);
                None
            }
            AppEvent::EngineUpdateRequired => {
                self.require_engine_update();
                None
            }
            other => self.apply_background_process_event(other),
        }
    }

    pub(crate) fn require_engine_update(&mut self) {
        if self.config_state != ConfigState::EngineUpdateRequired {
            self.notify(crate::policy_text::ENGINE_UPDATE_REQUIRED_MESSAGE);
        }
        self.config_state = ConfigState::EngineUpdateRequired;
    }
}

#[cfg(test)]
#[path = "policy_hold_tests.rs"]
mod tests;
