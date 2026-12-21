use super::*;

fn config(idp_type: IdpType) -> Box<AuthConfig> {
    Box::new(AuthConfig {
        admin_console_url: "https://console.example.com".into(),
        idp_type,
        client_id: "ellmgate-tui".into(),
        discovery_url: None,
        tenant_id: None,
        scopes: Vec::new(),
        redirect_uri: "http://127.0.0.1:19284/auth/callback".into(),
        token_exchange: None,
    })
}

fn launched(idp_type: IdpType) -> (AppState, Option<Effect>) {
    let mut app = AppState::new();
    app.apply(AppEvent::BootAuth);
    let effect = app.apply(AppEvent::AuthConfigResolved(Some(config(idp_type))));
    (app, effect)
}

fn login(app: &AppState) -> &LoginState {
    match app.overlay.as_ref() {
        Some(Overlay::Login(state)) => state,
        _ => panic!("the sign-in screen is not open"),
    }
}

#[test]
fn a_community_launch_always_shows_the_sign_in_screen() {
    let (app, effect) = launched(IdpType::Local);
    assert!(effect.is_none(), "nothing is resumed in the background");
    let state = login(&app);
    assert!(state.form.is_some());
    assert!(!state.submitting);
    assert!(app.auth_state.blocks_ui());
    assert!(!app.auth_state.is_authenticated());
}

#[test]
fn an_enterprise_launch_always_starts_an_interactive_sign_in() {
    let (app, effect) = launched(IdpType::Oidc);
    assert!(matches!(effect, Some(Effect::StartEnterpriseLogin)));
    assert!(login(&app).form.is_none());
    assert!(!app.auth_state.is_authenticated());
}

#[test]
fn a_second_instance_prompts_like_the_first() {
    let (mut first, _) = launched(IdpType::Local);
    first.apply(AppEvent::AuthSucceeded(Box::new(UserTokens {
        access_token: "at".into(),
        refresh_token: Some("rt".into()),
        id_token: None,
        expires_at_ms: u64::MAX,
        scope: None,
    })));
    assert!(first.auth_state.is_authenticated());
    let (second, effect) = launched(IdpType::Local);
    assert!(effect.is_none());
    assert!(login(&second).form.is_some());
    assert!(!second.auth_state.is_authenticated());
}

#[test]
fn an_engine_that_is_already_signed_in_never_authenticates_a_new_launch() {
    let (app, effect) = launched(IdpType::Oidc);
    assert!(!matches!(effect, Some(Effect::ProvisionConfig)));
    assert!(!app.auth_state.is_authenticated());
}

#[test]
fn only_a_signed_in_launch_refreshes_its_tokens() {
    let (mut app, _) = launched(IdpType::Oidc);
    assert!(app.apply(AppEvent::RefreshTick).is_none());
    app.apply(AppEvent::AuthSucceeded(Box::new(UserTokens {
        access_token: "at".into(),
        refresh_token: Some("rt".into()),
        id_token: None,
        expires_at_ms: u64::MAX,
        scope: None,
    })));
    assert!(matches!(
        app.apply(AppEvent::RefreshTick),
        Some(Effect::RefreshTokens)
    ));
}

#[test]
fn signing_out_drops_the_session_and_shows_the_sign_in_screen() {
    let (mut app, _) = launched(IdpType::Local);
    app.apply(AppEvent::AuthSucceeded(Box::new(UserTokens {
        access_token: "at".into(),
        refresh_token: Some("rt".into()),
        id_token: None,
        expires_at_ms: u64::MAX,
        scope: None,
    })));
    let effect = app.sign_out_user();
    assert!(matches!(effect, Some(Effect::SignOutUser)));
    assert!(!app.auth_state.is_authenticated());
    assert!(login(&app).form.is_some());
}
