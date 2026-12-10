use ellmgate_engine_api::block::RefusalClass;
use ellmgate_engine_api::session::{PolicyHold, PolicyHoldReason};
use ellmgate_tui_core::state::ConfigState;

use super::*;

const SESSION: &str = "ses_1";

fn key(code: KeyCode) -> AppEvent {
    AppEvent::Input(Event::Key(ratatui::crossterm::event::KeyEvent::new(
        code,
        KeyModifiers::empty(),
    )))
}

fn hold(reason: PolicyHoldReason) -> PolicyHold {
    PolicyHold {
        class: RefusalClass::FileDelete,
        held_at: ellmgate_engine_api::Timestamp::from_millis(5),
        reason,
        acknowledgement_required: reason == PolicyHoldReason::SessionLimit,
    }
}

fn held_session(reason: Option<PolicyHoldReason>) -> AgentSession {
    AgentSession {
        policy_hold: reason.map(hold),
        ..crate::test_support::session(SESSION)
    }
}

fn opened(reason: Option<PolicyHoldReason>) -> AppState {
    let mut app = AppState::new();
    app.apply(AppEvent::Sessions(vec![held_session(reason)]));
    app.selected = 0;
    app.apply(key(KeyCode::Enter));
    app.apply(AppEvent::TranscriptLoaded(SESSION.into(), Vec::new()));
    app.focus = Focus::Composer;
    app
}

fn type_text(app: &mut AppState, text: &str) {
    for ch in text.chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
}

fn composer_text(app: &AppState) -> String {
    app.composer.lines().join("\n")
}

#[test]
fn a_session_limit_hold_shows_the_notice_with_the_class_of_action() {
    let app = opened(Some(PolicyHoldReason::SessionLimit));
    let view = app.policy_hold_view().expect("hold notice");
    assert_eq!(
        view.sentence,
        "Your organisation's policy blocked deleting files several times in this chat, so the chat is paused. Choose how to go on before you send another message."
    );
    assert_eq!(view.title, "Paused by your organisation's policy");
    assert!(view.held);
    assert!(view.retry);
    assert_eq!(view.selected, HoldChoice::Retry);
    assert!(!view.acknowledging);
}

#[test]
fn a_hold_that_needs_no_acknowledgement_shows_no_notice_and_sending_works() {
    let mut app = opened(Some(PolicyHoldReason::PolicyBlocked));
    assert!(app.policy_hold_view().is_none());
    type_text(&mut app, "next");
    assert!(matches!(
        app.apply(key(KeyCode::Enter)),
        Some(Effect::SendPrompt { .. })
    ));
}

#[test]
fn nothing_is_sent_while_the_hold_needs_acknowledging() {
    let mut app = opened(Some(PolicyHoldReason::SessionLimit));
    app.apply(key(KeyCode::Esc));
    assert!(
        app.policy_hold_view().is_none(),
        "Esc lets the person review"
    );
    type_text(&mut app, "hello");
    assert!(app.apply(key(KeyCode::Enter)).is_none());
    assert_eq!(composer_text(&app), "hello");
    assert_eq!(
        app.toast.as_ref().map(|toast| toast.text.as_str()),
        Some(
            "This chat is paused. Choose Retry or Continue without it before you send anything else."
        )
    );
    assert!(
        app.policy_hold_view().is_some(),
        "sending brings the notice back"
    );
}

#[test]
fn continue_acknowledges_the_hold_and_then_sends_the_continue_prompt() {
    let mut app = opened(Some(PolicyHoldReason::SessionLimit));
    let effect = app.apply(key(KeyCode::Char('c')));
    assert!(matches!(
        effect,
        Some(Effect::AcknowledgePolicyHold { ref session_id, retry: false }) if session_id == SESSION
    ));
    assert!(
        app.policy_hold_view()
            .is_some_and(|view| view.acknowledging)
    );
    assert!(app.apply(key(KeyCode::Char('c'))).is_none());
    let after = app.apply(AppEvent::PolicyHoldAcknowledged {
        session_id: SESSION.into(),
        retry: false,
    });
    assert!(matches!(
        after,
        Some(Effect::SendPrompt { ref session_id, ref text, .. })
            if session_id == SESSION && text == CONTINUE_PROMPT
    ));
    assert_eq!(CONTINUE_PROMPT, "Continue without that action.");
    assert!(app.policy_hold_view().is_none());
    assert!(!app.current_session_held());
}

#[test]
fn retry_acknowledges_the_hold_and_asks_the_agent_to_try_again() {
    let mut app = opened(Some(PolicyHoldReason::SessionLimit));
    let effect = app.apply(key(KeyCode::Char('r')));
    assert!(matches!(
        effect,
        Some(Effect::AcknowledgePolicyHold { retry: true, .. })
    ));
    let sent = app.apply(AppEvent::PolicyHoldAcknowledged {
        session_id: SESSION.into(),
        retry: true,
    });
    assert!(matches!(
        sent,
        Some(Effect::SendPrompt { ref session_id, ref text, .. })
            if session_id == SESSION && text == RETRY_PROMPT
    ));
}

#[test]
fn enter_confirms_the_highlighted_choice() {
    let mut app = opened(Some(PolicyHoldReason::SessionLimit));
    app.apply(key(KeyCode::Down));
    assert_eq!(
        app.policy_hold_view().map(|view| view.selected),
        Some(HoldChoice::Continue)
    );
    assert!(matches!(
        app.apply(key(KeyCode::Enter)),
        Some(Effect::AcknowledgePolicyHold { retry: false, .. })
    ));
}

#[test]
fn a_failed_acknowledgement_keeps_the_hold_and_says_so() {
    let mut app = opened(Some(PolicyHoldReason::SessionLimit));
    app.apply(key(KeyCode::Char('c')));
    app.apply(AppEvent::PolicyHoldAcknowledgeFailed(SESSION.into()));
    let view = app.policy_hold_view().expect("still held");
    assert!(!view.acknowledging);
    assert_eq!(
        app.toast.as_ref().map(|toast| toast.text.as_str()),
        Some("The chat could not be resumed. Check your connection and try again.")
    );
}

#[test]
fn the_policy_blocked_event_puts_the_session_on_hold() {
    let mut app = opened(None);
    assert!(app.policy_hold_view().is_none());
    app.apply(AppEvent::Server(crate::test_support::event(
        "session.policy_blocked",
        serde_json::json!({
            "sessionId": SESSION,
            "messageId": "mg_1",
            "hold": {
                "class": "network_outbound",
                "heldAt": "2024-11-14T02:07:10.000Z",
                "reason": "session_limit",
                "acknowledgementRequired": true
            }
        }),
    )));
    let view = app.policy_hold_view().expect("held");
    assert!(
        view.sentence.contains("network access"),
        "{}",
        view.sentence
    );
}

#[test]
fn a_session_change_without_a_hold_clears_it() {
    let mut app = opened(Some(PolicyHoldReason::SessionLimit));
    app.apply(AppEvent::Server(crate::test_support::event(
        "session.changed",
        serde_json::json!({ "session": serde_json::to_value(held_session(None)).expect("json") }),
    )));
    assert!(app.policy_hold_view().is_none());
    assert!(!app.current_session_held());
}

#[test]
fn an_engine_refusal_for_a_hold_reloads_the_session_and_keeps_the_draft() {
    let mut app = opened(None);
    let effect = app.apply(AppEvent::PolicyHoldRefused(SESSION.into()));
    assert!(matches!(
        effect,
        Some(Effect::RefreshSession { ref session_id }) if session_id == SESSION
    ));
    app.apply(AppEvent::PromptSendFailed(
        SESSION.into(),
        String::from("draft"),
    ));
    assert_eq!(composer_text(&app), "draft");
    assert_eq!(
        app.toast.as_ref().map(|toast| toast.text.as_str()),
        Some(SEND_HELD_NOTICE)
    );
    app.apply(AppEvent::SessionRefreshed(held_session(Some(
        PolicyHoldReason::SessionLimit,
    ))));
    assert!(app.policy_hold_view().is_some());
}

#[test]
fn queued_messages_wait_while_the_hold_needs_acknowledging() {
    let mut app = opened(Some(PolicyHoldReason::SessionLimit));
    app.message_queue.push(String::from("queued"));
    assert!(app.drain_queue(Some(SESSION)).is_none());
    assert_eq!(app.queued_count(), 1);
    let after = app.apply(AppEvent::PolicyHoldAcknowledged {
        session_id: SESSION.into(),
        retry: false,
    });
    assert!(matches!(
        after,
        Some(Effect::SendPrompt { ref text, .. }) if text == CONTINUE_PROMPT
    ));
    assert_eq!(app.queued_count(), 1);
}

#[test]
fn an_elevated_hold_offers_only_continue_while_the_engine_still_refuses() {
    let mut app = AppState::new();
    app.apply(AppEvent::Sessions(vec![AgentSession {
        policy_hold: Some(PolicyHold {
            class: RefusalClass::ElevatedExecution,
            ..hold(PolicyHoldReason::SessionLimit)
        }),
        ..crate::test_support::session(SESSION)
    }]));
    app.selected = 0;
    app.apply(key(KeyCode::Enter));
    app.apply(AppEvent::TranscriptLoaded(SESSION.into(), Vec::new()));
    app.focus = Focus::Composer;
    let view = app.policy_hold_view().expect("held");
    assert!(!view.retry);
    assert_eq!(view.selected, HoldChoice::Continue);
    assert!(app.apply(key(KeyCode::Char('r'))).is_none());
    assert!(matches!(
        app.apply(key(KeyCode::Enter)),
        Some(Effect::AcknowledgePolicyHold { retry: false, .. })
    ));
}

#[test]
fn the_notice_names_no_rule() {
    let app = opened(Some(PolicyHoldReason::SessionLimit));
    let view = app.policy_hold_view().expect("held");
    assert!(!view.sentence.contains("rm"), "{}", view.sentence);
}

#[test]
fn an_engine_update_refusal_blocks_with_the_fixed_message_and_no_retry() {
    let mut app = opened(None);
    assert!(app.apply(AppEvent::EngineUpdateRequired).is_none());
    assert_eq!(app.config_state, ConfigState::EngineUpdateRequired);
    assert!(app.apply(key(KeyCode::Char('r'))).is_none());
    assert!(app.apply(key(KeyCode::Enter)).is_none());
    assert_eq!(app.config_state, ConfigState::EngineUpdateRequired);
    assert!(app.apply(AppEvent::ConfigRefreshTick).is_none());
}

#[test]
fn a_provisioning_reply_that_needs_a_newer_engine_blocks_without_retry() {
    let mut app = opened(None);
    app.apply(AppEvent::ConfigProvisioned(
        ellmgate_client::ProvisionOutcome::EngineUpdateRequired,
    ));
    assert_eq!(app.config_state, ConfigState::EngineUpdateRequired);
    assert!(app.apply(key(KeyCode::Char('r'))).is_none());
}

#[test]
fn a_refresh_that_needs_a_newer_engine_blocks_too() {
    let mut app = opened(None);
    app.apply(AppEvent::ConfigRefreshed(
        ellmgate_client::ProvisionOutcome::EngineUpdateRequired,
    ));
    assert_eq!(app.config_state, ConfigState::EngineUpdateRequired);
}
