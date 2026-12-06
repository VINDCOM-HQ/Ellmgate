use ellmgate_client::ExpiryReason;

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

fn attached(idp_type: IdpType) -> (AppState, Option<Effect>) {
    let mut app = AppState::new();
    app.engine_reuse_allowed = true;
    app.apply(AppEvent::BootAuth);
    let effect = app.apply(AppEvent::AuthConfigResolved(Some(config(idp_type))));
    (app, effect)
}

fn reused() -> AppState {
    let (mut app, _) = attached(IdpType::Oidc);
    app.apply(AppEvent::EngineSessionProbed { signed_in: true });
    app
}

#[test]
fn an_attached_engine_is_asked_before_any_sign_in_prompt() {
    let (app, effect) = attached(IdpType::Oidc);
    assert!(matches!(effect, Some(Effect::ProbeEngineSession)));
    assert_eq!(app.engine_sign_in, EngineSignIn::Probing);
    assert!(app.overlay.is_none(), "no sign-in prompt while asking");
    assert!(app.auth_state.blocks_ui());
}

#[test]
fn a_signed_in_engine_is_reused_without_prompting() {
    let (mut app, _) = attached(IdpType::Oidc);
    let effect = app.apply(AppEvent::EngineSessionProbed { signed_in: true });
    assert!(matches!(effect, Some(Effect::ProvisionConfig)));
    assert_eq!(app.engine_sign_in, EngineSignIn::Reused);
    assert!(app.auth_state.is_authenticated());
    assert!(app.overlay.is_none());
    assert!(
        app.sensitive_scope.is_none(),
        "no identity is derived without tokens"
    );
}

#[test]
fn a_community_deployment_reuses_the_engine_the_same_way() {
    let (mut app, effect) = attached(IdpType::Local);
    assert!(matches!(effect, Some(Effect::ProbeEngineSession)));
    app.apply(AppEvent::EngineSessionProbed { signed_in: true });
    assert!(app.auth_state.is_authenticated());
    assert!(app.overlay.is_none());
}

#[test]
fn a_signed_out_engine_falls_back_to_the_normal_enterprise_sign_in() {
    let (mut app, _) = attached(IdpType::Oidc);
    let effect = app.apply(AppEvent::EngineSessionProbed { signed_in: false });
    assert!(matches!(effect, Some(Effect::StartEnterpriseLogin)));
    assert_eq!(app.engine_sign_in, EngineSignIn::Own);
    assert!(matches!(app.overlay, Some(Overlay::Login(_))));
}

#[test]
fn a_signed_out_engine_falls_back_to_the_local_issuer_in_app_sign_in() {
    let (mut app, _) = attached(IdpType::Local);
    let effect = app.apply(AppEvent::EngineSessionProbed { signed_in: false });
    assert!(matches!(effect, Some(Effect::ResumeLocalSignIn)));
    assert_eq!(app.auth_state, AuthState::InitialAuthInProgress);
    assert!(matches!(app.overlay, Some(Overlay::Login(_))));
}

#[test]
fn without_an_explicit_trusted_attach_the_engine_is_never_asked() {
    let mut app = AppState::new();
    app.apply(AppEvent::BootAuth);
    let effect = app.apply(AppEvent::AuthConfigResolved(Some(config(IdpType::Oidc))));
    assert!(matches!(effect, Some(Effect::StartEnterpriseLogin)));
    assert_eq!(app.engine_sign_in, EngineSignIn::Own);
}

#[test]
fn an_unsolicited_signed_in_answer_never_authenticates() {
    let mut app = AppState::new();
    app.engine_reuse_allowed = true;
    app.auth_config = Some(*config(IdpType::Oidc));
    app.auth_state = AuthState::InitialAuthInProgress;
    assert!(
        app.apply(AppEvent::EngineSessionProbed { signed_in: true })
            .is_none()
    );
    assert!(app.auth_state.blocks_ui());
    assert_eq!(app.engine_sign_in, EngineSignIn::Own);
}

#[test]
fn a_reused_session_checks_the_engine_instead_of_refreshing_tokens() {
    let mut app = reused();
    assert!(matches!(
        app.apply(AppEvent::RefreshTick),
        Some(Effect::ProbeEngineSession)
    ));
    assert!(
        app.apply(AppEvent::EngineSessionProbed { signed_in: true })
            .is_none()
    );
    assert!(app.auth_state.is_authenticated());
}

#[test]
fn a_reused_session_fails_closed_when_the_engine_is_signed_out() {
    let mut app = reused();
    app.set_composer_text("unsent");
    let effect = app.apply(AppEvent::EngineSessionProbed { signed_in: false });
    assert!(matches!(
        effect,
        Some(Effect::ForgetStoredSignIn { then_login: true })
    ));
    assert!(app.auth_state.blocks_ui());
    assert_eq!(app.engine_sign_in, EngineSignIn::Own);
    assert!(app.session_expiry_view().is_some());
    assert_eq!(app.composer.lines().join(""), "unsent");
}

#[test]
fn a_reused_session_fails_closed_when_the_engine_session_expires() {
    let mut app = reused();
    app.apply(AppEvent::RuntimeSessionExpired(ExpiryReason::Absolute));
    assert!(app.auth_state.blocks_ui());
    assert_eq!(app.engine_sign_in, EngineSignIn::Own);
    assert_eq!(
        app.session_expiry_view().map(|view| view.reason_label),
        Some(ABSOLUTE_TIMEOUT_LABEL)
    );
    assert!(!matches!(
        app.apply(AppEvent::RefreshTick),
        Some(Effect::ProbeEngineSession)
    ));
}

fn session_only(idp_type: IdpType) -> (AppState, Option<Effect>) {
    let mut app = AppState::new();
    app.engine_reuse_allowed = true;
    app.engine_session_only = true;
    app.apply(AppEvent::BootAuth);
    let effect = app.apply(AppEvent::AuthConfigResolved(Some(config(idp_type))));
    (app, effect)
}

fn session_only_reused() -> AppState {
    let (mut app, _) = session_only(IdpType::Oidc);
    app.apply(AppEvent::EngineSessionProbed { signed_in: true });
    app
}

fn assert_stopped_without_sign_in(app: &AppState, effect: Option<Effect>) {
    assert!(effect.is_none(), "no sign-in or bearer effect may run");
    assert!(!matches!(app.overlay, Some(Overlay::Login(_))));
    assert!(app.auth_state.blocks_ui());
    assert_eq!(app.fatal.as_deref(), Some(ATTACHED_ENGINE_SIGN_IN_MESSAGE));
    assert_ne!(app.engine_sign_in, EngineSignIn::Reused);
}

#[test]
fn a_session_only_attach_reuses_a_signed_in_engine() {
    let (mut app, effect) = session_only(IdpType::Oidc);
    assert!(matches!(effect, Some(Effect::ProbeEngineSession)));
    let effect = app.apply(AppEvent::EngineSessionProbed { signed_in: true });
    assert!(matches!(effect, Some(Effect::ProvisionConfig)));
    assert_eq!(app.engine_sign_in, EngineSignIn::Reused);
}

#[test]
fn a_session_only_attach_never_signs_in_to_a_signed_out_engine() {
    for idp_type in [IdpType::Oidc, IdpType::Local] {
        let (mut app, _) = session_only(idp_type);
        let effect = app.apply(AppEvent::EngineSessionProbed { signed_in: false });
        assert_stopped_without_sign_in(&app, effect);
    }
}

#[test]
fn a_session_only_attach_stops_when_the_engine_signs_out() {
    let mut app = session_only_reused();
    let effect = app.apply(AppEvent::EngineSessionProbed { signed_in: false });
    assert_stopped_without_sign_in(&app, effect);
}

#[test]
fn a_session_only_attach_stops_when_the_engine_session_expires() {
    let mut app = session_only_reused();
    let effect = app.apply(AppEvent::RuntimeSessionExpired(ExpiryReason::Absolute));
    assert_stopped_without_sign_in(&app, effect);
    let mut app = session_only_reused();
    let effect = app.apply(AppEvent::RuntimeReauthenticationRequired);
    assert_stopped_without_sign_in(&app, effect);
}

#[test]
fn a_session_only_attach_never_reaches_the_sign_in_flows() {
    let mut app = session_only_reused();
    let effect = app.apply(AppEvent::ReauthRequired);
    assert_stopped_without_sign_in(&app, effect);
    let mut app = session_only_reused();
    let effect = app.apply(AppEvent::ConfigProvisioned(
        ellmgate_client::ProvisionOutcome::Failed {
            reason: String::from("session_expired"),
            message: String::from("session expired"),
        },
    ));
    assert_stopped_without_sign_in(&app, effect);
}

#[test]
fn a_session_only_attach_never_signs_the_engine_out() {
    let mut app = session_only_reused();
    let effect = app.sign_out_user();
    let effect = app.keep_engine_session_only(effect);
    assert_stopped_without_sign_in(&app, effect);
}

#[test]
fn sign_in_effects_are_recognised() {
    assert!(signs_in(&Effect::StartEnterpriseLogin));
    assert!(signs_in(&Effect::RefreshTokens));
    assert!(signs_in(&Effect::SignOutUser));
    assert!(signs_in(&Effect::ForgetStoredSignIn { then_login: false }));
    assert!(!signs_in(&Effect::ProbeEngineSession));
    assert!(!signs_in(&Effect::ProvisionConfig));
}
