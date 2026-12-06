use super::*;

#[test]
fn stale_auth_failure_after_success_is_ignored() {
    let mut app = community_app();
    app.apply(AppEvent::AuthSucceeded(Box::new(UserTokens {
        access_token: "a".into(),
        refresh_token: None,
        id_token: None,
        expires_at_ms: 0,
        scope: None,
    })));
    assert_eq!(app.auth_state, AuthState::Authenticated);
    app.apply(AppEvent::AuthFailed("late failure".into()));
    assert_eq!(app.auth_state, AuthState::Authenticated);
    assert!(app.overlay.is_none());
}

#[test]
fn reauth_defers_while_another_overlay_is_open() {
    let mut app = AppState::new();
    app.auth_config = Some(community_config());
    app.overlay = Some(Overlay::Help);
    app.apply(AppEvent::ReauthRequired);
    assert!(app.reauth_pending);
    assert!(matches!(app.overlay, Some(Overlay::Help)));
    app.overlay = None;
    app.apply(AppEvent::Tick);
    assert!(matches!(app.overlay, Some(Overlay::Login(_))));
    assert!(!app.reauth_pending);
}

#[test]
fn blocked_auth_state_does_not_drain_queue() {
    let mut app = community_app();
    app.message_queue.push("queued".into());
    app.sessions = vec![session("s1")];
    assert!(app.drain_queue(None).is_none());
    assert_eq!(app.message_queue.len(), 1);
}

#[test]
fn auth_success_closes_login_overlay() {
    let mut app = community_app();
    app.apply(AppEvent::AuthSucceeded(Box::new(UserTokens {
        access_token: "a".into(),
        refresh_token: None,
        id_token: None,
        expires_at_ms: 0,
        scope: None,
    })));
    assert_eq!(app.auth_state, AuthState::Authenticated);
    assert!(app.overlay.is_none());
}
