use ratatui::crossterm::event::{KeyEvent, KeyEventState};

use super::*;

fn chord(code: KeyCode, modifiers: KeyModifiers) -> AppEvent {
    AppEvent::Input(Event::Key(KeyEvent {
        code,
        modifiers,
        kind: KeyEventKind::Press,
        state: KeyEventState::NONE,
    }))
}

fn composing(text: &str) -> AppState {
    let mut app = AppState::new();
    app.focus = Focus::Composer;
    for character in text.chars() {
        app.apply(chord(KeyCode::Char(character), KeyModifiers::NONE));
    }
    app
}

fn draft(app: &AppState) -> String {
    app.composer.lines().join("\n")
}

#[test]
fn alt_u_undoes_a_ctrl_u_line_deletion_and_alt_r_redoes_it() {
    let mut app = composing("hello world");
    app.apply(chord(KeyCode::Char('u'), KeyModifiers::CONTROL));
    assert_eq!(draft(&app), "");
    app.apply(chord(KeyCode::Char('u'), KeyModifiers::ALT));
    assert_eq!(draft(&app), "hello world");
    app.apply(chord(KeyCode::Char('r'), KeyModifiers::ALT));
    assert_eq!(draft(&app), "");
}

#[test]
fn ctrl_underscore_undoes_including_the_legacy_terminal_encoding() {
    for undo in [
        chord(KeyCode::Char('_'), KeyModifiers::CONTROL),
        chord(KeyCode::Char('7'), KeyModifiers::CONTROL),
    ] {
        let mut app = composing("draft text");
        app.apply(chord(KeyCode::Char('w'), KeyModifiers::CONTROL));
        assert_eq!(draft(&app), "draft ");
        app.apply(undo);
        assert_eq!(draft(&app), "draft text");
    }
}

#[test]
fn ctrl_minus_is_no_longer_an_undo_key() {
    let mut app = composing("draft text");
    app.apply(chord(KeyCode::Char('w'), KeyModifiers::CONTROL));
    app.apply(chord(KeyCode::Char('-'), KeyModifiers::CONTROL));
    assert_ne!(draft(&app), "draft text");
}

#[test]
fn ctrl_y_still_redoes_an_undone_edit() {
    let mut app = composing("keep");
    app.apply(chord(KeyCode::Char('u'), KeyModifiers::CONTROL));
    app.apply(chord(KeyCode::Char('u'), KeyModifiers::ALT));
    assert_eq!(draft(&app), "keep");
    app.apply(chord(KeyCode::Char('y'), KeyModifiers::CONTROL));
    assert_eq!(draft(&app), "");
}

#[test]
fn ctrl_z_suspends_only_on_unix_and_leaves_the_draft_alone() {
    let mut app = composing("draft");
    app.apply(chord(KeyCode::Char('z'), KeyModifiers::CONTROL));
    assert_eq!(app.should_suspend, cfg!(unix));
    assert_eq!(draft(&app), "draft");
}

#[test]
fn the_undo_keys_do_not_type_into_the_prompt() {
    let mut app = composing("abc");
    app.apply(chord(KeyCode::Char('u'), KeyModifiers::ALT));
    app.apply(chord(KeyCode::Char('r'), KeyModifiers::ALT));
    assert!(!draft(&app).contains('u'));
    assert!(!draft(&app).ends_with('r'));
}
