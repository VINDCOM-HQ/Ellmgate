use super::*;

fn opened(id: &str) -> AppState {
    let mut app = AppState::new();
    let session = crate::test_support::session(id);
    app.apply(AppEvent::Sessions(vec![session]));
    app.loading = Some(id.to_string());
    app.apply(AppEvent::TranscriptLoaded(id.into(), Vec::new()));
    app
}

fn completed(tool: &str, part_id: &str) -> AppEvent {
    AppEvent::Server(crate::test_support::event(
        "message.block.changed",
        serde_json::json!({"block": {
            "id": part_id, "sessionId": "ses_1", "messageId": "m1", "order": 1,
            "type": "tool_call", "callId": "c1", "toolName": tool,
            "executor": "engine",
            "progress": {"status": "succeeded", "input": {}, "output": "", "title": "", "startedAt": "1970-01-01T00:00:00.000Z", "endedAt": "1970-01-01T00:00:00.000Z"}
        }}),
    ))
}

#[test]
fn a_completed_harness_enter_switches_to_the_harness_agent_and_exit_returns_to_build() {
    let mut app = opened("ses_1");
    assert!(app.transcript.is_some());
    app.apply(completed("harness_enter", "h1"));
    assert_eq!(app.selected_agent.as_deref(), Some("harness"));
    app.apply(completed("harness_exit", "h2"));
    assert!(app.selected_agent.is_none());
}

#[test]
fn a_mode_switch_question_is_queued_for_an_answer() {
    let mut app = opened("ses_1");
    app.apply(AppEvent::Server(
        crate::test_support::frame(r#"{"event":"question.requested","workspace":null,"data":{"question":{"id":"que_1","sessionId":"ses_1","items":[{"text":"Run this task through the harness?","heading":"Harness","choices":[{"label":"Yes","description":""},{"label":"No","description":""}],"allowCustom":false}],"toolCall":{"messageId":"m1","callId":"c1"}}}}"#),
    ));
    assert_eq!(app.questions.len(), 1);
    assert!(!app.questions[0].has_custom());
}
