use ellmgate_engine_api::message::SessionMessage;
use ellmgate_engine_api::settings::{
    CompactionSettings, EffectiveSettings, ElevatedExecutionMode, ExecutionStatus,
};

use super::*;

const SESSION: &str = "ses_1";

fn key(code: KeyCode) -> AppEvent {
    AppEvent::Input(Event::Key(ratatui::crossterm::event::KeyEvent::new(
        code,
        KeyModifiers::empty(),
    )))
}

fn stopped_reply(finish_reason: &str, class: &str) -> SessionMessage {
    serde_json::from_value(serde_json::json!({
        "id": "mg_1",
        "role": "assistant",
        "sessionId": SESSION,
        "order": 2,
        "createdAt": "2024-11-14T02:06:40.000Z",
        "completedAt": "2024-11-14T02:07:10.000Z",
        "parentId": "mg_0",
        "providerId": "",
        "modelId": "",
        "mode": "",
        "agent": "",
        "workingDirectory": {"cwd": "", "root": ""},
        "cost": 0,
        "usage": {"inputTokens": 0, "outputTokens": 0, "reasoningTokens": 0, "cacheReadTokens": 0, "cacheWriteTokens": 0},
        "finishReason": finish_reason,
        "blocks": [{
            "id": "bk_4",
            "sessionId": SESSION,
            "messageId": "mg_1",
            "order": 1,
            "type": "tool_call",
            "callId": "call_6",
            "toolName": "bash",
            "executor": "engine",
            "progress": {
                "status": "failed",
                "input": {"command": "rm -rf build"},
                "errorMessage": "Blocked by your organisation's policy.",
                "failure": "permission_denied",
                "refusalSource": "organisation",
                "refusalClass": class,
                "startedAt": "2024-11-14T02:06:41.000Z",
                "endedAt": "2024-11-14T02:06:41.010Z"
            }
        }]
    }))
    .expect("reply")
}

fn opened(messages: Vec<SessionMessage>) -> AppState {
    let mut app = AppState::new();
    app.apply(AppEvent::Sessions(vec![crate::test_support::session(
        SESSION,
    )]));
    app.selected = 0;
    app.apply(key(KeyCode::Enter));
    app.apply(AppEvent::TranscriptLoaded(SESSION.into(), messages));
    app.focus = Focus::Composer;
    app
}

fn blocked(class: &str) -> AppState {
    opened(vec![stopped_reply("policy_blocked", class)])
}

fn execution(elevated: bool, effective: ElevatedExecutionMode) -> AppEvent {
    AppEvent::EngineConfig(EffectiveSettings {
        default_model: None,
        compaction: CompactionSettings::default(),
        session_exports: None,
        effort_policy: None,
        logging: None,
        execution: ExecutionStatus {
            elevated,
            kinds: Vec::new(),
            effective,
        },
    })
}

fn sent_text(effect: Option<Effect>) -> Option<String> {
    match effect {
        Some(Effect::SendPrompt {
            session_id, text, ..
        }) if session_id == SESSION => Some(text),
        _ => None,
    }
}

#[test]
fn a_turn_the_policy_ended_offers_retry_then_continue_without_it() {
    let app = blocked("file_delete");
    let view = app.policy_hold_view().expect("choice notice");
    assert!(!view.held);
    assert!(view.retry);
    assert_eq!(view.selected, HoldChoice::Retry);
    assert_eq!(
        view.sentence,
        "Your organisation's policy blocked deleting files. The agent stopped so you can review."
    );
    assert!(app.policy_hold_shown());
}

#[test]
fn retry_asks_the_agent_to_try_again_without_acknowledging_anything() {
    let mut app = blocked("file_delete");
    let effect = app.apply(key(KeyCode::Char('r')));
    assert_eq!(sent_text(effect).as_deref(), Some("Try that again."));
    assert!(app.is_current_busy());
    assert!(app.policy_hold_view().is_none());
}

#[test]
fn continue_without_it_sends_the_continue_prompt() {
    let mut app = blocked("file_delete");
    let effect = app.apply(key(KeyCode::Char('c')));
    assert_eq!(
        sent_text(effect).as_deref(),
        Some("Continue without that action.")
    );
}

#[test]
fn enter_sends_the_highlighted_choice() {
    let mut app = blocked("file_delete");
    app.apply(key(KeyCode::Down));
    assert_eq!(
        app.policy_hold_view().map(|view| view.selected),
        Some(HoldChoice::Continue)
    );
    let effect = app.apply(key(KeyCode::Enter));
    assert_eq!(
        sent_text(effect).as_deref(),
        Some("Continue without that action.")
    );
}

#[test]
fn a_turn_ended_at_the_block_limit_offers_no_choices() {
    let app = opened(vec![stopped_reply("policy_block_limit", "file_delete")]);
    assert!(app.policy_hold_view().is_none());
}

#[test]
fn esc_dismisses_the_choices_and_typing_then_sends_normally() {
    let mut app = blocked("file_delete");
    app.apply(key(KeyCode::Esc));
    assert!(app.policy_hold_view().is_none());
    for ch in "go".chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    assert_eq!(
        sent_text(app.apply(key(KeyCode::Enter))).as_deref(),
        Some("go")
    );
}

#[test]
fn a_busy_session_shows_no_choices() {
    let mut app = blocked("file_delete");
    app.busy.insert(SESSION.into());
    assert!(app.policy_hold_view().is_none());
}

#[test]
fn an_elevated_refusal_offers_only_continue_while_the_engine_still_refuses() {
    let mut app = blocked("elevated_execution");
    app.apply(execution(true, ElevatedExecutionMode::Refuse));
    let view = app.policy_hold_view().expect("choice notice");
    assert!(!view.retry);
    assert_eq!(view.selected, HoldChoice::Continue);
    assert!(app.apply(key(KeyCode::Char('r'))).is_none());
    assert!(app.apply(key(KeyCode::Up)).is_none());
    assert_eq!(
        app.policy_hold_view().map(|view| view.selected),
        Some(HoldChoice::Continue)
    );
    assert_eq!(
        sent_text(app.apply(key(KeyCode::Enter))).as_deref(),
        Some("Continue without that action.")
    );
}

#[test]
fn an_elevated_refusal_without_a_known_engine_status_offers_no_retry() {
    let app = blocked("elevated_execution");
    assert!(app.policy_hold_view().is_some_and(|view| !view.retry));
}

#[test]
fn an_elevated_refusal_offers_retry_once_the_engine_no_longer_refuses() {
    let mut app = blocked("elevated_execution");
    app.apply(execution(false, ElevatedExecutionMode::Refuse));
    assert!(app.policy_hold_view().is_some_and(|view| view.retry));
}
