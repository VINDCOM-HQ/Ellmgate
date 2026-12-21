use ellmgate_engine_api::improvement::ImprovementProgressEvent;

use super::*;

fn progress(session: &str, lesson: bool) -> AppEvent {
    let mut data = serde_json::json!({
        "sessionId": session,
        "loopId": "lp_1",
        "phase": "probing",
        "probes": [
            { "index": 0, "sessionId": "p0", "status": "finished", "costUsd": 0.12 },
            { "index": 1, "sessionId": "p1", "status": "running", "costUsd": 0.04 }
        ],
        "costUsd": 0.16,
        "ceilingUsd": 2.0
    });
    if lesson {
        data["phase"] = serde_json::json!("finished");
        data["pendingLesson"] = serde_json::json!({
            "id": "ls_1", "workspacePath": "/w", "persona": "build",
            "kind": "read_failing_test_first", "note": "Read the failing test first.",
            "status": "pending",
            "evidence": { "loopId": "lp_1", "sessionId": "p1", "candidate": 1 },
            "provenance": { "persona": "build", "harnessVersion": 1, "providerId": "p",
                "modelId": "m", "recordedAt": "2026-12-18T01:30:00.000Z" },
            "createdAt": "2026-12-18T01:30:00.000Z", "expiresAt": "2027-01-18T01:30:00.000Z",
            "wins": 0, "losses": 0, "retired": false
        });
    }
    AppEvent::Server(engine_event("improvement.progress", data))
}

fn view(app: &AppState) -> Option<&ImprovementProgressEvent> {
    app.improvement_view()
}

fn offering(app: &mut AppState) {
    let build: AgentProfile = serde_json::from_value(serde_json::json!({
        "name": "build",
        "mode": "primary",
        "isDefault": true,
        "improvementOffered": true,
        "toolRules": []
    }))
    .expect("agent profile");
    app.apply(AppEvent::Agents(vec![build]));
}

#[test]
fn improve_sends_the_task_through_the_improvement_loop() {
    let mut app = AppState::new();
    offering(&mut app);
    open(&mut app, "root");
    let effect = app.run_command(crate::commands::CommandId::Improve, " fix the parser ");
    assert!(matches!(
        effect,
        Some(Effect::Harness(HarnessEffect::StartImprovement { ref session_id, ref text, .. }))
            if session_id == "root" && text == "fix the parser"
    ));
    assert!(app.is_current_busy());
}

#[test]
fn improve_without_a_task_explains_how_to_use_it() {
    let mut app = AppState::new();
    open(&mut app, "root");
    assert!(
        app.run_command(crate::commands::CommandId::Improve, "  ")
            .is_none()
    );
    assert_eq!(
        app.toast.as_ref().map(|t| t.text.as_str()),
        Some(IMPROVE_USAGE)
    );
}

#[test]
fn an_unavailable_loop_gives_a_plain_message_and_returns_the_task() {
    let mut app = AppState::new();
    offering(&mut app);
    open(&mut app, "root");
    app.run_command(crate::commands::CommandId::Improve, "fix the parser");
    app.apply(AppEvent::Harness(HarnessEvent::ImprovementRefused {
        session_id: "root".into(),
        task: "fix the parser".into(),
        unavailable: true,
    }));
    assert!(!app.is_current_busy());
    assert_eq!(
        app.toast.as_ref().map(|t| t.text.as_str()),
        Some(IMPROVEMENT_UNAVAILABLE_NOTICE)
    );
    assert_eq!(app.composer.lines().join(""), "fix the parser");
}

#[test]
fn progress_for_the_open_session_is_shown_until_it_finishes() {
    let mut app = AppState::new();
    open(&mut app, "root");
    app.apply(progress("root", false));
    let shown = view(&app).expect("progress shows");
    assert_eq!(shown.probes.len(), 2);
    app.apply(progress("other", false));
    assert_eq!(view(&app).map(|p| p.session_id.as_str()), Some("root"));
}

#[test]
fn a_pending_lesson_waits_and_ctrl_l_offers_keep_or_discard() {
    let mut app = AppState::new();
    open(&mut app, "root");
    app.apply(progress("root", true));
    assert_eq!(app.pending_lesson().map(|l| l.id.as_str()), Some("ls_1"));
    assert!(matches!(app.waiting_card(), Some(WaitingCard::Lesson(_))));
    app.apply(ctrl(KeyCode::Char('l')));
    assert!(matches!(app.overlay, Some(Overlay::Lesson(ref prompt)) if prompt.lesson_id == "ls_1"));
    let effect = app.apply(key(KeyCode::Char('k')));
    assert!(matches!(
        effect,
        Some(Effect::Harness(HarnessEffect::KeepLesson { ref lesson_id })) if lesson_id == "ls_1"
    ));
    app.apply(AppEvent::Harness(HarnessEvent::LessonSettled {
        lesson_id: "ls_1".into(),
        kept: true,
        ok: true,
    }));
    assert!(app.pending_lesson().is_none());
    assert!(view(&app).is_none());
}

#[test]
fn a_lesson_can_be_discarded_or_left_for_later() {
    let mut app = AppState::new();
    open(&mut app, "root");
    app.apply(progress("root", true));
    app.apply(ctrl(KeyCode::Char('l')));
    assert!(app.apply(key(KeyCode::Esc)).is_none());
    assert!(app.overlay.is_none());
    assert!(app.pending_lesson().is_some());
    app.apply(ctrl(KeyCode::Char('l')));
    let effect = app.apply(key(KeyCode::Char('d')));
    assert!(matches!(
        effect,
        Some(Effect::Harness(HarnessEffect::DiscardLesson { ref lesson_id })) if lesson_id == "ls_1"
    ));
}

#[test]
fn the_lessons_list_offers_delete_and_a_pending_row_opens_the_decision() {
    let mut app = AppState::new();
    open(&mut app, "root");
    assert!(matches!(
        app.run_command(crate::commands::CommandId::Lessons, ""),
        Some(Effect::LoadList(ListKind::Lessons))
    ));
    app.apply(AppEvent::ListLoaded(
        ListKind::Lessons,
        vec![ListRow::from((
            String::from("pending\u{1f}ls_1"),
            String::from("Read the failing test first."),
            String::from("pending · for build"),
        ))],
    ));
    app.apply(ctrl(KeyCode::Char('d')));
    assert!(matches!(
        app.overlay,
        Some(Overlay::Confirm(ref confirm))
            if matches!(confirm.action, ConfirmAction::DeleteLesson { ref lesson_id } if lesson_id == "ls_1")
    ));
    app.overlay = None;
    app.apply(AppEvent::ListLoaded(
        ListKind::Lessons,
        vec![ListRow::from((
            String::from("pending\u{1f}ls_1"),
            String::from("Read the failing test first."),
            String::from("pending · for build"),
        ))],
    ));
    app.apply(key(KeyCode::Enter));
    assert!(
        matches!(app.overlay, Some(Overlay::Lesson(ref prompt)) if prompt.note == "Read the failing test first.")
    );
}

#[test]
fn clearing_lessons_asks_first() {
    let mut app = AppState::new();
    open(&mut app, "root");
    app.run_command(crate::commands::CommandId::ClearLessons, "");
    let Some(Overlay::Confirm(confirm)) = app.overlay.as_ref() else {
        panic!("a confirmation shows");
    };
    assert!(matches!(confirm.action, ConfirmAction::ClearLessons));
    let effect = app.apply(key(KeyCode::Char('y')));
    assert!(matches!(
        effect,
        Some(Effect::Harness(HarnessEffect::ClearLessons))
    ));
}
