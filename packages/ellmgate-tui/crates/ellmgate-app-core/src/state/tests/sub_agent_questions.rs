use super::*;

fn sub_agent_question(id: &str, root: &str) -> QuestionPrompt {
    serde_json::from_value(serde_json::json!({
        "id": id,
        "sessionId": "child",
        "rootSessionId": root,
        "agent": "explore",
        "items": [{ "text": "Which folder?", "heading": "Folder",
            "choices": [{ "label": "tests", "description": "" }] }]
    }))
    .expect("question")
}

fn asked(question: QuestionPrompt) -> AppEvent {
    AppEvent::Server(EngineEvent::QuestionRequested(
        ellmgate_engine_api::event_data::QuestionRequestedEvent { question },
    ))
}

fn sub_agent_approval(id: &str, root: &str) -> AppEvent {
    AppEvent::Server(engine_event(
        "approval.requested",
        serde_json::json!({ "approval": {
            "id": id, "sessionId": "child", "rootSessionId": root, "agent": "explore",
            "permission": "bash", "patterns": ["git log"],
            "metadata": { "mcp": false, "severity": "normal", "sessionApproval": false },
            "alwaysPatterns": [], "allowForSession": false
        }}),
    ))
}

fn type_text(app: &mut AppState, text: &str) {
    for ch in text.chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
}

#[test]
fn a_sub_agent_question_waits_as_a_card_in_its_root_session() {
    let mut app = AppState::new();
    open(&mut app, "root");
    app.apply(asked(sub_agent_question("q1", "root")));
    assert!(app.active_question().is_none());
    let waiting = app.background_question().expect("the card shows");
    assert_eq!(waiting.id, "q1");
    assert_eq!(waiting.session_id, "child");
    assert_eq!(waiting.agent.as_deref(), Some("explore"));
    assert_eq!(app.waiting_count(), 1);
}

#[test]
fn another_conversations_sub_agent_question_is_not_shown() {
    let mut app = AppState::new();
    open(&mut app, "root");
    app.apply(asked(sub_agent_question("q1", "elsewhere")));
    assert!(app.active_question().is_none());
    assert!(app.background_question().is_none());
}

#[test]
fn the_message_box_stays_usable_while_a_sub_agent_question_waits() {
    let mut app = AppState::new();
    open(&mut app, "root");
    app.focus = Focus::Composer;
    app.apply(asked(sub_agent_question("q1", "root")));
    type_text(&mut app, "hi");
    assert_eq!(app.composer.lines().join(""), "hi");
    let effect = app.apply(key(KeyCode::Enter));
    assert!(matches!(effect, Some(Effect::SendPrompt { ref text, .. }) if text == "hi"));
}

#[test]
fn the_main_agents_own_question_still_blocks_the_message_box() {
    let mut app = AppState::new();
    open(&mut app, "s");
    app.focus = Focus::Composer;
    app.apply(question_asked("own"));
    assert!(app.active_question().is_some());
    app.apply(key(KeyCode::Char('x')));
    assert_eq!(app.composer.lines().join(""), "");
}

#[test]
fn reloading_the_root_session_recovers_and_prunes_its_sub_agent_questions() {
    let mut app = AppState::new();
    open(&mut app, "root");
    let revision = app.question_revision();
    app.apply(AppEvent::QuestionsLoaded {
        session_id: "root".into(),
        revision,
        prompts: vec![
            sub_agent_question("q1", "root"),
            sub_agent_question("q2", "elsewhere"),
        ],
    });
    assert_eq!(app.background_question().map(|q| q.id.as_str()), Some("q1"));
    assert_eq!(app.questions.len(), 1);
    app.apply(AppEvent::QuestionsLoaded {
        session_id: "root".into(),
        revision,
        prompts: Vec::new(),
    });
    assert!(app.questions.is_empty());
}

#[test]
fn ctrl_l_opens_the_card_and_answering_answers_the_sub_agents_request() {
    let mut app = AppState::new();
    open(&mut app, "root");
    app.apply(asked(sub_agent_question("q1", "root")));
    app.apply(ctrl(KeyCode::Char('l')));
    assert_eq!(app.active_question().map(|q| q.id.as_str()), Some("q1"));
    let effect = app.apply(key(KeyCode::Enter));
    assert!(
        matches!(effect, Some(Effect::AnswerQuestion { ref request_id, ref answers })
            if request_id == "q1" && answers == &vec![vec![String::from("tests")]])
    );
    let failed = app.apply(AppEvent::QuestionDelivered {
        request_id: "q1".into(),
        accepted: false,
    });
    assert!(matches!(failed, Some(Effect::LoadQuestions(id)) if id == "root"));
}

#[test]
fn tab_puts_an_opened_card_back_without_answering_it() {
    let mut app = AppState::new();
    open(&mut app, "root");
    app.apply(asked(sub_agent_question("q1", "root")));
    app.apply(ctrl(KeyCode::Char('l')));
    let effect = app.apply(key(KeyCode::Tab));
    assert!(effect.is_none());
    assert!(app.active_question().is_none());
    assert_eq!(app.background_question().map(|q| q.id.as_str()), Some("q1"));
    assert_eq!(app.focus, Focus::Composer);
}

#[test]
fn a_sub_agent_approval_waits_as_a_card_until_opened() {
    let mut app = AppState::new();
    open(&mut app, "root");
    app.focus = Focus::Composer;
    app.apply(sub_agent_approval("ap_1", "root"));
    assert!(app.blocking_permission().is_none());
    assert!(
        matches!(app.waiting_card(), Some(WaitingCard::Approval(request)) if request.id == "ap_1")
    );
    type_text(&mut app, "y");
    assert_eq!(app.composer.lines().join(""), "y");
    app.apply(ctrl(KeyCode::Char('l')));
    assert_eq!(
        app.blocking_permission().map(|r| r.id.as_str()),
        Some("ap_1")
    );
    let effect = app.apply(key(KeyCode::Char('y')));
    assert!(
        matches!(effect, Some(Effect::RespondPermission { ref permission_id, ref session_id, .. })
            if permission_id == "ap_1" && session_id == "child")
    );
    assert!(app.permissions.is_empty());
}

#[test]
fn an_own_approval_is_answered_before_a_parked_sub_agent_approval() {
    let mut app = AppState::new();
    open(&mut app, "root");
    app.apply(sub_agent_approval("ap_child", "root"));
    app.apply(perm_asked("ap_own", "root"));
    assert_eq!(
        app.blocking_permission().map(|r| r.id.as_str()),
        Some("ap_own")
    );
    let effect = app.apply(key(KeyCode::Char('n')));
    assert!(
        matches!(effect, Some(Effect::RespondPermission { ref permission_id, .. }) if permission_id == "ap_own")
    );
    assert_eq!(app.permissions.len(), 1);
    assert!(app.blocking_permission().is_none());
}

#[test]
fn ctrl_l_with_nothing_waiting_says_so() {
    let mut app = AppState::new();
    open(&mut app, "root");
    app.apply(ctrl(KeyCode::Char('l')));
    assert_eq!(
        app.toast.as_ref().map(|t| t.text.as_str()),
        Some(NOTHING_WAITING)
    );
}

#[test]
fn the_asked_by_label_names_the_sub_agent_and_never_carries_control_text() {
    use crate::question::asked_by;
    assert_eq!(
        asked_by(Some("explore")).as_deref(),
        Some("Asked by the explore sub-agent")
    );
    assert_eq!(asked_by(None), None);
    assert_eq!(asked_by(Some("")), None);
    assert_eq!(
        asked_by(Some("exp\u{1b}[31mlore")).as_deref(),
        Some("Asked by the explore sub-agent")
    );
}
