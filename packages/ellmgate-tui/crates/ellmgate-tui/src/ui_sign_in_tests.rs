use ellmgate_tui_core::enterprise::DeviceCodePrompt;
use ellmgate_tui_core::state::AuthState;
use ratatui::text::Line;
use ratatui::{Terminal, backend::TestBackend, buffer::Buffer};

use super::*;
use crate::dialog::{LoginState, Overlay};
use crate::state::{AppEvent, AppState};
use crate::theme::Theme;

const NOW_MS: u64 = 1_800_000_000_000;

fn prompt(complete: Option<&str>, expires_in_ms: u64) -> DeviceCodePrompt {
    DeviceCodePrompt {
        verification_uri: "https://login.example.com/device".to_string(),
        verification_uri_complete: complete.map(str::to_string),
        user_code: "WDJB-MJHT".to_string(),
        idp_host: "login.example.com".to_string(),
        expires_at_ms: NOW_MS + expires_in_ms,
        reason: "This is an SSH session, so a browser on this machine cannot be used.".to_string(),
    }
}

fn text(lines: &[Line<'_>]) -> String {
    lines
        .iter()
        .map(|line| {
            line.spans
                .iter()
                .map(|span| span.content.as_ref())
                .collect::<String>()
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn lines_for(code: &DeviceCodePrompt, now_ms: u64) -> String {
    text(&device_code_lines(code, now_ms, &Theme::default()))
}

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

fn signing_in_with(code: DeviceCodePrompt) -> AppState {
    let mut app = AppState::new();
    app.auth_state = AuthState::InitialAuthInProgress;
    app.overlay = Some(Overlay::Login(LoginState::browser()));
    app.apply(AppEvent::DeviceCodePrompt(code));
    app
}

fn live_prompt() -> DeviceCodePrompt {
    let mut code = prompt(None, 0);
    code.expires_at_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as u64)
        .unwrap_or_default()
        + 10 * 60 * 1000;
    code
}

#[test]
fn the_code_and_the_address_to_enter_it_are_both_shown() {
    let shown = lines_for(&prompt(None, 900_000), NOW_MS);
    assert!(shown.contains("WDJB-MJHT"), "{shown}");
    assert!(
        shown.contains("https://login.example.com/device"),
        "{shown}"
    );
}

#[test]
fn the_identity_provider_host_is_named_on_its_own_line() {
    let shown = lines_for(&prompt(None, 900_000), NOW_MS);
    let host_line = shown
        .lines()
        .find(|line| line.contains("login.example.com") && !line.contains("https://"))
        .unwrap_or_default();
    assert!(host_line.contains("Only enter it at"), "{shown}");
}

#[test]
fn the_screen_warns_against_codes_sent_by_someone_else() {
    let shown = lines_for(&prompt(None, 900_000), NOW_MS);
    assert!(
        shown.contains("Never enter a code that someone else sent you"),
        "{shown}"
    );
}

#[test]
fn the_reason_for_using_a_code_is_explained() {
    let shown = lines_for(&prompt(None, 900_000), NOW_MS);
    assert!(shown.contains("This is an SSH session"), "{shown}");
}

#[test]
fn the_countdown_shows_minutes_and_seconds() {
    assert!(lines_for(&prompt(None, 900_000), NOW_MS).contains("Code expires in 15:00"));
    assert!(lines_for(&prompt(None, 61_500), NOW_MS).contains("Code expires in 1:02"));
    assert!(lines_for(&prompt(None, 9_000), NOW_MS).contains("Code expires in 0:09"));
}

#[test]
fn an_expired_code_says_so_instead_of_counting() {
    let shown = lines_for(&prompt(None, 1_000), NOW_MS + 5_000);
    assert!(shown.contains("This code has expired"), "{shown}");
    assert!(!shown.contains("Code expires in"), "{shown}");
}

#[test]
fn the_complete_link_is_offered_only_as_a_copy_action() {
    let complete = "https://login.example.com/device?user_code=WDJB-MJHT";
    let shown = lines_for(&prompt(Some(complete), 900_000), NOW_MS);
    assert!(!shown.contains(complete), "{shown}");
    assert!(shown.contains("c copy link"), "{shown}");
    let plain = lines_for(&prompt(None, 900_000), NOW_MS);
    assert!(plain.contains("c copy address"), "{plain}");
}

#[test]
fn the_hint_offers_cancel_and_quit() {
    let shown = lines_for(&prompt(None, 900_000), NOW_MS);
    assert!(shown.contains("Esc cancel"), "{shown}");
    assert!(shown.contains("Ctrl-C quit"), "{shown}");
}

#[test]
fn the_full_sign_in_screen_renders_the_device_code() {
    let mut app = signing_in_with(live_prompt());
    let screen = screen_text(&render(&mut app, 100, 40));
    assert!(screen.contains("Sign in"), "{screen}");
    assert!(screen.contains("WDJB-MJHT"), "{screen}");
    assert!(
        screen.contains("https://login.example.com/device"),
        "{screen}"
    );
    assert!(screen.contains("Code expires in"), "{screen}");
    assert!(!screen.contains("We opened your browser"), "{screen}");
}

#[test]
fn the_code_stays_visible_on_a_narrow_terminal() {
    let mut app = signing_in_with(live_prompt());
    let screen = screen_text(&render(&mut app, 48, 40));
    assert!(screen.contains("WDJB-MJHT"), "{screen}");
    assert!(screen.contains("login.example.com"), "{screen}");
}

#[test]
fn the_browser_wait_offers_cancel() {
    let mut app = AppState::new();
    app.auth_state = AuthState::InitialAuthInProgress;
    app.overlay = Some(Overlay::Login(LoginState::browser()));
    app.apply(AppEvent::AuthUrl(
        "https://login.example.com/authorize".to_string(),
    ));
    let screen = screen_text(&render(&mut app, 100, 30));
    assert!(screen.contains("We opened your browser"), "{screen}");
    assert!(screen.contains("Esc cancel"), "{screen}");
}
