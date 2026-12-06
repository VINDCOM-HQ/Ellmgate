use ellmgate_client::ExpiryReason;

use super::*;

pub const ENGINE_SESSION_REUSED_NOTICE: &str = "Signed in with the attached Ellmgate engine";
pub const ATTACHED_ENGINE_SIGN_IN_MESSAGE: &str = "This terminal is attached to another Ellmgate engine and uses only that engine's own sign-in. Sign in or out with the app that started the engine, then attach again.";

pub fn signs_in(effect: &Effect) -> bool {
    matches!(
        effect,
        Effect::StartEnterpriseLogin
            | Effect::ResumeLocalSignIn
            | Effect::SubmitLocalSignIn(..)
            | Effect::RefreshTokens
            | Effect::ForgetStoredSignIn { .. }
            | Effect::SignOutUser
    )
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum EngineSignIn {
    #[default]
    Own,
    Probing,
    Reused,
}

impl AppState {
    pub fn apply(&mut self, event: AppEvent) -> Option<Effect> {
        let effect = self.apply_event(event);
        self.keep_engine_session_only(effect)
    }

    pub(crate) fn keep_engine_session_only(&mut self, effect: Option<Effect>) -> Option<Effect> {
        if !self.engine_session_only {
            return effect;
        }
        let signing_in = effect.as_ref().is_some_and(signs_in)
            || matches!(self.overlay, Some(Overlay::Login(_)));
        if !signing_in {
            return effect;
        }
        self.engine_sign_in = EngineSignIn::Own;
        self.reauth_pending = false;
        self.apply_event(AppEvent::ConfigUnavailable(String::from(
            ATTACHED_ENGINE_SIGN_IN_MESSAGE,
        )))
    }

    pub(crate) fn auth_config_resolved(&mut self, config: AuthConfig) -> Option<Effect> {
        self.auth_config = Some(config);
        if self.engine_reuse_allowed && self.engine_sign_in == EngineSignIn::Own {
            self.engine_sign_in = EngineSignIn::Probing;
            self.auth_state = AuthState::InitialAuthInProgress;
            return Some(Effect::ProbeEngineSession);
        }
        self.begin_initial_sign_in()
    }

    fn begin_initial_sign_in(&mut self) -> Option<Effect> {
        self.auth_config.as_ref()?;
        self.auth_state = AuthState::InitialAuthInProgress;
        if self.uses_local_sign_in() {
            return self.resume_local_sign_in();
        }
        self.overlay = Some(Overlay::Login(LoginState::browser()));
        Some(Effect::StartEnterpriseLogin)
    }

    pub(crate) fn engine_session_probed(&mut self, signed_in: bool) -> Option<Effect> {
        match (self.engine_sign_in, signed_in) {
            (EngineSignIn::Probing, true) => self.reuse_engine_session(),
            (EngineSignIn::Probing, false) => {
                self.engine_sign_in = EngineSignIn::Own;
                self.begin_initial_sign_in()
            }
            (EngineSignIn::Reused, false) => self.require_runtime_reauth(ExpiryReason::Unknown),
            (EngineSignIn::Reused, true) | (EngineSignIn::Own, _) => None,
        }
    }

    fn reuse_engine_session(&mut self) -> Option<Effect> {
        self.engine_sign_in = EngineSignIn::Reused;
        self.auth_state = AuthState::Authenticated;
        self.fresh_sign_in_required = false;
        self.close_login_overlay();
        let notice = if self.session_expiry.is_some() {
            self.signed_in_notice()
        } else {
            ENGINE_SESSION_REUSED_NOTICE
        };
        self.toast(notice);
        self.maybe_provision()
    }

    pub(crate) fn refresh_tick(&mut self) -> Option<Effect> {
        if self.auth_config.is_none() || !self.auth_state.is_authenticated() {
            return None;
        }
        if self.engine_sign_in == EngineSignIn::Reused {
            return Some(Effect::ProbeEngineSession);
        }
        Some(Effect::RefreshTokens)
    }
}

#[cfg(test)]
#[path = "engine_reuse_tests.rs"]
mod tests;
