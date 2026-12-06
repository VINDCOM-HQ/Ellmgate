use ellmgate_tui_core::local_sign_in::LocalOutcome;

use super::*;
use crate::login_form::{FormKey, LoginForm};

pub const RESUMING_SIGN_IN: &str = "Checking your saved sign-in\u{2026}";

impl AppState {
    pub(crate) fn uses_local_sign_in(&self) -> bool {
        self.auth_config
            .as_ref()
            .is_some_and(ellmgate_tui_core::local_sign_in::uses_local_sign_in)
    }

    fn remembered_email(&self) -> String {
        match self.overlay.as_ref() {
            Some(Overlay::Login(state)) => state.remembered_email(),
            _ => String::new(),
        }
    }

    pub(crate) fn fresh_login_state(&self) -> LoginState {
        if self.uses_local_sign_in() {
            LoginState::password(self.remembered_email())
        } else {
            LoginState::browser()
        }
    }

    pub(crate) fn open_login(&mut self) -> Option<Effect> {
        let state = self.fresh_login_state();
        let local = state.form.is_some();
        self.overlay = Some(Overlay::Login(state));
        (!local).then_some(Effect::StartEnterpriseLogin)
    }

    pub(crate) fn resume_local_sign_in(&mut self) -> Option<Effect> {
        let mut state = LoginState::password(String::new());
        state.submitting = true;
        self.overlay = Some(Overlay::Login(state));
        Some(Effect::ResumeLocalSignIn)
    }

    fn local_login_state(&mut self) -> Option<&mut LoginState> {
        match self.overlay.as_mut() {
            Some(Overlay::Login(state)) if state.form.is_some() => Some(state),
            _ => None,
        }
    }

    pub(crate) fn local_sign_in_required(&mut self, message: Option<String>) -> Option<Effect> {
        if self.auth_state.is_authenticated() {
            return None;
        }
        let email = self.remembered_email();
        match self.local_login_state() {
            Some(state) => {
                state.submitting = false;
                state.error = message;
                state.form = Some(LoginForm::credentials(email));
            }
            None => {
                let mut state = LoginState::password(email);
                state.error = message;
                self.overlay = Some(Overlay::Login(state));
            }
        }
        None
    }

    pub(crate) fn local_sign_in_reply(&mut self, outcome: LocalOutcome) -> Option<Effect> {
        if self.auth_state.is_authenticated() {
            return None;
        }
        let email = self.remembered_email();
        let state = self.local_login_state()?;
        state.submitting = false;
        let (form, error) = match outcome {
            LocalOutcome::SignedIn(_) => return None,
            LocalOutcome::PasswordChangeRequired { auth_session } => {
                (LoginForm::new_password(email, auth_session), None)
            }
            LocalOutcome::InvalidNewPassword {
                auth_session,
                message,
            } => (LoginForm::new_password(email, auth_session), Some(message)),
            LocalOutcome::Restart(message) | LocalOutcome::Failed(message) => {
                (LoginForm::credentials(email), Some(message))
            }
        };
        state.form = Some(form);
        state.error = error;
        None
    }

    pub(crate) fn local_login_key(&mut self, code: KeyCode) -> Option<Effect> {
        let email = self.remembered_email();
        let state = self.local_login_state()?;
        if state.submitting {
            if code != KeyCode::Esc {
                return None;
            }
            state.submitting = false;
            state.error = Some(String::from(SIGN_IN_CANCELLED));
            state.form = Some(LoginForm::credentials(email));
            return Some(Effect::CancelEnterpriseLogin);
        }
        let outcome = state.form.as_mut().map(|form| form.key(code))?;
        match outcome {
            FormKey::Idle => None,
            FormKey::Invalid(message) => {
                state.error = Some(String::from(message));
                None
            }
            FormKey::BackToCredentials => {
                state.error = None;
                state.form = Some(LoginForm::credentials(email));
                None
            }
            FormKey::Submit(step) => {
                state.error = None;
                state.submitting = true;
                Some(Effect::SubmitLocalSignIn(step))
            }
        }
    }

    pub(crate) fn local_login_paste(&mut self, text: &str) {
        if let Some(state) = self.local_login_state()
            && !state.submitting
            && let Some(form) = state.form.as_mut()
        {
            form.paste(text);
        }
    }
}

#[cfg(test)]
#[path = "local_sign_in_tests.rs"]
mod tests;
