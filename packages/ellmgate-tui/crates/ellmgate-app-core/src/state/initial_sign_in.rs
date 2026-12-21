use super::*;

impl AppState {
    pub fn apply(&mut self, event: AppEvent) -> Option<Effect> {
        let effect = self.apply_event(event);
        self.note_waiting_items();
        effect
    }

    pub(crate) fn auth_config_resolved(&mut self, config: AuthConfig) -> Option<Effect> {
        self.auth_config = Some(config);
        self.auth_state = AuthState::InitialAuthInProgress;
        self.open_login()
    }

    pub(crate) fn refresh_tick(&mut self) -> Option<Effect> {
        if self.auth_config.is_none() || !self.auth_state.is_authenticated() {
            return None;
        }
        Some(Effect::RefreshTokens)
    }
}

#[cfg(test)]
#[path = "initial_sign_in_tests.rs"]
mod tests;
