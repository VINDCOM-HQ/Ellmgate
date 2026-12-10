use ellmgate_engine_api::session::BackgroundProcess;

use super::*;
use crate::commands::CommandId;

const SESSION: &str = "ses_1";

fn key(code: KeyCode) -> AppEvent {
    AppEvent::Input(Event::Key(ratatui::crossterm::event::KeyEvent::new(
        code,
        KeyModifiers::empty(),
    )))
}

fn ctrl(letter: char) -> AppEvent {
    AppEvent::Input(Event::Key(ratatui::crossterm::event::KeyEvent::new(
        KeyCode::Char(letter),
        KeyModifiers::CONTROL,
    )))
}

fn process(id: &str, description: &str) -> BackgroundProcess {
    BackgroundProcess {
        id: id.to_string(),
        session_id: SESSION.to_string(),
        pid: 41872,
        description: description.to_string(),
        started_at: ellmgate_engine_api::Timestamp::from_millis(1),
    }
}

fn opened() -> AppState {
    let mut app = AppState::new();
    app.apply(AppEvent::Sessions(vec![crate::test_support::session(
        SESSION,
    )]));
    app.selected = 0;
    app.apply(key(KeyCode::Enter));
    app.apply(AppEvent::TranscriptLoaded(SESSION.into(), Vec::new()));
    app.focus = Focus::Composer;
    app
}

fn listed(app: &mut AppState, processes: Vec<BackgroundProcess>) -> Option<Effect> {
    app.apply(AppEvent::BackgroundProcesses {
        session_id: SESSION.into(),
        processes,
    })
}

#[test]
fn the_command_loads_the_open_session_processes() {
    let mut app = opened();
    assert!(matches!(
        app.run_command(CommandId::Processes, ""),
        Some(Effect::LoadBackgroundProcesses { ref session_id }) if session_id == SESSION
    ));
}

#[test]
fn the_key_opens_the_same_list() {
    let mut app = opened();
    assert!(matches!(
        app.apply(ctrl('o')),
        Some(Effect::LoadBackgroundProcesses { .. })
    ));
}

#[test]
fn without_an_open_session_there_is_nothing_to_list() {
    let mut app = AppState::new();
    assert!(app.run_command(CommandId::Processes, "").is_none());
    assert!(app.toast.is_some());
}

#[test]
fn the_list_is_titled_with_the_count_and_shows_each_process() {
    let mut app = opened();
    listed(
        &mut app,
        vec![
            process("bp_1", "Start the dev server"),
            process("bp_2", "Watch the tests"),
        ],
    );
    let Some(Overlay::List { kind, picker }) = app.overlay.as_ref() else {
        panic!("the list is not open");
    };
    assert_eq!(*kind, ListKind::BackgroundProcesses);
    assert!(
        picker.title.starts_with("background processes (2)"),
        "{}",
        picker.title
    );
    assert_eq!(picker.items[0].label, "Start the dev server");
    assert!(picker.items[0].detail.contains("41872"));
}

#[test]
fn an_empty_list_says_so_instead_of_opening() {
    let mut app = opened();
    listed(&mut app, Vec::new());
    assert!(app.overlay.is_none());
    assert_eq!(
        app.toast.as_ref().map(|toast| toast.text.as_str()),
        Some(NO_BACKGROUND_PROCESSES)
    );
}

#[test]
fn a_hostile_description_is_shown_as_plain_text() {
    let mut app = opened();
    listed(
        &mut app,
        vec![process("bp_1", "\u{1b}[2Jserve\u{202e} --port 3000")],
    );
    let Some(Overlay::List { picker, .. }) = app.overlay.as_ref() else {
        panic!("the list is not open");
    };
    assert_eq!(picker.items[0].label, "serve --port 3000");
}

#[test]
fn choosing_a_process_asks_before_stopping_it() {
    let mut app = opened();
    listed(&mut app, vec![process("bp_1", "Start the dev server")]);
    assert!(app.apply(key(KeyCode::Enter)).is_none());
    let Some(Overlay::Confirm(confirm)) = app.overlay.as_ref() else {
        panic!("no confirmation");
    };
    assert!(!confirm.selected_yes);
    assert!(
        confirm.body.contains("Start the dev server"),
        "{}",
        confirm.body
    );
    assert!(app.apply(key(KeyCode::Char('n'))).is_none());
    assert!(app.overlay.is_none());
}

#[test]
fn confirming_stops_the_process() {
    let mut app = opened();
    listed(&mut app, vec![process("bp_1", "Start the dev server")]);
    app.apply(key(KeyCode::Enter));
    let effect = app.apply(key(KeyCode::Char('y')));
    assert!(matches!(
        effect,
        Some(Effect::StopBackgroundProcess { ref session_id, ref process_id })
            if session_id == SESSION && process_id == "bp_1"
    ));
}

#[test]
fn a_stopped_process_refreshes_the_list() {
    let mut app = opened();
    let effect = app.apply(AppEvent::BackgroundProcessStopped {
        session_id: SESSION.into(),
    });
    assert!(matches!(
        effect,
        Some(Effect::LoadBackgroundProcesses { ref session_id }) if session_id == SESSION
    ));
    assert!(app.toast.is_some());
}

#[test]
fn a_process_that_already_ended_is_explained() {
    let mut app = opened();
    let effect = app.apply(AppEvent::BackgroundProcessStopFailed {
        session_id: SESSION.into(),
        gone: true,
    });
    assert!(matches!(
        effect,
        Some(Effect::LoadBackgroundProcesses { .. })
    ));
    assert_eq!(
        app.toast.as_ref().map(|toast| toast.text.as_str()),
        Some(BACKGROUND_PROCESS_ALREADY_ENDED)
    );
}

#[test]
fn a_list_for_another_session_is_ignored() {
    let mut app = opened();
    app.apply(AppEvent::BackgroundProcesses {
        session_id: String::from("ses_other"),
        processes: vec![process("bp_1", "x")],
    });
    assert!(app.overlay.is_none());
}
