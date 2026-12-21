use super::*;

fn ran(session: &str, root: Option<&str>) -> AppEvent {
    ran_as("tr_live", session, root)
}

fn ran_as(id: &str, session: &str, root: Option<&str>) -> AppEvent {
    let mut data = serde_json::json!({
        "resultId": id, "sessionId": session, "event": "before_finish", "action": "run_script",
        "name": "lint", "outcome": "failed", "exitCode": 2
    });
    if let Some(root) = root {
        data["rootSessionId"] = serde_json::json!(root);
    }
    AppEvent::Server(engine_event("harness.trigger.ran", data))
}

#[test]
fn a_trigger_result_is_noted_under_the_latest_message() {
    let mut app = AppState::new();
    open_with_user_message(&mut app, "s");
    app.apply(ran("s", None));
    let transcript = app.transcript.as_ref().expect("open");
    let notes = transcript.trigger_notes("msg_u");
    assert_eq!(notes.len(), 1);
    assert_eq!(
        notes[0].text,
        "✖ Check `lint` failed (exit 2) · before finishing"
    );
}

#[test]
fn a_sub_agents_trigger_result_is_noted_in_its_root_conversation() {
    let mut app = AppState::new();
    open_with_user_message(&mut app, "s");
    app.apply(ran("child", Some("s")));
    let notes = app
        .transcript
        .as_ref()
        .expect("open")
        .trigger_notes("msg_u");
    assert!(
        notes[0].text.ends_with("· in a sub-agent"),
        "{}",
        notes[0].text
    );
}

#[test]
fn another_sessions_trigger_result_is_not_noted() {
    let mut app = AppState::new();
    open_with_user_message(&mut app, "s");
    app.apply(ran("elsewhere", None));
    assert!(
        app.transcript
            .as_ref()
            .expect("open")
            .trigger_notes("msg_u")
            .is_empty()
    );
}

fn tick_effects(app: &mut AppState) -> Vec<Effect> {
    (0..6).filter_map(|_| app.apply(AppEvent::Tick)).collect()
}

fn asks_for_history(effects: &[Effect], session: &str) -> bool {
    effects.iter().any(|effect| {
        matches!(
            effect,
            Effect::Harness(HarnessEffect::LoadTriggerResults { session_id }) if session_id == session
        )
    })
}

fn history(session: &str) -> AppEvent {
    let result: ellmgate_client::ListedTriggerResult = serde_json::from_value(serde_json::json!({
        "resultId": "tr_live", "sessionId": "s", "event": "before_finish",
        "action": "run_script", "name": "lint", "outcome": "failed", "exitCode": 2,
        "createdAt": "2026-12-18T01:30:00.000Z", "messageId": "msg_u"
    }))
    .expect("trigger result");
    AppEvent::Harness(HarnessEvent::TriggerResults {
        session_id: session.into(),
        results: vec![result],
    })
}

#[test]
fn opening_a_session_asks_once_for_its_earlier_trigger_results() {
    let mut app = AppState::new();
    open_with_user_message(&mut app, "s");
    let effects = tick_effects(&mut app);
    assert!(asks_for_history(&effects, "s"));
    assert!(!asks_for_history(&tick_effects(&mut app), "s"));
}

#[test]
fn a_reconnect_asks_again_after_the_transcript_reloads() {
    let mut app = AppState::new();
    open_with_user_message(&mut app, "s");
    tick_effects(&mut app);
    app.apply(AppEvent::Conn(ConnState::Disconnected));
    app.apply(AppEvent::Conn(ConnState::Connected));
    assert!(!asks_for_history(&tick_effects(&mut app), "s"));
    app.apply(AppEvent::TranscriptLoaded(
        "s".into(),
        vec![crate::test_support::user("msg_u", "s", 1, "hi")],
    ));
    assert!(asks_for_history(&tick_effects(&mut app), "s"));
}

#[test]
fn earlier_results_show_inline_and_a_live_copy_shows_once() {
    let mut app = AppState::new();
    open_with_user_message(&mut app, "s");
    app.apply(ran("s", None));
    app.apply(history("s"));
    let notes = app
        .transcript
        .as_ref()
        .expect("open")
        .trigger_notes("msg_u");
    assert_eq!(notes.len(), 1);
    assert_eq!(
        notes[0].text,
        "✖ Check `lint` failed (exit 2) · before finishing"
    );
}

#[test]
fn earlier_results_for_another_session_are_ignored() {
    let mut app = AppState::new();
    open_with_user_message(&mut app, "s");
    app.apply(history("other"));
    assert!(
        app.transcript
            .as_ref()
            .expect("open")
            .trigger_notes("msg_u")
            .is_empty()
    );
}

fn notes_under(app: &AppState, message_id: &str) -> usize {
    app.transcript
        .as_ref()
        .expect("open")
        .trigger_notes(message_id)
        .len()
}

fn open_sub_agent_with_tree(app: &mut AppState) {
    app.apply(AppEvent::Sessions(vec![
        session("root"),
        child_session("kid", "root"),
        child_session("grandkid", "kid"),
        child_session("other", "root"),
    ]));
    app.loading = Some(String::from("kid"));
    app.apply(AppEvent::TranscriptLoaded(
        "kid".into(),
        vec![crate::test_support::user("msg_k", "kid", 1, "hi")],
    ));
    let run: ellmgate_engine_api::sub_agent::SubAgentRun =
        serde_json::from_value(serde_json::json!({
            "sessionId": "grandkid", "parentId": "kid", "agent": "general",
            "title": "Check", "status": "running", "createdAt": "2026-12-18T01:30:00.000Z",
            "usage": {
                "own": { "costUsd": 0.0, "tokens": { "inputTokens": 0, "outputTokens": 0,
                    "reasoningTokens": 0, "cacheReadTokens": 0, "cacheWriteTokens": 0 } },
                "subtree": { "costUsd": 0.0, "tokens": { "inputTokens": 0, "outputTokens": 0,
                    "reasoningTokens": 0, "cacheReadTokens": 0, "cacheWriteTokens": 0 } },
                "byPersona": []
            }
        }))
        .expect("sub-agent run");
    app.apply(AppEvent::Harness(HarnessEvent::SubAgents {
        session_id: "kid".into(),
        runs: vec![run],
    }));
}

#[test]
fn an_open_sub_agent_shows_its_own_and_its_sub_agents_results() {
    let mut app = AppState::new();
    open_sub_agent_with_tree(&mut app);
    app.apply(ran_as("tr_own", "kid", Some("root")));
    app.apply(ran_as("tr_below", "grandkid", Some("root")));
    app.apply(ran_as("tr_sibling", "other", Some("root")));
    app.apply(ran_as("tr_root", "root", None));
    assert_eq!(notes_under(&app, "msg_k"), 2);
}

#[test]
fn live_results_stay_shown_across_a_reconnect_reload() {
    let mut app = AppState::new();
    open_with_user_message(&mut app, "s");
    app.apply(ran_as("tr_1", "s", None));
    app.apply(AppEvent::Conn(ConnState::Disconnected));
    app.apply(AppEvent::Conn(ConnState::Connected));
    app.loading = Some(String::from("s"));
    app.apply(AppEvent::TranscriptLoaded(
        "s".into(),
        vec![crate::test_support::user("msg_u", "s", 1, "hi")],
    ));
    app.apply(AppEvent::Harness(HarnessEvent::TriggerResults {
        session_id: "s".into(),
        results: Vec::new(),
    }));
    assert_eq!(notes_under(&app, "msg_u"), 1);
}

#[test]
fn live_results_do_not_follow_into_another_session() {
    let mut app = AppState::new();
    open_with_user_message(&mut app, "s");
    app.apply(ran_as("tr_1", "s", None));
    app.apply(AppEvent::Sessions(vec![session("s"), session("t")]));
    app.loading = Some(String::from("t"));
    app.apply(AppEvent::TranscriptLoaded(
        "t".into(),
        vec![crate::test_support::user("msg_u", "t", 1, "hi")],
    ));
    assert_eq!(notes_under(&app, "msg_u"), 0);
}

#[test]
fn a_list_answer_for_a_session_that_is_still_loading_is_dropped() {
    let mut app = AppState::new();
    open_with_user_message(&mut app, "s");
    app.loading = Some(String::from("s"));
    app.apply(history("s"));
    assert_eq!(notes_under(&app, "msg_u"), 0);
}
