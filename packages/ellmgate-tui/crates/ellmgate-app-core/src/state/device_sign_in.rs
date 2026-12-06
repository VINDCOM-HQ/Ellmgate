use ellmgate_tui_core::enterprise::DeviceCodePrompt;

use super::*;

pub const SIGN_IN_CANCELLED: &str = "Sign-in cancelled.";

impl AppState {
    fn enterprise_login_in_flight(&mut self) -> Option<&mut LoginState> {
        match self.overlay.as_mut() {
            Some(Overlay::Login(state)) if state.submitting => Some(state),
            _ => None,
        }
    }

    pub(crate) fn show_browser_link(&mut self, url: String) {
        if let Some(state) = self.enterprise_login_in_flight() {
            state.auth_url = Some(url);
            state.device_code = None;
            state.error = None;
        }
    }

    pub(crate) fn show_device_code(&mut self, prompt: DeviceCodePrompt) {
        if let Some(state) = self.enterprise_login_in_flight() {
            state.device_code = Some(prompt);
            state.auth_url = None;
            state.error = None;
        }
    }

    pub(crate) fn enterprise_login_waiting_key(&mut self, code: KeyCode) -> Option<Effect> {
        let state = self.enterprise_login_in_flight()?;
        match code {
            KeyCode::Esc => {
                state.submitting = false;
                state.auth_url = None;
                state.device_code = None;
                state.error = Some(String::from(SIGN_IN_CANCELLED));
                Some(Effect::CancelEnterpriseLogin)
            }
            KeyCode::Char('c') | KeyCode::Char('C') => {
                let text = state.device_code.as_ref()?.copy_target().to_string();
                Some(Effect::CopyToClipboard { text })
            }
            _ => None,
        }
    }
}

#[cfg(test)]
#[path = "device_sign_in_tests.rs"]
mod tests;
