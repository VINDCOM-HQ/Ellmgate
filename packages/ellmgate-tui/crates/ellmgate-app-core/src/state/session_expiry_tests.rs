use ellmgate_client::ExpiryReason;

use super::*;

fn config(idp_type: IdpType) -> AuthConfig {
    AuthConfig {
        admin_console_url: "https://console.example.com".into(),
        idp_type,
        client_id: "ellmgate-tui".into(),
        discovery_url: None,
        tenant_id: None,
        scopes: Vec::new(),
        redirect_uri: "http://127.0.0.1:19284/auth/callback".into(),
        token_exchange: None,
    }
}

fn signed_in(idp_type: IdpType) -> AppState {
    let mut app = AppState::new();
    app.auth_config = Some(config(idp_type));
    app.auth_state = AuthState::Authenticated;
    app
}

fn tokens() -> Box<UserTokens> {
    Box::new(UserTokens {
        access_token: String::from("a"),
        refresh_token: None,
        id_token: Some(String::from("i")),
        expires_at_ms: u64::MAX,
        scope: None,
    })
}

fn toast_text(app: &AppState) -> String {
    app.toast
        .as_ref()
        .map(|toast| toast.text.clone())
        .unwrap_or_default()
}

#[test]
fn an_idle_expiry_explains_the_idle_timeout_and_starts_the_sign_in() {
    let mut app = signed_in(IdpType::Oidc);
    let effect = app.apply(AppEvent::RuntimeSessionExpired(ExpiryReason::Idle));
    assert!(matches!(
        effect,
        Some(Effect::ForgetStoredSignIn { then_login: true })
    ));
    assert!(app.auth_state.blocks_ui());
    let view = app.session_expiry_view().expect("expiry screen");
    assert_eq!(view.reason_label, IDLE_TIMEOUT_LABEL);
    assert!(
        view.explanation.contains("inactivity"),
        "{}",
        view.explanation
    );
    assert!(view.kept.contains("draft"), "{}", view.kept);
}

#[test]
fn an_absolute_expiry_explains_the_maximum_session_length() {
    let mut app = signed_in(IdpType::Oidc);
    app.apply(AppEvent::RuntimeSessionExpired(ExpiryReason::Absolute));
    let view = app.session_expiry_view().expect("expiry screen");
    assert_eq!(view.reason_label, ABSOLUTE_TIMEOUT_LABEL);
    assert!(
        view.explanation.contains("maximum length"),
        "{}",
        view.explanation
    );
    assert!(
        view.explanation.contains("even while"),
        "{}",
        view.explanation
    );
}

#[test]
fn a_reauthentication_refusal_asks_for_a_fresh_interactive_sign_in() {
    let mut app = signed_in(IdpType::Oidc);
    app.apply(AppEvent::RuntimeSessionExpired(
        ExpiryReason::InteractiveSignInRequired,
    ));
    let view = app.session_expiry_view().expect("expiry screen");
    assert_eq!(view.reason_label, FRESH_SIGN_IN_LABEL);
    assert!(app.fresh_sign_in_required);
}

#[test]
fn an_unknown_reason_is_explained_without_guessing() {
    let mut app = signed_in(IdpType::Oidc);
    app.apply(AppEvent::RuntimeSessionExpired(ExpiryReason::Unknown));
    let view = app.session_expiry_view().expect("expiry screen");
    assert_eq!(view.reason_label, SESSION_ENDED_LABEL);
    assert!(!view.explanation.contains("inactivity"));
    assert!(!view.explanation.contains("maximum length"));
}

#[test]
fn the_first_reason_is_kept_when_the_expiry_is_reported_twice() {
    let mut app = signed_in(IdpType::Oidc);
    app.apply(AppEvent::RuntimeSessionExpired(ExpiryReason::Absolute));
    app.apply(AppEvent::RuntimeSessionExpired(ExpiryReason::Unknown));
    assert_eq!(
        app.session_expiry_view().map(|view| view.reason_label),
        Some(ABSOLUTE_TIMEOUT_LABEL)
    );
}

#[test]
fn a_local_issuer_user_sees_the_same_explanation() {
    let mut app = signed_in(IdpType::Local);
    app.apply(AppEvent::RuntimeSessionExpired(ExpiryReason::Idle));
    assert!(matches!(app.auth_state, AuthState::ReauthInProgress { .. }));
    assert_eq!(
        app.session_expiry_view().map(|view| view.reason_label),
        Some(IDLE_TIMEOUT_LABEL)
    );
}

#[test]
fn the_draft_session_and_model_survive_expiry_and_sign_in() {
    let mut app = signed_in(IdpType::Oidc);
    app.transcript = Some(crate::transcript::Transcript::new(
        String::from("ses_1"),
        Vec::new(),
    ));
    app.selected_model = Some((String::from("anthropic"), String::from("claude-a")));
    app.set_composer_text("half-written thought");
    app.apply(AppEvent::RuntimeSessionExpired(ExpiryReason::Idle));
    app.apply(AppEvent::AuthSucceeded(tokens()));
    assert!(app.session_expiry_view().is_none());
    assert_eq!(app.current_session_id().as_deref(), Some("ses_1"));
    assert_eq!(app.composer.lines().join(""), "half-written thought");
    assert_eq!(
        app.selected_model,
        Some((String::from("anthropic"), String::from("claude-a")))
    );
    assert_eq!(toast_text(&app), SIGNED_IN_AGAIN_NOTICE);
}

#[test]
fn a_send_refused_by_the_expiry_returns_the_draft_without_blaming_the_connection() {
    let mut app = signed_in(IdpType::Oidc);
    app.transcript = Some(crate::transcript::Transcript::new(
        String::from("ses_1"),
        Vec::new(),
    ));
    app.apply(AppEvent::RuntimeSessionExpired(ExpiryReason::Absolute));
    app.apply(AppEvent::PromptSendFailed(
        String::from("ses_1"),
        String::from("please refactor"),
    ));
    assert_eq!(app.composer.lines().join(""), "please refactor");
    assert_eq!(toast_text(&app), SEND_HELD_NOTICE);
}

#[test]
fn signing_out_forgets_the_expiry_notice() {
    let mut app = signed_in(IdpType::Oidc);
    app.apply(AppEvent::RuntimeSessionExpired(ExpiryReason::Idle));
    app.auth_state = AuthState::Authenticated;
    app.sign_out_user();
    assert!(app.session_expiry_view().is_none());
}
