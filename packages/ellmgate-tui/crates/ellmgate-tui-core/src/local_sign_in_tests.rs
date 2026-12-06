use super::*;

fn config(idp_type: IdpType, discovery: Option<&str>) -> AuthConfig {
    AuthConfig {
        admin_console_url: String::from("https://console.example.com"),
        idp_type,
        client_id: String::from("ellmgate-tui"),
        discovery_url: discovery.map(str::to_string),
        tenant_id: None,
        scopes: vec![String::from("openid")],
        redirect_uri: String::from(crate::config::DEFAULT_REDIRECT_URI),
        token_exchange: None,
    }
}

#[test]
fn a_secret_never_shows_in_debug_output() {
    let secret = Secret::from_text(String::from("hunter2-correct-horse"));
    assert_eq!(format!("{secret:?}"), "Secret(..)");
    let step = LocalStep::Password {
        email: String::from("member@corp.example"),
        password: Secret::from_text(String::from("hunter2-correct-horse")),
    };
    let shown = format!("{step:?}");
    assert!(!shown.contains("hunter2"));
    assert!(!shown.contains("member@corp.example"));
    let outcome = LocalOutcome::PasswordChangeRequired {
        auth_session: Secret::from_text(String::from("session-handle")),
    };
    assert!(!format!("{outcome:?}").contains("session-handle"));
}

#[test]
fn a_secret_takes_printable_characters_up_to_its_limit() {
    let mut secret = Secret::new();
    assert!(secret.push('a', 2));
    assert!(!secret.push('\u{7}', 2));
    assert!(secret.push('\u{e9}', 2));
    assert!(!secret.push('b', 2));
    assert_eq!(secret.expose(), "a\u{e9}");
    secret.pop();
    assert_eq!(secret.chars(), 1);
}

#[test]
fn taking_a_secret_leaves_an_empty_one_and_wiping_clears_it() {
    let mut secret = Secret::from_text(String::from("pw"));
    let taken = secret.take();
    assert!(secret.is_empty());
    assert_eq!(taken.expose(), "pw");
    let mut text = String::from("abc");
    wipe(&mut text);
    assert!(text.is_empty());
}

#[test]
fn the_issuer_is_the_local_discovery_address_without_its_suffix() {
    let local = config(
        IdpType::Local,
        Some("https://console.example.com/.well-known/openid-configuration"),
    );
    assert_eq!(
        issuer_of(&local),
        Ok(String::from("https://console.example.com"))
    );
    assert_eq!(
        issuer_of(&config(
            IdpType::Oidc,
            Some("https://idp.example/.well-known/openid-configuration")
        )),
        Err(String::from(NOT_LOCAL))
    );
    assert!(issuer_of(&config(IdpType::Local, None)).is_err());
    assert!(uses_local_sign_in(&local));
}

#[test]
fn each_challenge_outcome_becomes_one_local_outcome() {
    let tokens = desktop_oidc::OidcTokens {
        access_token: String::from("at"),
        refresh_token: Some(String::from("rt")),
        id_token: None,
        expires_at: 10,
    };
    assert!(matches!(
        outcome_from(Ok(ChallengeOutcome::SignedIn(tokens))),
        LocalOutcome::SignedIn(signed) if signed.access_token == "at" && signed.expires_at_ms == 10_000
    ));
    assert!(matches!(
        outcome_from(Ok(ChallengeOutcome::PasswordChangeRequired { auth_session: String::from("s") })),
        LocalOutcome::PasswordChangeRequired { auth_session } if auth_session.expose() == "s"
    ));
    assert!(matches!(
        outcome_from(Ok(ChallengeOutcome::InvalidNewPassword { auth_session: String::from("s"), message: String::from("Too short") })),
        LocalOutcome::InvalidNewPassword { message, .. } if message == "Too short"
    ));
    assert!(matches!(
        outcome_from(Ok(ChallengeOutcome::SessionExpired)),
        LocalOutcome::Restart(_)
    ));
    assert!(matches!(
        outcome_from(Ok(ChallengeOutcome::InvalidCredentials)),
        LocalOutcome::Failed(message) if message == "Invalid credentials."
    ));
    assert!(matches!(
        outcome_from(Ok(ChallengeOutcome::RateLimited { retry_after_secs: 9 })),
        LocalOutcome::Failed(message) if message.contains("9 seconds")
    ));
    assert!(matches!(
        outcome_from(Err(TokenError::NotSent)),
        LocalOutcome::Failed(message) if message == UNREACHABLE
    ));
    assert!(matches!(
        outcome_from(Err(TokenError::InvalidResponse)),
        LocalOutcome::Failed(message) if message == UNUSABLE_REPLY
    ));
}

#[tokio::test]
async fn an_enterprise_configuration_never_reaches_the_challenge_endpoint() {
    let step = LocalStep::Password {
        email: String::from("a@corp.example"),
        password: Secret::from_text(String::from("pw")),
    };
    let outcome = sign_in(
        &config(
            IdpType::Oidc,
            Some("https://idp.example/.well-known/openid-configuration"),
        ),
        &step,
    )
    .await;
    assert!(matches!(outcome, LocalOutcome::Failed(message) if message == NOT_LOCAL));
}
