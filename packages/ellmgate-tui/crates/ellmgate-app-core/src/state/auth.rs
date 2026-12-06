use super::*;

pub const SIGN_IN_NOT_ACCEPTED_MESSAGE: &str = "Ellmgate still can't accept your sign-in after you signed in again. Ask IT to check your organisation's sign-in provider settings for Ellmgate.";

impl AppState {
    pub(crate) fn close_login_overlay(&mut self) {
        if matches!(self.overlay, Some(Overlay::Login(_))) {
            self.overlay = None;
        }
    }

    pub(crate) fn maybe_provision(&mut self) -> Option<Effect> {
        if self.auth_config.is_none() {
            self.config_state = ConfigState::Ready;
            return None;
        }
        self.config_state = ConfigState::Provisioning;
        Some(Effect::ProvisionConfig)
    }

    pub(crate) fn sign_out_user(&mut self) -> Option<Effect> {
        if self.auth_config.is_none() {
            self.toast("not signed in");
            return None;
        }
        self.transcript = None;
        self.sessions.clear();
        self.prompt_history.clear();
        self.saved_drafts.clear();
        self.sensitive_scope = None;
        self.session_expiry = None;
        self.engine_sign_in = EngineSignIn::Own;
        self.config_state = ConfigState::Ready;
        self.auth_state = AuthState::InitialAuthRequired;
        let state = self.fresh_login_state();
        self.overlay = Some(Overlay::Login(state));
        self.toast("signed out");
        Some(Effect::SignOutUser)
    }

    pub(crate) fn config_gate_key(&mut self, code: KeyCode) -> Option<Effect> {
        match code {
            KeyCode::Char('q') => {
                self.should_quit = true;
                None
            }
            KeyCode::Char('r') | KeyCode::Char('R') | KeyCode::Enter
                if self.config_state.is_retryable() =>
            {
                self.config_state = ConfigState::Provisioning;
                Some(Effect::ProvisionConfig)
            }
            _ => None,
        }
    }

    pub(crate) fn begin_reauth_overlay(&mut self) -> Option<Effect> {
        if self.overlay.is_some() && !matches!(self.overlay, Some(Overlay::Login(_))) {
            self.reauth_pending = true;
            return None;
        }
        self.reauth_pending = false;
        self.open_login()
    }

    pub(crate) fn require_runtime_reauth(
        &mut self,
        reason: ellmgate_client::ExpiryReason,
    ) -> Option<Effect> {
        self.last_sign_in_was_fresh = false;
        self.engine_sign_in = EngineSignIn::Own;
        let effect = self.expire_runtime_session();
        if effect.is_some() {
            self.note_session_expiry(reason);
        }
        effect
    }

    pub(crate) fn require_runtime_reauthentication(&mut self) -> Option<Effect> {
        if !self.last_sign_in_was_fresh || !self.signed_in_with_enterprise() {
            return self
                .require_runtime_reauth(ellmgate_client::ExpiryReason::InteractiveSignInRequired);
        }
        self.last_sign_in_was_fresh = false;
        self.auth_state = AuthState::ReauthInProgress {
            reason: "sign-in not accepted".into(),
        };
        self.reauth_pending = false;
        let state = self.fresh_login_state();
        self.overlay = Some(Overlay::Login(state));
        self.set_login_error(SIGN_IN_NOT_ACCEPTED_MESSAGE);
        Some(Effect::ForgetStoredSignIn { then_login: false })
    }

    fn signed_in_with_enterprise(&self) -> bool {
        self.auth_state.is_authenticated() && self.auth_config.is_some()
    }

    fn expire_runtime_session(&mut self) -> Option<Effect> {
        if self.auth_config.is_none() || !self.auth_state.is_authenticated() {
            return None;
        }
        self.fresh_sign_in_required = true;
        self.auth_state = AuthState::ReauthInProgress {
            reason: "session expired".into(),
        };
        self.toast("Your session has expired. Sign in again to continue.");
        let then_login = matches!(
            self.begin_reauth_overlay(),
            Some(Effect::StartEnterpriseLogin)
        );
        Some(Effect::ForgetStoredSignIn { then_login })
    }

    pub(crate) fn set_login_error(&mut self, message: &str) {
        if let Some(Overlay::Login(state)) = self.overlay.as_mut() {
            state.error = Some(message.to_string());
            state.submitting = false;
        }
    }

    pub(crate) fn login_key(&mut self, code: KeyCode) -> Option<Effect> {
        let Some(Overlay::Login(state)) = self.overlay.as_ref() else {
            return None;
        };
        if state.form.is_some() {
            return self.local_login_key(code);
        }
        if state.submitting {
            return self.enterprise_login_waiting_key(code);
        }
        match code {
            KeyCode::Char('r') | KeyCode::Char('R') | KeyCode::Enter => {
                if let Some(Overlay::Login(state)) = self.overlay.as_mut() {
                    state.submitting = true;
                    state.error = None;
                    state.auth_url = None;
                    state.device_code = None;
                }
                Some(Effect::StartEnterpriseLogin)
            }
            _ => None,
        }
    }
}

#[cfg(test)]
mod provider_credential_tests {
    use super::*;

    fn with_provider() -> AppState {
        let mut app = AppState::new();
        app.providers = vec![(String::from("anthropic"), String::from("Anthropic"))];
        app
    }

    #[test]
    fn provider_signout_is_not_a_command() {
        let mut app = with_provider();
        assert!(app.dispatch_command("signout").is_none());
        assert!(app.dispatch_command("login").is_none());
        assert!(app.overlay.is_none());
        app.open_command_palette();
        let Some(Overlay::Commands(picker)) = &app.overlay else {
            panic!("the command palette opens");
        };
        assert!(
            picker
                .items
                .iter()
                .all(|item| item.id != "signout" && item.id != "login")
        );
    }
}

#[cfg(test)]
mod runtime_session_expiry_tests {
    use super::*;

    fn config(idp_type: IdpType) -> AuthConfig {
        AuthConfig {
            admin_console_url: "https://console.example.com".into(),
            idp_type,
            client_id: "ellmgate-tui".into(),
            discovery_url: None,
            tenant_id: None,
            scopes: Vec::new(),
            redirect_uri: "http://localhost:19284/auth/callback".into(),
            token_exchange: None,
        }
    }

    fn signed_in(idp_type: IdpType) -> AppState {
        let mut app = AppState::new();
        app.auth_config = Some(config(idp_type));
        app.auth_state = AuthState::Authenticated;
        app
    }

    #[test]
    fn an_expired_engine_session_starts_one_interactive_enterprise_sign_in() {
        let mut app = signed_in(IdpType::Oidc);
        assert!(matches!(
            app.apply(AppEvent::RuntimeSessionExpired(
                ellmgate_client::ExpiryReason::Idle
            )),
            Some(Effect::ForgetStoredSignIn { then_login: true })
        ));
        assert!(matches!(app.auth_state, AuthState::ReauthInProgress { .. }));
        assert!(matches!(app.overlay, Some(Overlay::Login(_))));
        assert!(app.fresh_sign_in_required);
        assert!(
            app.apply(AppEvent::RuntimeSessionExpired(
                ellmgate_client::ExpiryReason::Idle
            ))
            .is_none()
        );
        assert!(app.apply(AppEvent::RefreshTick).is_none());
    }

    #[test]
    fn a_completed_sign_in_clears_the_forced_fresh_login() {
        let mut app = signed_in(IdpType::Oidc);
        app.apply(AppEvent::RuntimeSessionExpired(
            ellmgate_client::ExpiryReason::Idle,
        ));
        assert!(app.fresh_sign_in_required);
        app.apply(AppEvent::AuthSucceeded(Box::new(UserTokens {
            access_token: String::from("a"),
            refresh_token: None,
            id_token: Some(String::from("i")),
            expires_at_ms: u64::MAX,
            scope: None,
        })));
        assert!(!app.fresh_sign_in_required);
    }

    #[test]
    fn an_expired_engine_session_asks_a_local_issuer_user_for_the_password_again() {
        let mut app = signed_in(IdpType::Local);
        assert!(matches!(
            app.apply(AppEvent::RuntimeSessionExpired(
                ellmgate_client::ExpiryReason::Idle
            )),
            Some(Effect::ForgetStoredSignIn { then_login: false })
        ));
        assert!(matches!(app.auth_state, AuthState::ReauthInProgress { .. }));
        assert!(matches!(
            &app.overlay,
            Some(Overlay::Login(state)) if state.form.is_some() && !state.submitting
        ));
        let toast = app
            .toast
            .as_ref()
            .map(|toast| toast.text.clone())
            .unwrap_or_default();
        assert!(toast.contains("session has expired"), "{toast}");
    }

    fn fresh_tokens() -> Box<UserTokens> {
        Box::new(UserTokens {
            access_token: String::from("a"),
            refresh_token: None,
            id_token: Some(String::from("i")),
            expires_at_ms: u64::MAX,
            scope: None,
        })
    }

    #[test]
    fn an_expiry_behind_another_overlay_still_forgets_the_stored_sign_in() {
        let mut app = signed_in(IdpType::Oidc);
        app.overlay = Some(Overlay::Help);
        assert!(matches!(
            app.apply(AppEvent::RuntimeSessionExpired(
                ellmgate_client::ExpiryReason::Idle
            )),
            Some(Effect::ForgetStoredSignIn { then_login: false })
        ));
        assert!(app.reauth_pending);
    }

    #[test]
    fn a_reauthentication_demand_before_any_fresh_sign_in_forces_one() {
        let mut app = signed_in(IdpType::Oidc);
        assert!(matches!(
            app.apply(AppEvent::RuntimeReauthenticationRequired),
            Some(Effect::ForgetStoredSignIn { then_login: true })
        ));
        assert!(app.fresh_sign_in_required);
    }

    #[test]
    fn a_reauthentication_demand_after_a_forced_interactive_sign_in_stops_and_points_to_it() {
        let mut app = signed_in(IdpType::Oidc);
        app.apply(AppEvent::RuntimeSessionExpired(
            ellmgate_client::ExpiryReason::Idle,
        ));
        app.apply(AppEvent::AuthSucceeded(fresh_tokens()));
        app.auth_state = AuthState::Authenticated;
        app.overlay = None;
        assert!(matches!(
            app.apply(AppEvent::RuntimeReauthenticationRequired),
            Some(Effect::ForgetStoredSignIn { then_login: false })
        ));
        let error = match app.overlay.as_ref() {
            Some(Overlay::Login(state)) => state.error.clone().unwrap_or_default(),
            _ => String::new(),
        };
        assert_eq!(error, SIGN_IN_NOT_ACCEPTED_MESSAGE);
        assert!(app.auth_state.blocks_ui());
    }

    #[test]
    fn without_managed_sign_in_an_expiry_changes_nothing() {
        let mut app = AppState::new();
        let before = app.auth_state.clone();
        assert!(
            app.apply(AppEvent::RuntimeSessionExpired(
                ellmgate_client::ExpiryReason::Idle
            ))
            .is_none()
        );
        assert_eq!(app.auth_state, before);
        assert!(app.overlay.is_none());
    }
}
