use super::*;

fn focus(app: &mut AppState, focused: bool) {
    let event = if focused {
        Event::FocusGained
    } else {
        Event::FocusLost
    };
    app.apply(AppEvent::Input(event));
}

fn sub_agent_question(id: &str) -> AppEvent {
    AppEvent::Server(engine_event(
        "question.requested",
        serde_json::json!({ "question": {
            "id": id, "sessionId": "child", "rootSessionId": "s", "agent": "explore",
            "items": [{ "text": "Which?", "heading": "H",
                "choices": [{ "label": "a", "description": "" }] }]
        }}),
    ))
}

#[test]
fn a_new_request_rings_once_when_the_terminal_is_not_focused() {
    let mut app = AppState::new();
    open(&mut app, "s");
    focus(&mut app, false);
    app.apply(perm_asked("ap_1", "s"));
    assert!(app.take_bell());
    assert!(!app.take_bell());
    app.apply(AppEvent::Tick);
    app.apply(perm_asked("ap_1", "s"));
    assert!(!app.take_bell());
}

#[test]
fn nothing_rings_while_the_terminal_is_focused() {
    let mut app = AppState::new();
    open(&mut app, "s");
    focus(&mut app, true);
    app.apply(perm_asked("ap_1", "s"));
    app.apply(sub_agent_question("q1"));
    assert!(!app.take_bell());
    focus(&mut app, false);
    assert!(!app.take_bell());
}

#[test]
fn each_new_waiting_item_rings_once_when_focus_is_unknown() {
    let mut app = AppState::new();
    open(&mut app, "s");
    assert_eq!(app.terminal_focused(), None);
    app.apply(sub_agent_question("q1"));
    assert!(app.take_bell());
    app.apply(sub_agent_question("q2"));
    assert!(app.take_bell());
    app.apply(AppEvent::Tick);
    assert!(!app.take_bell());
}

#[test]
fn another_conversations_question_does_not_ring() {
    let mut app = AppState::new();
    open(&mut app, "other");
    focus(&mut app, false);
    app.apply(sub_agent_question("q1"));
    assert!(!app.take_bell());
}

#[test]
fn a_pending_lesson_rings_when_the_terminal_is_not_focused() {
    let mut app = AppState::new();
    open(&mut app, "s");
    focus(&mut app, false);
    app.apply(AppEvent::Server(engine_event(
        "improvement.progress",
        serde_json::json!({
            "sessionId": "s", "loopId": "lp_1", "phase": "finished", "probes": [],
            "costUsd": 0.1, "ceilingUsd": 1.0,
            "pendingLesson": {
                "id": "ls_1", "workspacePath": "/w", "persona": "build",
                "kind": "add_regression_test", "note": "Add a regression test.",
                "status": "pending",
                "evidence": { "loopId": "lp_1", "sessionId": "p1", "candidate": 1 },
                "provenance": { "persona": "build", "harnessVersion": 1, "providerId": "p",
                    "modelId": "m", "recordedAt": "2026-12-18T01:30:00.000Z" },
                "createdAt": "2026-12-18T01:30:00.000Z",
                "expiresAt": "2027-01-18T01:30:00.000Z",
                "wins": 0, "losses": 0, "retired": false
            }
        }),
    )));
    assert!(app.take_bell());
}
