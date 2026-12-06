use desktop_oidc::TokenError;
use desktop_oidc::challenge::{
    ChallengeOutcome, ChallengeRequest, ChallengeStep, discover_local_issuer, outcome_message,
};

use crate::config::{AuthConfig, IdpType};
use crate::oidc_sign_in::to_user_tokens;
use crate::tokens::UserTokens;

pub const MAX_EMAIL_CHARS: usize = 320;
pub const MAX_PASSWORD_CHARS: usize = 1024;
pub const UNREACHABLE: &str = "Could not reach the admin console.";
pub const UNUSABLE_REPLY: &str = "The admin console's sign-in reply could not be used.";
pub const NOT_LOCAL: &str = "This deployment signs in with your organisation's identity provider.";
const DISCOVERY_SUFFIX: &str = "/.well-known/openid-configuration";

#[derive(Default, PartialEq, Eq)]
pub struct Secret(String);

impl Secret {
    pub fn new() -> Self {
        Self(String::new())
    }

    pub fn from_text(text: String) -> Self {
        Self(text)
    }

    pub fn expose(&self) -> &str {
        &self.0
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    pub fn chars(&self) -> usize {
        self.0.chars().count()
    }

    pub fn push(&mut self, character: char, limit: usize) -> bool {
        if character.is_control() || self.chars() >= limit {
            return false;
        }
        self.0.push(character);
        true
    }

    pub fn pop(&mut self) {
        self.0.pop();
    }

    pub fn take(&mut self) -> Self {
        Self(std::mem::take(&mut self.0))
    }

    pub fn wipe(&mut self) {
        wipe(&mut self.0);
    }
}

pub fn wipe(text: &mut String) {
    let length = text.len();
    text.replace_range(.., &"\0".repeat(length));
    text.clear();
}

impl Drop for Secret {
    fn drop(&mut self) {
        self.wipe();
    }
}

impl std::fmt::Debug for Secret {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Secret(..)")
    }
}

pub enum LocalStep {
    Password {
        email: String,
        password: Secret,
    },
    PasswordChange {
        email: String,
        auth_session: Secret,
        new_password: Secret,
    },
}

impl LocalStep {
    pub fn email(&self) -> &str {
        match self {
            Self::Password { email, .. } | Self::PasswordChange { email, .. } => email,
        }
    }
}

impl std::fmt::Debug for LocalStep {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Password { .. } => f.write_str("LocalStep::Password(..)"),
            Self::PasswordChange { .. } => f.write_str("LocalStep::PasswordChange(..)"),
        }
    }
}

pub enum LocalOutcome {
    SignedIn(Box<UserTokens>),
    PasswordChangeRequired {
        auth_session: Secret,
    },
    InvalidNewPassword {
        auth_session: Secret,
        message: String,
    },
    Restart(String),
    Failed(String),
}

impl std::fmt::Debug for LocalOutcome {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::SignedIn(_) => f.write_str("SignedIn(..)"),
            Self::PasswordChangeRequired { .. } => f.write_str("PasswordChangeRequired(..)"),
            Self::InvalidNewPassword { message, .. } => f
                .debug_struct("InvalidNewPassword")
                .field("message", message)
                .finish_non_exhaustive(),
            Self::Restart(message) => f.debug_tuple("Restart").field(message).finish(),
            Self::Failed(message) => f.debug_tuple("Failed").field(message).finish(),
        }
    }
}

pub fn uses_local_sign_in(config: &AuthConfig) -> bool {
    config.idp_type == IdpType::Local
}

pub fn issuer_of(config: &AuthConfig) -> Result<String, String> {
    if !uses_local_sign_in(config) {
        return Err(String::from(NOT_LOCAL));
    }
    config
        .discovery_url
        .as_deref()
        .and_then(|url| url.strip_suffix(DISCOVERY_SUFFIX))
        .filter(|issuer| !issuer.is_empty())
        .map(str::to_string)
        .ok_or_else(|| String::from(UNUSABLE_REPLY))
}

fn token_failure(error: &TokenError) -> String {
    match error {
        TokenError::NotSent => String::from(UNREACHABLE),
        _ => String::from(UNUSABLE_REPLY),
    }
}

pub fn outcome_from(result: Result<ChallengeOutcome, TokenError>) -> LocalOutcome {
    match result {
        Ok(ChallengeOutcome::SignedIn(tokens)) => {
            LocalOutcome::SignedIn(Box::new(to_user_tokens(tokens)))
        }
        Ok(ChallengeOutcome::PasswordChangeRequired { auth_session }) => {
            LocalOutcome::PasswordChangeRequired {
                auth_session: Secret::from_text(auth_session),
            }
        }
        Ok(ChallengeOutcome::InvalidNewPassword {
            auth_session,
            message,
        }) => LocalOutcome::InvalidNewPassword {
            auth_session: Secret::from_text(auth_session),
            message,
        },
        Ok(outcome @ ChallengeOutcome::SessionExpired) => {
            LocalOutcome::Restart(outcome_message(&outcome))
        }
        Ok(outcome) => LocalOutcome::Failed(outcome_message(&outcome)),
        Err(error) => LocalOutcome::Failed(token_failure(&error)),
    }
}

fn challenge_step(step: &LocalStep) -> ChallengeStep<'_> {
    match step {
        LocalStep::Password { email, password } => ChallengeStep::Password {
            username: email.trim(),
            password: password.expose(),
        },
        LocalStep::PasswordChange {
            auth_session,
            new_password,
            ..
        } => ChallengeStep::PasswordChange {
            auth_session: auth_session.expose(),
            new_password: new_password.expose(),
        },
    }
}

pub async fn sign_in(config: &AuthConfig, step: &LocalStep) -> LocalOutcome {
    let issuer = match issuer_of(config) {
        Ok(issuer) => issuer,
        Err(message) => return LocalOutcome::Failed(message),
    };
    let local = match discover_local_issuer(&issuer).await {
        Ok(local) => local,
        Err(_) => return LocalOutcome::Failed(String::from(UNREACHABLE)),
    };
    let request = ChallengeRequest {
        issuer: &local,
        client_id: &config.client_id,
        scopes: &config.scopes,
    };
    let checks = desktop_oidc::SignInChecks {
        tenant: None,
        authenticated_after_secs: None,
    };
    outcome_from(desktop_oidc::challenge::sign_in(&request, &challenge_step(step), checks).await)
}

#[cfg(test)]
#[path = "local_sign_in_tests.rs"]
mod tests;
