use ratatui::crossterm::event::KeyEvent;

use super::*;

fn press(code: KeyCode, modifiers: KeyModifiers) -> AppEvent {
    AppEvent::Input(Event::Key(KeyEvent::new(code, modifiers)))
}

fn key(code: KeyCode) -> AppEvent {
    press(code, KeyModifiers::NONE)
}

fn ctrl(letter: char) -> AppEvent {
    press(KeyCode::Char(letter), KeyModifiers::CONTROL)
}

fn session(id: &str) -> AgentSession {
    crate::test_support::session(id)
}

fn composing(text: &str) -> AppState {
    let mut app = AppState::new();
    app.apply(AppEvent::Sessions(vec![session("ses_1")]));
    app.selected = 0;
    app.apply(key(KeyCode::Enter));
    app.apply(AppEvent::TranscriptLoaded("ses_1".into(), Vec::new()));
    app.focus = Focus::Composer;
    for character in text.chars() {
        app.apply(key(KeyCode::Char(character)));
    }
    app
}

fn busy(app: &mut AppState) {
    app.busy.insert(String::from("ses_1"));
}

fn draft(app: &AppState) -> String {
    app.composer.lines().join("\n")
}

fn toast(app: &AppState) -> String {
    app.toast
        .as_ref()
        .map(|toast| toast.text.clone())
        .unwrap_or_default()
}

#[test]
fn esc_interrupts_a_running_turn_and_keeps_the_prompt() {
    let mut app = composing("next idea");
    busy(&mut app);
    let effect = app.apply(key(KeyCode::Esc));
    assert!(matches!(effect, Some(Effect::AbortSession { session_id }) if session_id == "ses_1"));
    assert_eq!(draft(&app), "next idea");
}

#[test]
fn esc_twice_on_an_empty_idle_prompt_opens_rewind() {
    let mut app = composing("");
    assert!(app.apply(key(KeyCode::Esc)).is_none());
    assert!(toast(&app).contains("Esc again to rewind"));
    let effect = app.apply(key(KeyCode::Esc));
    assert!(
        matches!(effect, Some(Effect::LoadCheckpoints { session_id }) if session_id == "ses_1")
    );
}

#[test]
fn another_key_between_the_two_esc_presses_does_not_rewind() {
    let mut app = composing("");
    app.apply(key(KeyCode::Esc));
    app.apply(key(KeyCode::Char('a')));
    app.apply(key(KeyCode::Backspace));
    assert!(app.apply(key(KeyCode::Esc)).is_none());
}

#[test]
fn esc_on_a_typed_prompt_clears_it_and_up_recalls_it() {
    let mut app = composing("half typed");
    app.apply(key(KeyCode::Esc));
    assert_eq!(draft(&app), "");
    app.apply(key(KeyCode::Up));
    assert_eq!(draft(&app), "half typed");
}

#[test]
fn ctrl_c_clears_then_cancels_then_quits() {
    let mut app = composing("typed");
    busy(&mut app);
    assert!(app.apply(ctrl('c')).is_none());
    assert_eq!(draft(&app), "");
    assert!(app.is_current_busy());
    let effect = app.apply(ctrl('c'));
    assert!(matches!(effect, Some(Effect::AbortSession { .. })));
    assert!(!app.should_quit);
    app.apply(ctrl('c'));
    assert!(!app.should_quit);
    assert!(toast(&app).contains("Ctrl+C again to quit"));
    app.apply(ctrl('c'));
    assert!(app.should_quit);
}

#[test]
fn ctrl_d_on_an_empty_prompt_asks_before_quitting() {
    let mut app = composing("");
    app.apply(ctrl('d'));
    assert!(!app.should_quit);
    assert!(toast(&app).contains("Ctrl+D again to quit"));
    app.apply(ctrl('d'));
    assert!(app.should_quit);
}

#[test]
fn ctrl_d_with_text_does_not_quit() {
    let mut app = composing("keep");
    app.apply(ctrl('d'));
    app.apply(ctrl('d'));
    assert!(!app.should_quit);
}

#[test]
fn ctrl_j_shift_enter_and_alt_enter_insert_a_newline() {
    for newline in [
        ctrl('j'),
        press(KeyCode::Enter, KeyModifiers::SHIFT),
        press(KeyCode::Enter, KeyModifiers::ALT),
    ] {
        let mut app = composing("one");
        let effect = app.apply(newline);
        assert!(effect.is_none());
        app.apply(key(KeyCode::Char('2')));
        assert_eq!(draft(&app), "one\n2");
    }
}

#[test]
fn a_trailing_backslash_then_enter_continues_on_a_new_line() {
    let mut app = composing("one\\");
    assert!(app.apply(key(KeyCode::Enter)).is_none());
    app.apply(key(KeyCode::Char('2')));
    assert_eq!(draft(&app), "one\n2");
}

#[test]
fn enter_sends_the_prompt() {
    let mut app = composing("hello");
    let effect = app.apply(key(KeyCode::Enter));
    assert!(matches!(effect, Some(Effect::SendPrompt { text, .. }) if text == "hello"));
}

#[test]
fn ctrl_r_opens_history_search_from_any_pane() {
    let mut app = composing("");
    app.focus = Focus::Sessions;
    app.apply(ctrl('r'));
    assert!(app.reverse_search.is_some());
    assert_eq!(app.focus, Focus::Composer);
}

#[test]
fn ctrl_g_requests_the_external_editor() {
    let mut app = composing("edit me");
    app.apply(ctrl('g'));
    assert_eq!(app.editor_request.as_deref(), Some("edit me"));
}

#[test]
fn ctrl_x_is_no_longer_a_prefix_key() {
    let mut app = composing("");
    assert!(app.apply(ctrl('x')).is_none());
    let effect = app.apply(key(KeyCode::Char('n')));
    assert!(effect.is_none());
    assert_eq!(draft(&app), "n");
}

#[test]
fn ctrl_p_opens_a_palette_built_from_the_registry() {
    let mut app = composing("");
    app.apply(ctrl('p'));
    let Some(Overlay::Commands(picker)) = &app.overlay else {
        panic!("the command palette opens");
    };
    let ids: Vec<&str> = picker.items.iter().map(|item| item.id.as_str()).collect();
    assert!(ids.contains(&"draft"));
    assert!(ids.contains(&"drafts"));
    assert!(ids.contains(&"resume"));
    assert!(!ids.contains(&"commands"));
    assert!(!ids.iter().any(|id| id.contains("stash")));
    let history = picker.items.iter().find(|item| item.id == "history");
    assert_eq!(history.map(|item| item.detail.as_str()), Some("Ctrl+R"));
}

#[test]
fn every_palette_and_slash_name_comes_from_the_registry() {
    let mut app = composing("/");
    let slash: Vec<String> = app
        .slash_matches
        .iter()
        .map(|(id, _, _)| id.clone())
        .collect();
    for id in &slash {
        assert!(crate::commands::by_slash(id).is_some(), "{id}");
    }
    app.apply(key(KeyCode::Esc));
    assert!(slash.iter().any(|id| id == "keys"));
}
