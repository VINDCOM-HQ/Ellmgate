use ellmgate_tui_core::local_sign_in::{LocalOutcome, LocalStep, Secret};

use super::*;
use crate::login_form::LoginForm;

fn config(idp_type: IdpType) -> Box<AuthConfig> {
    Box::new(AuthConfig {
        admin_console_url: "https://console.example.com".into(),
        idp_type,
        client_id: "ellmgate-tui".into(),
        discovery_url: Some("https://console.example.com/.well-known/openid-configuration".into()),
        tenant_id: None,
        scopes: vec!["openid".into()],
        redirect_uri: "http://127.0.0.1:19284/auth/callback".into(),
        token_exchange: None,
    })
}

fn booted(idp_type: IdpType) -> (AppState, Option<Effect>) {
    let mut app = AppState::new();
    app.apply(AppEvent::BootAuth);
    let effect = app.apply(AppEvent::AuthConfigResolved(Some(config(idp_type))));
    (app, effect)
}

fn login(app: &AppState) -> &LoginState {
    match &app.overlay {
        Some(Overlay::Login(state)) => state,
        _ => panic!("the sign-in overlay is open"),
    }
}

fn key(app: &mut AppState, code: KeyCode) -> Option<Effect> {
    app.login_key(code)
}

fn type_text(app: &mut AppState, text: &str) {
    text.chars().for_each(|character| {
        key(app, KeyCode::Char(character));
    });
}

fn form_ready() -> AppState {
    let (mut app, _) = booted(IdpType::Local);
    app.apply(AppEvent::LocalSignInRequired(None));
    app
}

#[test]
fn a_community_deployment_first_tries_the_saved_sign_in_and_never_a_browser() {
    let (app, effect) = booted(IdpType::Local);
    assert!(matches!(effect, Some(Effect::ResumeLocalSignIn)));
    let state = login(&app);
    assert!(state.form.is_some());
    assert!(state.submitting);
    assert!(state.auth_url.is_none());
}

#[test]
fn an_enterprise_deployment_still_signs_in_in_the_browser() {
    let (app, effect) = booted(IdpType::Oidc);
    assert!(matches!(effect, Some(Effect::StartEnterpriseLogin)));
    assert!(login(&app).form.is_none());
}

#[test]
fn without_a_saved_sign_in_the_form_waits_for_input() {
    let mut app = form_ready();
    let state = login(&app);
    assert!(!state.submitting);
    assert!(state.error.is_none());
    assert!(
        key(&mut app, KeyCode::Char('r')).is_none(),
        "r is typed, not a retry"
    );
}

#[test]
fn typing_and_enter_submit_the_credentials_once() {
    let mut app = form_ready();
    type_text(&mut app, "member@corp.example");
    key(&mut app, KeyCode::Tab);
    type_text(&mut app, "correct horse battery");
    let effect = key(&mut app, KeyCode::Enter);
    let Some(Effect::SubmitLocalSignIn(LocalStep::Password { email, password })) = effect else {
        panic!("the sign-in is submitted");
    };
    assert_eq!(email, "member@corp.example");
    assert_eq!(password.expose(), "correct horse battery");
    assert!(login(&app).submitting);
    assert!(
        key(&mut app, KeyCode::Enter).is_none(),
        "no second submit while waiting"
    );
}

#[test]
fn a_forced_change_opens_the_new_password_screen_and_keeps_the_email() {
    let mut app = form_ready();
    type_text(&mut app, "member@corp.example");
    key(&mut app, KeyCode::Tab);
    type_text(&mut app, "temporary");
    key(&mut app, KeyCode::Enter);
    app.apply(AppEvent::LocalSignInReply(
        LocalOutcome::PasswordChangeRequired {
            auth_session: Secret::from_text("session".into()),
        },
    ));
    let state = login(&app);
    assert!(!state.submitting);
    let Some(LoginForm::NewPassword {
        email,
        auth_session,
        ..
    }) = &state.form
    else {
        panic!("the change screen is shown");
    };
    assert_eq!(email, "member@corp.example");
    assert_eq!(auth_session.expose(), "session");
}

#[test]
fn a_rejected_new_password_shows_the_rule_and_keeps_the_session() {
    let mut app = form_ready();
    app.apply(AppEvent::LocalSignInReply(
        LocalOutcome::PasswordChangeRequired {
            auth_session: Secret::from_text("session".into()),
        },
    ));
    type_text(&mut app, "short");
    key(&mut app, KeyCode::Tab);
    type_text(&mut app, "short");
    assert!(matches!(
        key(&mut app, KeyCode::Enter),
        Some(Effect::SubmitLocalSignIn(LocalStep::PasswordChange { .. }))
    ));
    app.apply(AppEvent::LocalSignInReply(
        LocalOutcome::InvalidNewPassword {
            auth_session: Secret::from_text("session".into()),
            message: "Password must be at least 12 characters.".into(),
        },
    ));
    let state = login(&app);
    assert_eq!(
        state.error.as_deref(),
        Some("Password must be at least 12 characters.")
    );
    assert!(matches!(state.form, Some(LoginForm::NewPassword { .. })));
}

#[test]
fn an_expired_change_returns_to_the_sign_in_with_a_message() {
    let mut app = form_ready();
    app.apply(AppEvent::LocalSignInReply(
        LocalOutcome::PasswordChangeRequired {
            auth_session: Secret::from_text("session".into()),
        },
    ));
    app.apply(AppEvent::LocalSignInReply(LocalOutcome::Restart(
        "The sign-in took too long. Sign in again.".into(),
    )));
    let state = login(&app);
    assert!(matches!(state.form, Some(LoginForm::Credentials { .. })));
    assert_eq!(
        state.error.as_deref(),
        Some("The sign-in took too long. Sign in again.")
    );
}

#[test]
fn refused_credentials_and_rate_limits_are_shown_on_the_sign_in() {
    let mut app = form_ready();
    for message in [
        "Invalid credentials.",
        "Too many attempts. Try again in 30 seconds.",
    ] {
        app.apply(AppEvent::LocalSignInReply(LocalOutcome::Failed(
            message.into(),
        )));
        assert_eq!(login(&app).error.as_deref(), Some(message));
        assert!(!login(&app).submitting);
    }
}

#[test]
fn escape_while_waiting_cancels_the_sign_in() {
    let mut app = form_ready();
    type_text(&mut app, "a@corp.example");
    key(&mut app, KeyCode::Tab);
    type_text(&mut app, "pw");
    key(&mut app, KeyCode::Enter);
    assert!(matches!(
        key(&mut app, KeyCode::Esc),
        Some(Effect::CancelEnterpriseLogin)
    ));
    let state = login(&app);
    assert!(!state.submitting);
    assert_eq!(state.error.as_deref(), Some(SIGN_IN_CANCELLED));
    assert_eq!(state.remembered_email(), "a@corp.example");
}

#[test]
fn a_success_closes_the_form() {
    let mut app = form_ready();
    let tokens = UserTokens {
        access_token: "at".into(),
        refresh_token: None,
        id_token: None,
        expires_at_ms: u64::MAX,
        scope: None,
    };
    app.apply(AppEvent::AuthSucceeded(Box::new(tokens)));
    assert!(app.overlay.is_none());
    assert!(app.auth_state.is_authenticated());
}

#[test]
fn reauthentication_in_community_reopens_the_form_without_a_browser() {
    let mut app = AppState::new();
    app.auth_config = Some(*config(IdpType::Local));
    app.auth_state = AuthState::Authenticated;
    let effect = app.apply(AppEvent::ReauthRequired);
    assert!(effect.is_none());
    let state = login(&app);
    assert!(state.form.is_some());
    assert!(!state.submitting);
}
