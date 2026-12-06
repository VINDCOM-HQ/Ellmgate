use std::collections::VecDeque;

use super::*;

struct Scripted {
    lines: VecDeque<Result<String, InputError>>,
    hidden: VecDeque<Result<String, InputError>>,
    said: Vec<String>,
}

impl Scripted {
    fn new(email: &str, hidden: &[&str]) -> Self {
        Self {
            lines: VecDeque::from([Ok(format!("{email}\n"))]),
            hidden: hidden.iter().map(|text| Ok(text.to_string())).collect(),
            said: Vec::new(),
        }
    }
}

impl Prompter for Scripted {
    fn line(&mut self, _prompt: &str) -> Result<String, InputError> {
        self.lines.pop_front().unwrap_or(Err(InputError::Cancelled))
    }

    fn hidden(&mut self, _prompt: &str) -> Result<Secret, InputError> {
        self.hidden
            .pop_front()
            .unwrap_or(Err(InputError::Cancelled))
            .map(Secret::from_text)
    }

    fn say(&mut self, message: &str) {
        self.said.push(message.to_string());
    }
}

fn tokens() -> UserTokens {
    UserTokens {
        access_token: String::from("at"),
        refresh_token: Some(String::from("rt")),
        id_token: None,
        expires_at_ms: 1,
        scope: None,
    }
}

fn session() -> Secret {
    Secret::from_text(String::from("session"))
}

#[derive(Debug, PartialEq, Eq)]
enum Sent {
    Password(String, String),
    Change(String, String),
}

fn sent(step: &LocalStep) -> Sent {
    match step {
        LocalStep::Password { email, password } => {
            Sent::Password(email.clone(), password.expose().to_string())
        }
        LocalStep::PasswordChange {
            auth_session,
            new_password,
            ..
        } => Sent::Change(
            auth_session.expose().to_string(),
            new_password.expose().to_string(),
        ),
    }
}

#[test]
fn only_a_bare_sign_in_command_is_accepted() {
    assert_eq!(parse(&[String::from("sign-in")]), Some(Ok(())));
    assert!(matches!(
        parse(&[String::from("sign-in"), String::from("--password")]),
        Some(Err(_))
    ));
    assert_eq!(parse(&[String::from("project")]), None);
    assert_eq!(
        parse(&[String::from("sign-in"), String::from("--help")]),
        None
    );
    assert!(matches!(
        crate::cli::parse(["sign-in"]),
        Ok(crate::cli::Action::SignIn)
    ));
}

#[tokio::test]
async fn signs_in_with_the_email_and_the_hidden_password() {
    let mut prompter = Scripted::new(" member@corp.example ", &["correct horse"]);
    let mut seen = Vec::new();
    let result = drive(&mut prompter, async |step: &LocalStep| {
        seen.push(sent(step));
        LocalOutcome::SignedIn(Box::new(tokens()))
    })
    .await;
    assert!(
        matches!(result, Ok((email, signed)) if email == "member@corp.example" && signed.access_token == "at")
    );
    assert_eq!(
        seen,
        vec![Sent::Password(
            String::from("member@corp.example"),
            String::from("correct horse")
        )]
    );
}

#[tokio::test]
async fn a_temporary_password_leads_to_the_forced_change() {
    let mut prompter = Scripted::new(
        "member@corp.example",
        &[
            "temporary",
            "a",
            "b",
            "my-own-pass",
            "my-own-pass",
            "longer-own-pass",
            "longer-own-pass",
        ],
    );
    let mut seen = Vec::new();
    let mut replies = VecDeque::from([
        LocalOutcome::PasswordChangeRequired {
            auth_session: session(),
        },
        LocalOutcome::InvalidNewPassword {
            auth_session: session(),
            message: String::from("Password must be at least 12 characters."),
        },
        LocalOutcome::SignedIn(Box::new(tokens())),
    ]);
    let result = drive(&mut prompter, async |step: &LocalStep| {
        seen.push(sent(step));
        replies
            .pop_front()
            .unwrap_or(LocalOutcome::Failed(String::new()))
    })
    .await;
    assert!(result.is_ok());
    assert_eq!(
        seen,
        vec![
            Sent::Password(
                String::from("member@corp.example"),
                String::from("temporary")
            ),
            Sent::Change(String::from("session"), String::from("my-own-pass")),
            Sent::Change(String::from("session"), String::from("longer-own-pass")),
        ]
    );
    assert!(prompter.said.contains(&String::from(PASSWORDS_DIFFER)));
    assert!(
        prompter
            .said
            .contains(&String::from("Password must be at least 12 characters."))
    );
}

#[tokio::test]
async fn a_refusal_ends_the_command_with_its_message() {
    let mut prompter = Scripted::new("member@corp.example", &["wrong"]);
    let result = drive(&mut prompter, async |_: &LocalStep| {
        LocalOutcome::Failed(String::from("Invalid credentials."))
    })
    .await;
    assert_eq!(
        result.map(|_| ()),
        Err(Failure::Rejected(String::from("Invalid credentials.")))
    );
}

#[tokio::test]
async fn an_empty_or_cancelled_password_sends_nothing() {
    for hidden in [&[""][..], &[][..]] {
        let mut prompter = Scripted::new("member@corp.example", hidden);
        let mut calls = 0;
        let result = drive(&mut prompter, async |_: &LocalStep| {
            calls += 1;
            LocalOutcome::SignedIn(Box::new(tokens()))
        })
        .await;
        assert_eq!(result.map(|_| ()), Err(Failure::Cancelled));
        assert_eq!(calls, 0);
    }
}

#[tokio::test]
async fn an_empty_email_is_refused_before_the_password_is_asked() {
    let mut prompter = Scripted::new("   ", &["never-asked"]);
    let result = drive(&mut prompter, async |_: &LocalStep| {
        LocalOutcome::SignedIn(Box::new(tokens()))
    })
    .await;
    assert!(matches!(result, Err(Failure::Rejected(_))));
    assert_eq!(prompter.hidden.len(), 1);
}
