use ellmgate_engine_api::block::{FinishReason, RefusalClass};

use super::*;

impl AppState {
    fn policy_stopped_turn(&self) -> Option<(String, Option<RefusalClass>)> {
        if self.is_current_busy() {
            return None;
        }
        let last = self.transcript.as_ref()?.messages.last()?;
        let (reason, class) = last.policy_stop()?;
        if reason != FinishReason::PolicyBlocked {
            return None;
        }
        let id = last.id().to_string();
        if self.policy_stop_dismissed.as_deref() == Some(id.as_str()) {
            return None;
        }
        Some((id, class))
    }

    pub(super) fn policy_stop_view(&self) -> Option<PolicyHoldView> {
        let (_, class) = self.policy_stopped_turn()?;
        let retry = self.retry_offered(class);
        let sentence = crate::policy_text::policy_stop_notice(FinishReason::PolicyBlocked, class)?;
        Some(PolicyHoldView {
            title: POLICY_STOP_TITLE,
            sentence,
            selected: Self::offered_choice(self.policy_hold_choice, retry),
            acknowledging: false,
            held: false,
            retry,
        })
    }

    pub(super) fn dismiss_policy_stop(&mut self) {
        if let Some((id, _)) = self.policy_stopped_turn() {
            self.policy_stop_dismissed = Some(id);
        }
    }
}

#[cfg(test)]
#[path = "policy_stop_tests.rs"]
mod tests;
