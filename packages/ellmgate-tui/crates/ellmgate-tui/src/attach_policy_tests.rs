use ellmgate_tui_core::config::{AuthConfig, IdpType};

use super::{attach_permitted, trusted_local_attach};
use crate::state::{AppEvent, AppState, Effect};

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
    app.attach_mode = true;
    app.apply(AppEvent::BootAuth);
    let effect = app.apply(AppEvent::AuthConfigResolved(Some(config(idp_type))));
    (app, effect)
}

#[test]
fn an_attached_terminal_signs_in_itself_with_an_external_provider() {
    let (app, effect) = attached(IdpType::Oidc);
    assert!(matches!(effect, Some(Effect::StartEnterpriseLogin)));
    assert!(!app.auth_state.is_authenticated());
}

#[test]
fn an_attached_terminal_asks_for_the_password_on_a_community_deployment() {
    let (app, effect) = attached(IdpType::Local);
    assert!(effect.is_none());
    assert!(matches!(
        app.overlay,
        Some(crate::dialog::Overlay::Login(ref state)) if state.form.is_some()
    ));
    assert!(!app.auth_state.is_authenticated());
}

#[test]
fn a_trusted_attach_is_explicit_and_over_a_local_transport() {
    assert!(trusted_local_attach(Some("http://127.0.0.1:4096"), true));
    assert!(trusted_local_attach(Some("http://localhost:4096/"), true));
    assert!(trusted_local_attach(Some("http://[::1]:4096"), true));
    assert_eq!(
        trusted_local_attach(Some("unix:/run/user/1000/ellmgate/engine.sock"), false),
        cfg!(unix)
    );
    assert!(
        !trusted_local_attach(None, true),
        "ELLMGATE_URL alone is not explicit"
    );
    assert!(!trusted_local_attach(Some("http://127.0.0.1:4096"), false));
    assert!(!trusted_local_attach(
        Some("http://engine.example.com:4096"),
        true
    ));
    assert!(!trusted_local_attach(Some("https://127.0.0.1:4096"), true));
    assert!(!trusted_local_attach(
        Some("http://127.0.0.1@evil.example.com"),
        true
    ));
    assert!(!trusted_local_attach(
        Some("http://127.0.0.1.evil.example.com"),
        true
    ));
    assert!(!trusted_local_attach(Some("http://10.0.0.5:4096"), true));
}

#[test]
fn a_managed_build_refuses_an_attach_it_cannot_trust() {
    let refused = attach_permitted(true, true, false).expect_err("untrusted attach");
    let message = refused.to_string();
    assert!(message.contains("unix:"), "{message}");
    assert!(message.contains("loopback"), "{message}");
    assert!(attach_permitted(true, true, true).is_ok());
    assert!(attach_permitted(true, false, false).is_ok());
}

#[test]
fn a_debug_build_keeps_attaching_to_any_engine() {
    assert!(attach_permitted(false, true, false).is_ok());
}

#[test]
fn the_release_policy_follows_the_build() {
    assert_eq!(super::release_build(), !cfg!(debug_assertions));
}
