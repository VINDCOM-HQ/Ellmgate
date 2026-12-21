use std::io::{BufRead, IsTerminal, Write};

use desktop_oidc::bearer_for;
use ellmgate_client::Client;
use ellmgate_tui_core::config::AuthConfig;
use ellmgate_tui_core::local_sign_in::{
    self, LocalOutcome, LocalStep, MAX_EMAIL_CHARS, MAX_PASSWORD_CHARS, Secret,
};
use ellmgate_tui_core::tokens::UserTokens;

use crate::enrollment_cli::{EXIT_FAILED, EXIT_OK, EXIT_USAGE, InputError, read_hidden_line};
use crate::sign_in_audit::{self, SignInKind};

pub(crate) const COMMAND: &str = "sign-in";
pub(crate) const NEEDS_TERMINAL: &str = "sign-in asks for your password at the terminal; it never reads a password from a pipe, a file or an argument.";
pub(crate) const USE_THE_APP: &str =
    "Start ellmgate-tui to sign in with your organisation's identity provider.";
pub(crate) const CANCELLED: &str = "Sign-in cancelled.";
pub(crate) const PASSWORDS_DIFFER: &str = "The two passwords do not match.";
const EMAIL_PROMPT: &str = "Email: ";
const PASSWORD_PROMPT: &str = "Password (not shown): ";
const NEW_PASSWORD_PROMPT: &str = "New password (not shown): ";
const CONFIRM_PROMPT: &str = "Confirm the new password (not shown): ";
const CHANGE_NOTICE: &str =
    "Your administrator gave you a temporary password. Choose your own to finish signing in.";
const MAX_MISMATCHES: usize = 3;
const AUDIT_FLUSH_LIMIT: std::time::Duration = std::time::Duration::from_secs(5);

pub(crate) trait Prompter {
    fn line(&mut self, prompt: &str) -> Result<String, InputError>;
    fn hidden(&mut self, prompt: &str) -> Result<Secret, InputError>;
    fn say(&mut self, message: &str);
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Failure {
    Cancelled,
    Rejected(String),
}

impl From<InputError> for Failure {
    fn from(error: InputError) -> Self {
        match error {
            InputError::Cancelled => Self::Cancelled,
            InputError::Rejected(message) => Self::Rejected(message),
        }
    }
}

fn read_email(prompter: &mut dyn Prompter) -> Result<String, Failure> {
    let email = prompter.line(EMAIL_PROMPT)?.trim().to_string();
    if email.is_empty() || email.chars().count() > MAX_EMAIL_CHARS {
        return Err(Failure::Rejected(String::from(
            "Enter a valid email address.",
        )));
    }
    Ok(email)
}

fn read_password(prompter: &mut dyn Prompter, prompt: &str) -> Result<Secret, Failure> {
    let secret = prompter.hidden(prompt)?;
    if secret.is_empty() {
        return Err(Failure::Cancelled);
    }
    if secret.chars() > MAX_PASSWORD_CHARS {
        return Err(Failure::Rejected(String::from("The password is too long.")));
    }
    Ok(secret)
}

fn read_new_password(prompter: &mut dyn Prompter) -> Result<Secret, Failure> {
    for _ in 0..MAX_MISMATCHES {
        let chosen = read_password(prompter, NEW_PASSWORD_PROMPT)?;
        let confirmed = read_password(prompter, CONFIRM_PROMPT)?;
        if chosen.expose() == confirmed.expose() {
            return Ok(chosen);
        }
        prompter.say(PASSWORDS_DIFFER);
    }
    Err(Failure::Rejected(String::from(PASSWORDS_DIFFER)))
}

pub(crate) async fn drive(
    prompter: &mut dyn Prompter,
    mut sign_in: impl AsyncFnMut(&LocalStep) -> LocalOutcome,
) -> Result<(String, UserTokens), Failure> {
    let email = read_email(prompter)?;
    let mut step = LocalStep::Password {
        email: email.clone(),
        password: read_password(prompter, PASSWORD_PROMPT)?,
    };
    loop {
        let outcome = sign_in(&step).await;
        drop(step);
        let auth_session = match outcome {
            LocalOutcome::SignedIn(tokens) => return Ok((email, *tokens)),
            LocalOutcome::PasswordChangeRequired { auth_session } => {
                prompter.say(CHANGE_NOTICE);
                auth_session
            }
            LocalOutcome::InvalidNewPassword {
                auth_session,
                message,
            } => {
                prompter.say(&message);
                auth_session
            }
            LocalOutcome::Restart(message) | LocalOutcome::Failed(message) => {
                return Err(Failure::Rejected(message));
            }
        };
        step = LocalStep::PasswordChange {
            email: email.clone(),
            auth_session,
            new_password: read_new_password(prompter)?,
        };
    }
}

struct Terminal;

impl Prompter for Terminal {
    fn line(&mut self, prompt: &str) -> Result<String, InputError> {
        eprint!("{prompt}");
        let _ = std::io::stderr().flush();
        let mut line = String::new();
        std::io::stdin()
            .lock()
            .read_line(&mut line)
            .map_err(|_| InputError::Rejected(String::from("The input could not be read.")))?;
        Ok(line)
    }

    fn hidden(&mut self, prompt: &str) -> Result<Secret, InputError> {
        let bytes = read_hidden_line(prompt)?;
        let text = std::str::from_utf8(&bytes)
            .map_err(|_| InputError::Rejected(String::from("The input is not valid text.")))?;
        Ok(Secret::from_text(text.to_string()))
    }

    fn say(&mut self, message: &str) {
        eprintln!("{message}");
    }
}

async fn local_config(client: &Client) -> Result<AuthConfig, String> {
    let settings = match client.sign_in_settings().await {
        Ok(settings) => settings,
        Err(error) => {
            let Some(refusal) = error.downcast_ref::<ellmgate_client::EngineError>() else {
                return Err(String::from(local_sign_in::UNREACHABLE));
            };
            return Err(crate::auth_effects::resolve_failure_message(
                client,
                Some(refusal.code.as_str()),
            )
            .await);
        }
    };
    let config = ellmgate_tui_core::config::from_settings(settings)
        .ok_or_else(|| String::from(local_sign_in::UNUSABLE_REPLY))?;
    if !local_sign_in::uses_local_sign_in(&config) {
        return Err(format!("{} {USE_THE_APP}", local_sign_in::NOT_LOCAL));
    }
    Ok(config)
}

async fn verify(config: &AuthConfig, client: &Client, tokens: &UserTokens) -> Result<(), String> {
    let accepted = match client
        .set_session_bearer(
            bearer_for(tokens),
            true,
            desktop_oidc::authenticated_at(tokens),
        )
        .await
    {
        Ok(()) => {
            sign_in_audit::note(sign_in_audit::signed_in(SignInKind::Interactive));
            let _ = client
                .end_session(ellmgate_client::SessionEnd::SignedOut)
                .await;
            Ok(())
        }
        Err(error) => {
            sign_in_audit::note(sign_in_audit::bearer_refused(&error));
            Err(error.message())
        }
    };
    let _ = ellmgate_tui_core::oidc_sign_in::revoke(config, tokens).await;
    accepted
}

async fn with_engine() -> anyhow::Result<i32> {
    let managed_dir = ellmgate_tui_core::managed_dir::user_state_dir()?;
    let sidecar = crate::sidecar::spawn(&managed_dir, None).await?;
    let client = sidecar.client(None);
    let config = match local_config(&client).await {
        Ok(config) => config,
        Err(message) => {
            eprintln!("{message}");
            return Ok(EXIT_FAILED);
        }
    };
    let signed = drive(&mut Terminal, async |step: &LocalStep| {
        let outcome = local_sign_in::sign_in(&config, step).await;
        crate::local_sign_in_effects::note_local_failure(&outcome);
        outcome
    })
    .await;
    let code = match signed {
        Ok((email, tokens)) => match verify(&config, &client, &tokens).await {
            Ok(()) => {
                eprintln!(
                    "{email} signed in. Nothing is saved: Ellmgate asks you to sign in each time it starts."
                );
                EXIT_OK
            }
            Err(message) => {
                eprintln!("{message}");
                EXIT_FAILED
            }
        },
        Err(Failure::Cancelled) => {
            eprintln!("{CANCELLED}");
            EXIT_FAILED
        }
        Err(Failure::Rejected(message)) => {
            eprintln!("{message}");
            EXIT_FAILED
        }
    };
    crate::audit_outbox::flush(&client, AUDIT_FLUSH_LIMIT).await;
    Ok(code)
}

pub(crate) fn parse(args: &[String]) -> Option<Result<(), String>> {
    let (first, rest) = args.split_first()?;
    if first != COMMAND || args.iter().any(|arg| arg == "--help" || arg == "-h") {
        return None;
    }
    Some(if rest.is_empty() {
        Ok(())
    } else {
        Err(String::from(
            "sign-in takes no arguments; the email and password are asked for at the terminal",
        ))
    })
}

pub(crate) async fn run() -> i32 {
    if !std::io::stdin().is_terminal() {
        eprintln!("{NEEDS_TERMINAL}");
        return EXIT_USAGE;
    }
    match with_engine().await {
        Ok(code) => code,
        Err(error) => {
            eprintln!("{error:#}");
            EXIT_FAILED
        }
    }
}

#[cfg(test)]
#[path = "local_sign_in_cli_tests.rs"]
mod tests;
