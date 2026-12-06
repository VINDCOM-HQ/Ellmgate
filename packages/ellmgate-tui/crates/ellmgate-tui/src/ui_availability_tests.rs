use ellmgate_client::{ExpiryReason, ModelSuggestion, TurnRefusal};
use ellmgate_tui_core::config::{AuthConfig, IdpType};
use ellmgate_tui_core::state::AuthState;
use ratatui::{Terminal, backend::TestBackend, buffer::Buffer};

use crate::state::{AppEvent, AppState};

fn render(app: &mut AppState, width: u16, height: u16) -> Buffer {
    let mut terminal = Terminal::new(TestBackend::new(width, height)).expect("terminal");
    terminal
        .draw(|frame| crate::ui::draw(frame, app))
        .expect("draw");
    terminal.backend().buffer().clone()
}

fn screen_text(buffer: &Buffer) -> String {
    let area = buffer.area;
    (0..area.height)
        .map(|row| {
            (0..area.width)
                .map(|column| buffer[(column, row)].symbol())
                .collect::<String>()
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn find(buffer: &Buffer, needle: &str) -> Option<(u16, u16)> {
    let area = buffer.area;
    let width = needle.chars().count() as u16;
    (0..area.height).find_map(|row| {
        (0..area.width.saturating_sub(width)).find_map(|column| {
            let text: String = (column..column + width)
                .map(|x| buffer[(x, row)].symbol())
                .collect();
            (text == needle).then_some((column, row))
        })
    })
}

fn no_models() -> AppState {
    let mut app = AppState::new();
    app.apply(AppEvent::Providers(ellmgate_client::testing::catalog(
        &[],
        &[],
    )));
    app
}

fn refused() -> AppState {
    let mut app = AppState::new();
    app.apply(AppEvent::Providers(
        ellmgate_client::testing::catalog_named(&[
            ("anthropic", "Anthropic", &["claude-a", "claude-b"]),
            ("openai", "OpenAI", &["gpt-a"]),
        ]),
    ));
    app.selected_model = Some((String::from("anthropic"), String::from("claude-b")));
    app.apply(AppEvent::ModelRefused(TurnRefusal::ModelNotAvailable {
        suggestions: vec![ModelSuggestion {
            provider_id: String::from("openai"),
            model_id: String::from("gpt-a"),
        }],
    }));
    app
}

fn expired(reason: ExpiryReason) -> AppState {
    let mut app = AppState::new();
    app.auth_config = Some(AuthConfig {
        admin_console_url: "https://console.example.com".into(),
        idp_type: IdpType::Oidc,
        client_id: "ellmgate-tui".into(),
        discovery_url: None,
        tenant_id: None,
        scopes: Vec::new(),
        redirect_uri: "http://127.0.0.1:19284/auth/callback".into(),
        token_exchange: None,
    });
    app.auth_state = AuthState::Authenticated;
    app.apply(AppEvent::RuntimeSessionExpired(reason));
    app
}

#[test]
fn the_no_model_screen_says_which_check_failed_and_what_to_do() {
    let mut app = no_models();
    let text = screen_text(&render(&mut app, 120, 36));
    assert!(text.contains("No model available"), "{text}");
    assert!(text.contains("NO MODEL"), "{text}");
    assert!(text.contains("administrator"), "{text}");
    assert!(text.contains("r check now"), "{text}");
}

#[test]
fn a_refused_model_lists_numbered_alternatives() {
    let mut app = refused();
    let text = screen_text(&render(&mut app, 120, 36));
    assert!(text.contains("Model not available"), "{text}");
    assert!(text.contains("anthropic/claude-b"), "{text}");
    assert!(text.contains("1  openai/gpt-a"), "{text}");
    assert!(text.contains("1-9 choose"), "{text}");
}

#[test]
fn the_status_pill_uses_the_semantic_error_and_warning_roles() {
    let mut blocked = no_models();
    let buffer = render(&mut blocked, 120, 36);
    let (column, row) = find(&buffer, "NO MODEL").expect("pill");
    assert_eq!(
        buffer[(column, row)].fg,
        blocked.theme.conn_err.fg.expect("error colour")
    );

    let mut warning = refused();
    let buffer = render(&mut warning, 120, 36);
    let (column, row) = find(&buffer, "NOT AVAILABLE TO YOU").expect("pill");
    assert_eq!(
        buffer[(column, row)].fg,
        warning.theme.conn_warn.fg.expect("warning colour")
    );
}

#[test]
fn a_dismissed_screen_is_not_drawn() {
    let mut app = no_models();
    if let Some(notice) = app.model_availability.as_mut() {
        notice.dismissed = true;
    }
    let text = screen_text(&render(&mut app, 120, 36));
    assert!(!text.contains("No model available"), "{text}");
}

#[test]
fn the_expiry_screen_explains_an_absolute_timeout_and_keeps_the_draft() {
    let mut app = expired(ExpiryReason::Absolute);
    let text = screen_text(&render(&mut app, 140, 40));
    assert!(text.contains("Session expired"), "{text}");
    assert!(text.contains("ABSOLUTE TIMEOUT"), "{text}");
    assert!(text.contains("maximum"), "{text}");
    assert!(text.contains("draft"), "{text}");
    assert!(text.contains("browser"), "{text}");
}

#[test]
fn the_expiry_screen_explains_an_idle_timeout_on_a_narrow_terminal() {
    let mut app = expired(ExpiryReason::Idle);
    let buffer = render(&mut app, 48, 30);
    let text = screen_text(&buffer);
    assert!(text.contains("IDLE TIMEOUT"), "{text}");
    assert!(text.contains("inactivity"), "{text}");
    let (column, row) = find(&buffer, "IDLE TIMEOUT").expect("pill");
    assert_eq!(
        buffer[(column, row)].fg,
        app.theme.conn_warn.fg.expect("warning colour")
    );
}

#[test]
fn a_first_sign_in_shows_no_expiry_explanation() {
    let mut app = AppState::new();
    app.apply(AppEvent::AuthConfigResolved(Some(Box::new(AuthConfig {
        admin_console_url: "https://console.example.com".into(),
        idp_type: IdpType::Oidc,
        client_id: "ellmgate-tui".into(),
        discovery_url: None,
        tenant_id: None,
        scopes: Vec::new(),
        redirect_uri: "http://127.0.0.1:19284/auth/callback".into(),
        token_exchange: None,
    }))));
    let text = screen_text(&render(&mut app, 120, 36));
    assert!(text.contains("Sign in"), "{text}");
    assert!(!text.contains("Session expired"), "{text}");
}
