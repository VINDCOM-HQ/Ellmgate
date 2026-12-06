use desktop_oidc::challenge::{
    ChallengeOutcome, ChallengeRequest, ChallengeStep, discover_local_issuer, outcome_message,
};
use desktop_oidc::refusal::Source;
use desktop_oidc::{OidcTokens, SignInChecks, TokenError};
use serde::Serialize;

use super::method::SsoSettings;
use super::{SignInFailure, SignInState};

pub(crate) const MAX_EMAIL_CHARS: usize = 320;
pub(crate) const MAX_PASSWORD_CHARS: usize = 1024;
const ENTER_NEW_PASSWORD: &str = "Enter a new password.";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum PasswordRefusal {
    InvalidCredentials,
    TemporaryPasswordExpired,
    InvalidNewPassword,
    SessionExpired,
    RateLimited,
    NotAvailable,
    Refused,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, specta::Type)]
#[serde(tag = "outcome", rename_all = "snake_case")]
pub enum PasswordSignIn {
    SignedIn {
        state: SignInState,
    },
    PasswordChangeRequired,
    Refused {
        refusal: PasswordRefusal,
        message: String,
    },
}

pub(crate) enum Settled {
    Tokens(OidcTokens),
    Reply {
        keep_session: Option<String>,
        reply: PasswordSignIn,
    },
}

#[derive(Default)]
pub(crate) struct PendingChange(std::sync::Mutex<Option<String>>);

impl PendingChange {
    pub(crate) fn put(&self, auth_session: Option<String>) {
        match self.0.lock() {
            Ok(mut slot) => *slot = auth_session,
            Err(poisoned) => *poisoned.into_inner() = auth_session,
        }
    }

    pub(crate) fn take(&self) -> Option<String> {
        match self.0.lock() {
            Ok(mut slot) => slot.take(),
            Err(poisoned) => poisoned.into_inner().take(),
        }
    }

    #[cfg(test)]
    pub(crate) fn holds(&self) -> bool {
        self.0.lock().map(|slot| slot.is_some()).unwrap_or(false)
    }
}

fn refused(refusal: PasswordRefusal, outcome: &ChallengeOutcome) -> PasswordSignIn {
    PasswordSignIn::Refused {
        refusal,
        message: outcome_message(outcome),
    }
}

pub(crate) fn settle(outcome: ChallengeOutcome) -> Settled {
    let reply = |keep_session: Option<String>, reply: PasswordSignIn| Settled::Reply {
        keep_session,
        reply,
    };
    match outcome {
        ChallengeOutcome::SignedIn(tokens) => Settled::Tokens(tokens),
        ChallengeOutcome::PasswordChangeRequired { auth_session } => {
            reply(Some(auth_session), PasswordSignIn::PasswordChangeRequired)
        }
        ChallengeOutcome::InvalidNewPassword {
            ref auth_session, ..
        } => {
            let kept = auth_session.clone();
            reply(
                Some(kept),
                refused(PasswordRefusal::InvalidNewPassword, &outcome),
            )
        }
        ChallengeOutcome::InvalidCredentials => {
            reply(None, refused(PasswordRefusal::InvalidCredentials, &outcome))
        }
        ChallengeOutcome::TemporaryPasswordExpired => reply(
            None,
            refused(PasswordRefusal::TemporaryPasswordExpired, &outcome),
        ),
        ChallengeOutcome::SessionExpired => {
            reply(None, refused(PasswordRefusal::SessionExpired, &outcome))
        }
        ChallengeOutcome::RateLimited { .. } => {
            reply(None, refused(PasswordRefusal::RateLimited, &outcome))
        }
        ChallengeOutcome::NotAvailable => {
            reply(None, refused(PasswordRefusal::NotAvailable, &outcome))
        }
        ChallengeOutcome::Refused(_) => reply(None, refused(PasswordRefusal::Refused, &outcome)),
    }
}

pub(crate) fn local_reply(refusal: PasswordRefusal) -> PasswordSignIn {
    let outcome = match refusal {
        PasswordRefusal::SessionExpired => ChallengeOutcome::SessionExpired,
        PasswordRefusal::InvalidNewPassword => ChallengeOutcome::InvalidNewPassword {
            auth_session: String::new(),
            message: String::from(ENTER_NEW_PASSWORD),
        },
        _ => ChallengeOutcome::InvalidCredentials,
    };
    refused(refusal, &outcome)
}

pub(crate) fn credentials_acceptable(email: &str, password: &str) -> bool {
    let email_chars = email.trim().chars().count();
    let password_chars = password.chars().count();
    (3..=MAX_EMAIL_CHARS).contains(&email_chars)
        && (1..=MAX_PASSWORD_CHARS).contains(&password_chars)
}

pub(crate) fn new_password_acceptable(new_password: &str) -> bool {
    (1..=MAX_PASSWORD_CHARS).contains(&new_password.chars().count())
}

pub(crate) fn require_community(settings: &SsoSettings) -> Result<(), SignInFailure> {
    if settings.source == Source::Community {
        Ok(())
    } else {
        Err(SignInFailure::NotConfigured)
    }
}

pub(crate) fn failure_of(error: &TokenError) -> SignInFailure {
    match error {
        TokenError::NotSent | TokenError::Indeterminate => SignInFailure::Unreachable,
        _ => SignInFailure::SignInRejected,
    }
}

pub(crate) async fn challenge(
    settings: &SsoSettings,
    step: &ChallengeStep<'_>,
) -> Result<ChallengeOutcome, SignInFailure> {
    let issuer = discover_local_issuer(&super::method::issuer_of(settings))
        .await
        .map_err(|_| SignInFailure::Unreachable)?;
    let request = ChallengeRequest {
        issuer: &issuer,
        client_id: &settings.client_id,
        scopes: &settings.scopes,
    };
    desktop_oidc::challenge::sign_in(&request, step, SignInChecks::default())
        .await
        .map_err(|error| failure_of(&error))
}

#[cfg(test)]
#[path = "password_tests.rs"]
mod tests;
