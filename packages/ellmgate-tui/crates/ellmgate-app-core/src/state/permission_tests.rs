use super::*;

fn key(code: KeyCode) -> AppEvent {
    AppEvent::Input(Event::Key(ratatui::crossterm::event::KeyEvent::new(
        code,
        KeyModifiers::empty(),
    )))
}

fn asked(id: &str, allow_for_session: bool) -> AppEvent {
    let always = if allow_for_session {
        serde_json::json!(["rm -rf build"])
    } else {
        serde_json::json!([])
    };
    AppEvent::Server(crate::test_support::event(
        "approval.requested",
        serde_json::json!({
            "approval": {
                "id": id,
                "sessionId": "ses_1",
                "permission": "bash",
                "patterns": ["rm -rf build"],
                "metadata": {"mcp": false, "severity": "normal", "sessionApproval": allow_for_session},
                "alwaysPatterns": always,
                "allowForSession": allow_for_session
            }
        }),
    ))
}

fn asked_by_an_older_engine(id: &str) -> AppEvent {
    AppEvent::Server(crate::test_support::event(
        "approval.requested",
        serde_json::json!({
            "approval": {
                "id": id,
                "sessionId": "ses_1",
                "permission": "bash",
                "patterns": ["rm -rf build"],
                "metadata": {"mcp": false, "severity": "normal", "sessionApproval": true},
                "alwaysPatterns": ["rm *"]
            }
        }),
    ))
}

const WITHOUT_SESSION: [PermissionOption; 3] = [
    PermissionOption::AllowOnce,
    PermissionOption::RejectWithReason,
    PermissionOption::Reject,
];

const WITH_SESSION: [PermissionOption; 4] = [
    PermissionOption::AllowOnce,
    PermissionOption::AllowForSession,
    PermissionOption::RejectWithReason,
    PermissionOption::Reject,
];

#[test]
fn a_plain_ask_offers_the_session_option() {
    let mut app = AppState::new();
    app.apply(asked("ap_1", true));
    assert_eq!(app.permission_options(), WITH_SESSION.to_vec());
}

#[test]
fn an_ask_every_time_offers_only_once_or_reject() {
    let mut app = AppState::new();
    app.apply(asked("ap_1", false));
    assert_eq!(app.permission_options(), WITHOUT_SESSION.to_vec());
}

#[test]
fn an_older_engine_without_the_field_never_offers_the_session_option() {
    let mut app = AppState::new();
    app.apply(asked_by_an_older_engine("ap_1"));
    assert_eq!(app.permission_options(), WITHOUT_SESSION.to_vec());
}

#[test]
fn the_a_key_does_nothing_when_the_session_option_is_not_offered() {
    let mut app = AppState::new();
    app.apply(asked("ap_1", false));
    assert!(app.apply(key(KeyCode::Char('a'))).is_none());
    assert!(matches!(app.permission_stage, PermissionStage::Ask));
    assert_eq!(app.permissions.len(), 1);
    assert!(app.toast.is_none());
}

#[test]
fn the_selection_wraps_over_three_options_without_the_session_option() {
    let mut app = AppState::new();
    app.apply(asked("ap_1", false));
    app.apply(key(KeyCode::Down));
    assert_eq!(app.permission_selected, 1);
    app.apply(key(KeyCode::Down));
    app.apply(key(KeyCode::Down));
    assert_eq!(app.permission_selected, 0);
    app.apply(key(KeyCode::Up));
    assert_eq!(app.permission_selected, 2);
}

#[test]
fn enter_on_the_second_option_rejects_with_a_reason_when_no_session_option() {
    let mut app = AppState::new();
    app.apply(asked("ap_1", false));
    app.apply(key(KeyCode::Down));
    assert!(app.apply(key(KeyCode::Enter)).is_none());
    assert!(matches!(
        app.permission_stage,
        PermissionStage::Reject { .. }
    ));
}

#[test]
fn enter_on_the_last_option_rejects_when_no_session_option() {
    let mut app = AppState::new();
    app.apply(asked("ap_1", false));
    app.apply(key(KeyCode::Up));
    let effect = app.apply(key(KeyCode::Enter));
    assert!(matches!(
        effect,
        Some(Effect::RespondPermission {
            decision: ApprovalDecisionKind::Deny,
            ..
        })
    ));
}

#[test]
fn the_session_option_still_asks_for_confirmation_and_then_answers_for_the_session() {
    let mut app = AppState::new();
    app.apply(asked("ap_1", true));
    assert!(app.apply(key(KeyCode::Char('a'))).is_none());
    assert!(matches!(
        app.permission_stage,
        PermissionStage::ConfirmAlways
    ));
    let effect = app.apply(key(KeyCode::Char('y')));
    assert!(matches!(
        effect,
        Some(Effect::RespondPermission {
            decision: ApprovalDecisionKind::AllowAlways,
            ..
        })
    ));
}

#[test]
fn a_refused_session_approval_shows_the_prompt_again_without_the_option_and_without_a_toast() {
    let mut app = AppState::new();
    app.apply(asked("ap_1", true));
    app.apply(key(KeyCode::Char('a')));
    app.apply(key(KeyCode::Char('y')));
    assert!(app.permissions.is_empty());
    assert!(
        app.apply(AppEvent::SessionApprovalRefused(String::from("ap_1")))
            .is_none()
    );
    assert_eq!(
        app.permissions.front().map(|request| request.id.as_str()),
        Some("ap_1")
    );
    assert!(matches!(app.permission_stage, PermissionStage::Ask));
    assert_eq!(app.permission_selected, 0);
    assert_eq!(app.permission_options(), WITHOUT_SESSION.to_vec());
    assert!(app.toast.is_none());
    assert!(app.apply(key(KeyCode::Char('a'))).is_none());
    assert_eq!(app.permissions.len(), 1);
}

#[test]
fn a_refusal_for_another_approval_changes_nothing() {
    let mut app = AppState::new();
    app.apply(asked("ap_1", true));
    app.apply(key(KeyCode::Char('a')));
    app.apply(key(KeyCode::Char('y')));
    app.apply(AppEvent::SessionApprovalRefused(String::from("ap_2")));
    assert!(app.permissions.is_empty());
    assert!(app.toast.is_none());
}

#[test]
fn a_refused_approval_that_was_already_requeued_is_not_queued_twice() {
    let mut app = AppState::new();
    app.apply(asked("ap_1", true));
    app.apply(key(KeyCode::Char('a')));
    app.apply(key(KeyCode::Char('y')));
    app.apply(asked("ap_1", true));
    app.apply(AppEvent::SessionApprovalRefused(String::from("ap_1")));
    assert_eq!(app.permissions.len(), 1);
    assert_eq!(app.permission_options(), WITHOUT_SESSION.to_vec());
}

#[test]
fn the_footer_hint_offers_the_session_key_only_when_the_option_exists() {
    let mut app = AppState::new();
    app.apply(asked("ap_1", false));
    assert_eq!(app.permission_key_hint(), "y allow once · n reject");
    let mut offered = AppState::new();
    offered.apply(asked("ap_2", true));
    assert!(offered.permission_key_hint().contains("a this session"));
}
