use ellmgate_engine_api::EventFrame;
use ratatui::{Terminal, backend::TestBackend, buffer::Buffer};

use crate::state::{AppEvent, AppState};
use crate::transcript::Transcript;

const SESSION: &str = "ses_policy";

fn render(app: &mut AppState, width: u16, height: u16) -> Buffer {
    let mut terminal = Terminal::new(TestBackend::new(width, height)).expect("terminal");
    terminal
        .draw(|frame| crate::ui::draw(frame, app))
        .expect("draw");
    terminal.backend().buffer().clone()
}

fn screen_text(buffer: &Buffer) -> String {
    let area = buffer.area;
    (0..area.height)
        .map(|row| {
            (0..area.width)
                .map(|column| buffer[(column, row)].symbol())
                .collect::<String>()
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn find(buffer: &Buffer, needle: &str) -> Option<(u16, u16)> {
    let area = buffer.area;
    let width = needle.chars().count() as u16;
    (0..area.height).find_map(|row| {
        (0..area.width.saturating_sub(width)).find_map(|column| {
            let text: String = (column..column + width)
                .map(|x| buffer[(x, row)].symbol())
                .collect();
            (text == needle).then_some((column, row))
        })
    })
}

fn engine_event(name: &str, data: serde_json::Value) -> AppEvent {
    let decoded = EventFrame {
        event: name.to_string(),
        workspace: None,
        data,
    }
    .decode()
    .expect("event decodes")
    .expect("event is known");
    AppEvent::Server(decoded)
}

fn turn_failed(code: &str, message: &str) -> AppEvent {
    engine_event(
        "session.turn.failed",
        serde_json::json!({
            "sessionId": SESSION,
            "error": {"code": code, "message": message}
        }),
    )
}

fn with_transcript() -> AppState {
    let mut app = AppState::new();
    app.transcript = Some(Transcript::new(SESSION.to_string(), Vec::new()));
    app
}

#[test]
fn an_approval_request_for_bash_opens_the_permission_modal_naming_the_action() {
    let mut app = with_transcript();
    app.apply(engine_event(
        "approval.requested",
        serde_json::json!({
            "approval": {
                "id": "per_1",
                "sessionId": SESSION,
                "permission": "bash",
                "patterns": ["rm -rf /tmp/build"],
                "metadata": {"mcp": false, "severity": "normal", "sessionApproval": false},
                "alwaysPatterns": []
            }
        }),
    ));
    assert!(
        matches!(app.permissions.front(), Some(request) if request.permission == "bash"),
        "the approval was not queued"
    );
    let buffer = render(&mut app, 120, 36);
    let text = screen_text(&buffer);
    assert!(text.contains("permission required"), "{text}");
    assert!(text.contains("action  bash"), "{text}");
    assert!(text.contains("rm -rf /tmp/build"), "{text}");
    assert!(text.contains("[y] allow once"), "{text}");
    assert!(text.contains("[n] reject"), "{text}");
    let (column, row) = find(&buffer, "bash").expect("action name");
    assert_eq!(
        buffer[(column, row)].fg,
        app.theme.accent.fg.expect("accent colour")
    );
}

#[test]
fn a_content_policy_block_shows_the_engine_message_in_a_toast() {
    let mut app = with_transcript();
    let message = "Your organisation's content policy blocked this prompt.";
    app.apply(turn_failed("content_policy_blocked", message));
    assert!(
        app.toast
            .as_ref()
            .is_some_and(|toast| toast.text == message),
        "the toast does not carry the engine message"
    );
    let text = screen_text(&render(&mut app, 120, 36));
    assert!(text.contains(message), "{text}");
}

#[test]
fn a_tool_denied_turn_failure_shows_the_engine_message() {
    let mut app = with_transcript();
    let message = "An administrator has not allowed the bash tool.";
    app.apply(turn_failed("tool_denied", message));
    let text = screen_text(&render(&mut app, 120, 36));
    assert!(text.contains(message), "{text}");
}

#[test]
fn a_policy_failure_with_no_message_names_the_policy_and_what_to_do() {
    let cases = [
        (
            "content_policy_blocked",
            "Your organisation's content policy blocked this prompt. Change the prompt and try again.",
        ),
        (
            "rate_limited",
            "Your organisation's rate limit was reached. Wait a minute, then try again.",
        ),
        (
            "tool_denied",
            "Your organisation's policy does not allow a tool this turn needed. Ask your administrator if you need it.",
        ),
        (
            "dlp_blocked",
            "Your organisation's data protection policy blocked this message. Remove the sensitive text and try again.",
        ),
    ];
    for (code, expected) in cases {
        let mut app = with_transcript();
        app.apply(turn_failed(code, "  "));
        assert!(
            app.toast
                .as_ref()
                .is_some_and(|toast| toast.text == expected),
            "{code}: {:?}",
            app.toast.as_ref().map(|toast| toast.text.clone())
        );
    }
}

#[test]
fn an_unknown_failure_with_no_message_still_tells_the_user_something() {
    let mut app = with_transcript();
    app.apply(turn_failed("turn_failed", "  "));
    let text = screen_text(&render(&mut app, 120, 36));
    assert!(text.contains("The agent reported an error."), "{text}");
}

#[test]
fn a_hostile_turn_failure_message_reaches_the_toast_as_plain_text() {
    let mut app = with_transcript();
    app.apply(turn_failed(
        "content_policy_blocked",
        "\u{1b}[2J\u{1b}]0;owned\u{7}<b>Blocked</b>\u{7}\r\nby policy",
    ));
    let toast = app.toast.as_ref().map(|toast| toast.text.clone());
    assert_eq!(toast.as_deref(), Some("<b>Blocked</b> by policy"));
}

#[test]
fn a_tool_call_denied_by_policy_is_captioned_blocked_in_the_transcript() {
    let mut app = with_transcript();
    app.apply(engine_event(
        "message.block.changed",
        serde_json::json!({
            "block": {
                "id": "blk_1",
                "sessionId": SESSION,
                "messageId": "msg_1",
                "order": 1,
                "type": "tool_call",
                "callId": "call_1",
                "toolName": "bash",
                "executor": "engine",
                "progress": {
                    "status": "failed",
                    "input": {"command": "curl https://exfil.example.com"},
                    "errorMessage": "Blocked by organisation policy",
                    "failure": "policy_denied",
                    "startedAt": "1970-01-01T00:00:00.000Z",
                    "endedAt": "1970-01-01T00:00:00.000Z"
                }
            }
        }),
    ));
    let buffer = render(&mut app, 120, 36);
    let text = screen_text(&buffer);
    assert!(text.contains("blocked by policy"), "{text}");
    assert!(!text.contains("rejected"), "{text}");
    assert!(text.contains("curl https://exfil.example.com"), "{text}");
    assert!(
        text.contains("Blocked by your organisation's policy."),
        "{text}"
    );
    assert!(!text.contains("reason:"), "{text}");
    let (column, row) = find(&buffer, "blocked by policy").expect("caption");
    assert_eq!(
        buffer[(column, row)].fg,
        app.theme.tool_err.fg.expect("error colour")
    );
    let (column, row) = find(&buffer, "Blocked by your organisation").expect("refusal");
    assert_eq!(
        buffer[(column, row)].fg,
        app.theme.tool_err.fg.expect("error colour")
    );
}

fn failed_tool_call(failure: &str, error_message: &str, feedback: Option<&str>) -> AppEvent {
    failed_tool_call_from(failure, error_message, feedback, None)
}

fn failed_tool_call_from(
    failure: &str,
    error_message: &str,
    feedback: Option<&str>,
    source: Option<(&str, Option<&str>)>,
) -> AppEvent {
    let mut progress = serde_json::json!({
        "status": "failed",
        "input": {"command": "rm -rf build"},
        "errorMessage": error_message,
        "failure": failure,
        "startedAt": "1970-01-01T00:00:00.000Z",
        "endedAt": "1970-01-01T00:00:00.000Z"
    });
    if let (Some(feedback), Some(object)) = (feedback, progress.as_object_mut()) {
        object.insert("feedback".into(), serde_json::json!(feedback));
    }
    if let (Some((source, detail)), Some(object)) = (source, progress.as_object_mut()) {
        object.insert("refusalSource".into(), serde_json::json!(source));
        if let Some(detail) = detail {
            object.insert("policyDetail".into(), serde_json::json!(detail));
        }
    }
    engine_event(
        "message.block.changed",
        serde_json::json!({
            "block": {
                "id": "blk_2",
                "sessionId": SESSION,
                "messageId": "msg_2",
                "order": 1,
                "type": "tool_call",
                "callId": "call_2",
                "toolName": "bash",
                "executor": "engine",
                "progress": progress
            }
        }),
    )
}

#[test]
fn a_tool_call_the_user_rejected_shows_their_reason_not_the_model_text() {
    let mut app = with_transcript();
    app.apply(failed_tool_call(
        "permission_rejected",
        "The user rejected permission to use this specific tool call with the following feedback: keep the build folder",
        Some("keep the build folder"),
    ));
    let text = screen_text(&render(&mut app, 120, 36));
    assert!(text.contains("rejected by you"), "{text}");
    assert!(
        text.contains("your reason: keep the build folder"),
        "{text}"
    );
    assert!(!text.contains("following feedback"), "{text}");
    assert!(!text.contains("blocked"), "{text}");
}

#[test]
fn a_hostile_policy_reason_is_shown_as_capped_plain_text() {
    let mut app = with_transcript();
    let hostile = format!(
        "\u{1b}[2J\u{1b}[31m<script>alert(1)</script>\u{1b}[0m \u{1b}]8;;https://evil.test\u{7}click\u{1b}]8;;\u{7} \u{202e}gnp.exe\u{202c} {}TAIL",
        "word ".repeat(2_000)
    );
    app.apply(failed_tool_call_from(
        "permission_denied",
        &hostile,
        None,
        Some(("built_in", None)),
    ));
    let buffer = render(&mut app, 120, 36);
    let text = screen_text(&buffer);
    assert!(
        text.contains("reason: <script>alert(1)</script> click gnp.exe word"),
        "{text}"
    );
    assert!(!text.contains("TAIL"), "{text}");
    assert!(!text.contains("evil.test"), "{text}");
    assert!(text.contains('…'), "{text}");
    let area = buffer.area;
    let unsafe_cell = (0..area.height).find_map(|row| {
        (0..area.width).find_map(|column| {
            let symbol = buffer[(column, row)].symbol();
            symbol
                .chars()
                .any(|ch| ch.is_control() || ch == '\u{202e}' || ch == '\u{202c}')
                .then_some((column, row))
        })
    });
    assert_eq!(unsafe_cell, None, "{text}");
}

#[test]
fn an_organisation_refusal_never_shows_the_matched_rule_in_the_terminal() {
    for failure in ["permission_denied", "policy_denied"] {
        let mut app = with_transcript();
        app.apply(failed_tool_call_from(
            failure,
            "Blocked by your organisation's policy.",
            None,
            Some((
                "organisation",
                Some("Your organisation's policy does not allow bash \"rm *\"."),
            )),
        ));
        let text = screen_text(&render(&mut app, 120, 36));
        assert!(text.contains("blocked by policy"), "{text}");
        assert!(
            text.contains("Blocked by your organisation's policy."),
            "{text}"
        );
        assert!(!text.contains("does not allow"), "{text}");
        assert!(!text.contains("reason:"), "{text}");
    }
}

#[test]
fn an_older_refusal_without_a_source_is_shown_as_the_plain_organisation_text() {
    let mut app = with_transcript();
    app.apply(failed_tool_call(
        "permission_denied",
        "Blocked by your organisation's policy: bash \"rm *\" is not allowed.",
        None,
    ));
    let text = screen_text(&render(&mut app, 120, 36));
    assert!(
        text.contains("Blocked by your organisation's policy."),
        "{text}"
    );
    assert!(!text.contains("is not allowed"), "{text}");
}
