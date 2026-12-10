#[derive(Clone, Debug, PartialEq, Eq)]
pub enum AuthState {
    Authenticated,
    InitialAuthRequired,
    InitialAuthInProgress,
    InitialAuthError { message: String },
    ReauthRequired { reason: String },
    ReauthInProgress { reason: String },
    ReauthError { reason: String, message: String },
}

impl AuthState {
    pub fn is_authenticated(&self) -> bool {
        matches!(self, AuthState::Authenticated)
    }

    pub fn blocks_ui(&self) -> bool {
        !self.is_authenticated()
    }

    pub fn is_sign_in_pending(&self) -> bool {
        self.blocks_ui()
    }

    pub fn is_in_progress(&self) -> bool {
        matches!(
            self,
            AuthState::InitialAuthInProgress | AuthState::ReauthInProgress { .. }
        )
    }
}

pub const ENGINE_UPDATE_REQUIRED_MESSAGE: &str =
    "Your organisation's policy needs a newer version of Ellmgate. Ask your IT team to update it.";

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub enum ConfigState {
    #[default]
    Ready,
    Provisioning,
    LicenseBlocked {
        message: String,
    },
    NoModels {
        message: String,
    },
    Failed {
        reason: String,
        message: String,
    },
    EngineUpdateRequired,
}

impl ConfigState {
    pub fn is_ready(&self) -> bool {
        matches!(self, ConfigState::Ready)
    }

    pub fn blocks_ui(&self) -> bool {
        !self.is_ready()
    }

    pub fn is_in_progress(&self) -> bool {
        matches!(self, ConfigState::Provisioning)
    }

    pub fn is_retryable(&self) -> bool {
        matches!(
            self,
            ConfigState::LicenseBlocked { .. }
                | ConfigState::NoModels { .. }
                | ConfigState::Failed { .. }
        )
    }

    pub fn message(&self) -> Option<&str> {
        match self {
            ConfigState::LicenseBlocked { message }
            | ConfigState::NoModels { message }
            | ConfigState::Failed { message, .. } => Some(message.as_str()),
            ConfigState::EngineUpdateRequired => Some(ENGINE_UPDATE_REQUIRED_MESSAGE),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn authenticated_does_not_block() {
        assert!(!AuthState::Authenticated.blocks_ui());
    }

    #[test]
    fn enterprise_states_classify_as_enterprise_pending() {
        assert!(AuthState::InitialAuthRequired.is_sign_in_pending());
        assert!(
            AuthState::ReauthRequired {
                reason: "entra".to_string()
            }
            .is_sign_in_pending()
        );
    }

    #[test]
    fn config_ready_does_not_block() {
        assert!(ConfigState::Ready.is_ready());
        assert!(!ConfigState::Ready.blocks_ui());
        assert!(!ConfigState::Ready.is_retryable());
    }

    #[test]
    fn config_default_is_ready() {
        assert_eq!(ConfigState::default(), ConfigState::Ready);
    }

    #[test]
    fn provisioning_blocks_but_is_not_retryable() {
        let state = ConfigState::Provisioning;
        assert!(state.blocks_ui());
        assert!(state.is_in_progress());
        assert!(!state.is_retryable());
    }

    #[test]
    fn enforcement_failures_block_and_offer_retry() {
        let not_activated = ConfigState::LicenseBlocked {
            message: "activate a licence".to_string(),
        };
        let no_models = ConfigState::NoModels {
            message: "no models".to_string(),
        };
        let failed = ConfigState::Failed {
            reason: "unreachable".to_string(),
            message: "could not reach the admin console".to_string(),
        };
        for state in [&not_activated, &no_models, &failed] {
            assert!(state.blocks_ui());
            assert!(state.is_retryable());
            assert!(!state.is_in_progress());
            assert!(state.message().is_some());
        }
        assert_eq!(not_activated.message(), Some("activate a licence"));
    }

    #[test]
    fn an_engine_update_blocks_without_a_retry() {
        let state = ConfigState::EngineUpdateRequired;
        assert!(state.blocks_ui());
        assert!(!state.is_retryable());
        assert!(!state.is_in_progress());
        assert_eq!(state.message(), Some(ENGINE_UPDATE_REQUIRED_MESSAGE));
    }
}
