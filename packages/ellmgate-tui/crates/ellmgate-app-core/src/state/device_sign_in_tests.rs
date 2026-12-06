use ellmgate_tui_core::enterprise::DeviceCodePrompt;
use ratatui::crossterm::event::{KeyEvent, KeyModifiers};

use super::*;

fn prompt(complete: Option<&str>) -> DeviceCodePrompt {
    DeviceCodePrompt {
        verification_uri: "https://login.example.com/device".to_string(),
        verification_uri_complete: complete.map(str::to_string),
        user_code: "WDJB-MJHT".to_string(),
        idp_host: "login.example.com".to_string(),
        expires_at_ms: u64::MAX,
        reason: "This is an SSH session, so a browser on this machine cannot be used.".to_string(),
    }
}

fn waiting() -> AppState {
    let mut app = AppState::new();
    app.auth_state = AuthState::InitialAuthInProgress;
    app.overlay = Some(Overlay::Login(LoginState::browser()));
    app
}

fn press(app: &mut AppState, code: KeyCode) -> Option<Effect> {
    app.on_input(Event::Key(KeyEvent::new(code, KeyModifiers::empty())))
}

fn login(app: &AppState) -> &LoginState {
    match app.overlay.as_ref() {
        Some(Overlay::Login(state)) => state,
        _ => panic!("expected the sign-in overlay"),
    }
}

#[test]
fn a_device_code_is_shown_while_sign_in_is_in_flight() {
    let mut app = waiting();
    app.apply(AppEvent::DeviceCodePrompt(prompt(None)));
    let state = login(&app);
    assert_eq!(state.device_code, Some(prompt(None)));
    assert!(state.auth_url.is_none());
    assert!(state.submitting);
    assert!(state.error.is_none());
}

#[test]
fn a_device_code_replaces_a_browser_link_that_could_not_be_opened() {
    let mut app = waiting();
    app.apply(AppEvent::AuthUrl(
        "https://login.example.com/authorize".to_string(),
    ));
    app.apply(AppEvent::DeviceCodePrompt(prompt(None)));
    assert!(login(&app).auth_url.is_none());
    assert!(login(&app).device_code.is_some());
}

#[test]
fn a_late_prompt_after_cancelling_is_ignored() {
    let mut app = waiting();
    press(&mut app, KeyCode::Esc);
    app.apply(AppEvent::DeviceCodePrompt(prompt(None)));
    app.apply(AppEvent::AuthUrl(
        "https://login.example.com/authorize".to_string(),
    ));
    let state = login(&app);
    assert!(state.device_code.is_none());
    assert!(state.auth_url.is_none());
    assert!(!state.submitting);
}

#[test]
fn escape_cancels_a_sign_in_in_flight() {
    let mut app = waiting();
    app.apply(AppEvent::DeviceCodePrompt(prompt(None)));
    let effect = press(&mut app, KeyCode::Esc);
    assert!(matches!(effect, Some(Effect::CancelEnterpriseLogin)));
    let state = login(&app);
    assert!(!state.submitting);
    assert!(state.device_code.is_none());
    assert_eq!(state.error.as_deref(), Some(SIGN_IN_CANCELLED));
}

#[test]
fn a_cancelled_sign_in_can_be_started_again() {
    let mut app = waiting();
    press(&mut app, KeyCode::Esc);
    let effect = press(&mut app, KeyCode::Char('r'));
    assert!(matches!(effect, Some(Effect::StartEnterpriseLogin)));
    let state = login(&app);
    assert!(state.submitting);
    assert!(state.error.is_none());
}

#[test]
fn escape_does_nothing_once_sign_in_has_stopped() {
    let mut app = waiting();
    app.apply(AppEvent::AuthFailed("boom".to_string()));
    assert!(press(&mut app, KeyCode::Esc).is_none());
    assert_eq!(login(&app).error.as_deref(), Some("boom"));
}

#[test]
fn c_copies_the_complete_link_when_the_provider_sent_one() {
    let mut app = waiting();
    app.apply(AppEvent::DeviceCodePrompt(prompt(Some(
        "https://login.example.com/device?user_code=WDJB-MJHT",
    ))));
    let effect = press(&mut app, KeyCode::Char('c'));
    assert!(matches!(
        effect,
        Some(Effect::CopyToClipboard { text }) if text == "https://login.example.com/device?user_code=WDJB-MJHT"
    ));
}

#[test]
fn c_copies_the_verification_address_otherwise() {
    let mut app = waiting();
    app.apply(AppEvent::DeviceCodePrompt(prompt(None)));
    let effect = press(&mut app, KeyCode::Char('c'));
    assert!(matches!(
        effect,
        Some(Effect::CopyToClipboard { text }) if text == "https://login.example.com/device"
    ));
}

#[test]
fn c_does_nothing_without_a_device_code() {
    let mut app = waiting();
    assert!(press(&mut app, KeyCode::Char('c')).is_none());
}

#[test]
fn a_failure_clears_the_device_code() {
    let mut app = waiting();
    app.apply(AppEvent::DeviceCodePrompt(prompt(None)));
    app.apply(AppEvent::AuthFailed("The sign-in code expired".to_string()));
    let state = login(&app);
    assert!(state.device_code.is_none());
    assert_eq!(state.error.as_deref(), Some("The sign-in code expired"));
}

#[test]
fn retrying_clears_the_previous_device_code() {
    let mut app = waiting();
    app.apply(AppEvent::DeviceCodePrompt(prompt(None)));
    app.apply(AppEvent::AuthFailed("expired".to_string()));
    press(&mut app, KeyCode::Enter);
    assert!(login(&app).device_code.is_none());
}
