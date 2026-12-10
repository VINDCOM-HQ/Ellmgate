use ellmgate_client::ExpiryReason;

use super::*;

pub const IDLE_TIMEOUT_LABEL: &str = "IDLE TIMEOUT";
pub const ABSOLUTE_TIMEOUT_LABEL: &str = "ABSOLUTE TIMEOUT";
pub const FRESH_SIGN_IN_LABEL: &str = "FRESH SIGN-IN REQUIRED";
pub const SESSION_ENDED_LABEL: &str = "SESSION ENDED";
pub const SIGNED_IN_AGAIN_NOTICE: &str =
    "Signed in again. Your draft and session are as you left them.";
pub const SEND_HELD_NOTICE: &str = "Not sent. Your message is back in the composer.";

const KEPT: &str =
    "Your draft and open session are kept. Sign in again to pick up where you left off.";
const IDLE_EXPLANATION: &str = "Your organisation signs you out after a period of inactivity, and this session was idle for longer than that limit.";
const ABSOLUTE_EXPLANATION: &str = "Your session reached its maximum length. Your organisation requires a fresh sign-in after a fixed time, even while you are active.";
const FRESH_EXPLANATION: &str =
    "Your organisation requires a fresh interactive sign-in before Ellmgate can continue.";
const ENDED_EXPLANATION: &str = "Your sign-in is no longer valid, so Ellmgate locked this session.";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SessionExpiryView {
    pub title: &'static str,
    pub reason_label: &'static str,
    pub explanation: &'static str,
    pub kept: &'static str,
}

fn view_for(reason: ExpiryReason) -> SessionExpiryView {
    let (title, reason_label, explanation) = match reason {
        ExpiryReason::Idle => ("Session expired", IDLE_TIMEOUT_LABEL, IDLE_EXPLANATION),
        ExpiryReason::Absolute => (
            "Session expired",
            ABSOLUTE_TIMEOUT_LABEL,
            ABSOLUTE_EXPLANATION,
        ),
        ExpiryReason::InteractiveSignInRequired => {
            ("Sign in again", FRESH_SIGN_IN_LABEL, FRESH_EXPLANATION)
        }
        ExpiryReason::Unknown => ("Session expired", SESSION_ENDED_LABEL, ENDED_EXPLANATION),
    };
    SessionExpiryView {
        title,
        reason_label,
        explanation,
        kept: KEPT,
    }
}

impl AppState {
    pub fn session_expiry_view(&self) -> Option<SessionExpiryView> {
        self.session_expiry
            .filter(|_| self.auth_state.blocks_ui())
            .map(view_for)
    }

    pub(crate) fn note_session_expiry(&mut self, reason: ExpiryReason) {
        self.session_expiry.get_or_insert(reason);
    }

    pub(crate) fn signed_in_notice(&mut self) -> &'static str {
        if self.session_expiry.take().is_some() {
            SIGNED_IN_AGAIN_NOTICE
        } else {
            "signed in"
        }
    }

    pub(crate) fn send_is_held(&self) -> bool {
        self.session_expiry.is_some()
            || self.model_availability.is_some()
            || self.current_session_held()
            || self.config_state == ConfigState::EngineUpdateRequired
    }

    pub(crate) fn report_unsent(&mut self, connection_toast: &str, connection_notice: &str) {
        let refused_by_hold = self.take_hold_refusal();
        if refused_by_hold || self.send_is_held() {
            self.toast(SEND_HELD_NOTICE);
            return;
        }
        self.toast(connection_toast.to_string());
        self.notify(connection_notice.to_string());
    }
}

#[cfg(test)]
#[path = "session_expiry_tests.rs"]
mod tests;
