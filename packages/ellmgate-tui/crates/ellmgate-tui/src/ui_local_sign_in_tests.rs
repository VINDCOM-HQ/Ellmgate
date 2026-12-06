use ratatui::text::Line;
use ratatui::{Terminal, backend::TestBackend};

use super::*;
use crate::dialog::Overlay;
use crate::state::AppState;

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

fn screen(app: &mut AppState) -> String {
    let mut terminal = Terminal::new(TestBackend::new(100, 30)).expect("terminal");
    terminal
        .draw(|frame| crate::ui::draw(frame, app))
        .expect("draw");
    let buffer = terminal.backend().buffer().clone();
    (0..buffer.area.height)
        .map(|row| {
            (0..buffer.area.width)
                .map(|column| buffer[(column, row)].symbol())
                .collect::<String>()
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn credentials(email: &str, password: &str) -> LoginForm {
    LoginForm::Credentials {
        email: email.to_string(),
        password: Secret::from_text(password.to_string()),
        focus: CredentialField::Password,
    }
}

#[test]
fn the_password_is_masked_and_never_drawn() {
    let state = LoginState::password(String::new());
    let form = credentials("member@corp.example", "hunter2-secret");
    let shown = text(&password_form_lines(&state, &form, &Theme::default(), '*'));
    assert!(shown.contains("member@corp.example"));
    assert!(!shown.contains("hunter2"));
    assert!(shown.contains(&"\u{2022}".repeat(14)));
}

#[test]
fn the_mask_does_not_reveal_a_long_password_length() {
    assert_eq!(
        masked(&Secret::from_text("x".repeat(200))).chars().count(),
        MAX_MASK_CHARS
    );
}

#[test]
fn the_change_screen_explains_the_temporary_password_and_masks_both_fields() {
    let state = LoginState::password(String::new());
    let form = LoginForm::NewPassword {
        email: String::from("member@corp.example"),
        auth_session: Secret::from_text(String::from("session-handle")),
        new_password: Secret::from_text(String::from("new-secret")),
        confirm: Secret::from_text(String::from("new-secret")),
        focus: NewPasswordField::Confirm,
    };
    let shown = text(&password_form_lines(&state, &form, &Theme::default(), '*'));
    assert!(shown.contains(CHANGE_PASSWORD_NOTICE));
    assert!(!shown.contains("new-secret"));
    assert!(!shown.contains("session-handle"));
    assert!(shown.contains("Esc back"));
}

#[test]
fn a_submitted_form_shows_progress_and_an_error_is_shown_after() {
    let mut state = LoginState::password(String::from("a@corp.example"));
    state.submitting = true;
    let form = credentials("a@corp.example", "");
    let waiting = text(&password_form_lines(&state, &form, &Theme::default(), '*'));
    assert!(waiting.contains("Signing in"));
    state.submitting = false;
    state.error = Some(String::from("Invalid credentials."));
    let refused = text(&password_form_lines(&state, &form, &Theme::default(), '*'));
    assert!(refused.contains("Invalid credentials."));
    assert!(!refused.contains("Signing in"));
}

#[test]
fn the_community_sign_in_screen_never_mentions_a_browser() {
    let mut app = AppState::new();
    let mut state = LoginState::password(String::new());
    state.form = Some(credentials("member@corp.example", "secret-value"));
    app.overlay = Some(Overlay::Login(state));
    let drawn = screen(&mut app);
    assert!(drawn.contains("Sign in with your Ellmgate email and password."));
    assert!(!drawn.to_lowercase().contains("browser"));
    assert!(!drawn.contains("secret-value"));
}
