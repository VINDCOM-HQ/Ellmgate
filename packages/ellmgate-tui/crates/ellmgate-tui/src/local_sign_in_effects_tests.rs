use ellmgate_tui_core::local_sign_in::Secret;

use super::*;

#[test]
fn only_a_signed_in_outcome_reaches_the_credential_store() {
    let tokens = UserTokens {
        access_token: String::from("at"),
        refresh_token: Some(String::from("rt")),
        id_token: None,
        expires_at_ms: 1,
        scope: None,
    };
    assert!(matches!(
        event_for_outcome(LocalOutcome::SignedIn(Box::new(tokens))),
        Ok(signed) if signed.access_token == "at"
    ));
    assert!(matches!(
        event_for_outcome(LocalOutcome::PasswordChangeRequired {
            auth_session: Secret::from_text(String::from("s"))
        }),
        Err(event) if matches!(*event, AppEvent::LocalSignInReply(LocalOutcome::PasswordChangeRequired { .. }))
    ));
    assert!(matches!(
        event_for_outcome(LocalOutcome::Failed(String::from("Invalid credentials."))),
        Err(event) if matches!(&*event, AppEvent::LocalSignInReply(LocalOutcome::Failed(message)) if message == "Invalid credentials.")
    ));
}
