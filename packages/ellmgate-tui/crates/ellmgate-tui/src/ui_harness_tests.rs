use ellmgate_engine_api::EventFrame;
use ellmgate_engine_api::session::AgentSession;
use ratatui::crossterm::event::{Event, KeyCode, KeyEvent, KeyModifiers};
use ratatui::{Terminal, backend::TestBackend};

use crate::state::{AppEvent, AppState, Focus, HarnessEvent};
use crate::theme::Theme;

const ROOT: &str = "sn_root";

fn render(app: &mut AppState, width: u16, height: u16) -> String {
    let mut terminal = Terminal::new(TestBackend::new(width, height)).expect("terminal");
    terminal
        .draw(|frame| crate::ui::draw(frame, app))
        .expect("draw");
    let buffer = terminal.backend().buffer().clone();
    (0..buffer.area.height)
        .map(|row| {
            (0..buffer.area.width)
                .map(|column| buffer[(column, row)].symbol())
                .collect::<String>()
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn server(name: &str, data: serde_json::Value) -> AppEvent {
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

fn root_session(usage: Option<serde_json::Value>) -> AgentSession {
    let mut value = serde_json::json!({
        "id": ROOT,
        "workspaceId": "ws_1",
        "workspacePath": "/abs/path",
        "slug": "calm-heron",
        "title": "Fix the parser",
        "engineVersion": "0.1.0",
        "createdAt": "2024-11-14T02:06:40.000Z",
        "updatedAt": "2024-11-14T02:07:10.000Z"
    });
    if let Some(usage) = usage {
        value["usage"] = usage;
    }
    serde_json::from_value(value).expect("session")
}

fn user_message() -> ellmgate_engine_api::message::SessionMessage {
    serde_json::from_value(serde_json::json!({
        "role": "user", "id": "msg_u", "sessionId": ROOT, "order": 1,
        "createdAt": "2024-11-14T02:06:40.000Z",
        "agent": "build", "model": { "providerId": "p", "modelId": "m" },
        "blocks": [{ "id": "b1", "type": "text", "messageId": "msg_u", "sessionId": ROOT,
            "order": 1, "text": "Fix the parser please" }]
    }))
    .expect("user message")
}

fn opened(theme: Theme) -> AppState {
    let mut app = AppState::new();
    app.theme = theme;
    app.apply(AppEvent::Sessions(vec![root_session(None)]));
    app.selected = 0;
    app.apply(AppEvent::Input(Event::Key(KeyEvent::new(
        KeyCode::Enter,
        KeyModifiers::empty(),
    ))));
    app.apply(AppEvent::TranscriptLoaded(
        ROOT.into(),
        vec![user_message()],
    ));
    app.focus = Focus::Composer;
    app
}

fn usage() -> serde_json::Value {
    serde_json::json!({
        "own": { "costUsd": 0.0123, "tokens": { "inputTokens": 10, "outputTokens": 5,
            "reasoningTokens": 0, "cacheReadTokens": 0, "cacheWriteTokens": 0 } },
        "subtree": { "costUsd": 0.0456, "tokens": { "inputTokens": 30, "outputTokens": 15,
            "reasoningTokens": 0, "cacheReadTokens": 0, "cacheWriteTokens": 0 } },
        "byPersona": [
            { "persona": "build", "costUsd": 0.0123, "tokens": { "inputTokens": 10,
                "outputTokens": 5, "reasoningTokens": 0, "cacheReadTokens": 0, "cacheWriteTokens": 0 } },
            { "persona": "explore", "costUsd": 0.0333, "tokens": { "inputTokens": 20,
                "outputTokens": 10, "reasoningTokens": 0, "cacheReadTokens": 0, "cacheWriteTokens": 0 } }
        ]
    })
}

fn with_tree(app: &mut AppState) {
    let list: ellmgate_engine_api::sub_agent::SubAgentRunList = serde_json::from_str(include_str!(
        "../../../../engine-api-rs/tests/fixtures/SubAgentRunList.tree.json"
    ))
    .expect("tree fixture");
    app.apply(AppEvent::Harness(HarnessEvent::SubAgents {
        session_id: ROOT.into(),
        runs: list.data,
    }));
}

fn progress(lesson: bool) -> AppEvent {
    let mut data = serde_json::json!({
        "sessionId": ROOT, "loopId": "lp_1", "phase": "probing",
        "probes": [
            { "index": 0, "sessionId": "p0", "status": "finished", "costUsd": 0.12 },
            { "index": 1, "sessionId": "p1", "status": "running", "costUsd": 0.04 }
        ],
        "costUsd": 0.16, "ceilingUsd": 2.0
    });
    if lesson {
        data["pendingLesson"] = serde_json::json!({
            "id": "ls_1", "workspacePath": "/w", "persona": "build",
            "kind": "read_failing_test_first", "note": "Read the failing test before changing code.",
            "status": "pending",
            "evidence": { "loopId": "lp_1", "sessionId": "p1", "candidate": 1 },
            "provenance": { "persona": "build", "harnessVersion": 1, "providerId": "p",
                "modelId": "m", "recordedAt": "2026-12-18T01:30:00.000Z" },
            "createdAt": "2026-12-18T01:30:00.000Z", "expiresAt": "2027-01-18T01:30:00.000Z",
            "wins": 0, "losses": 0, "retired": false
        });
    }
    server("improvement.progress", data)
}

fn ctrl(letter: char) -> AppEvent {
    AppEvent::Input(Event::Key(KeyEvent::new(
        KeyCode::Char(letter),
        KeyModifiers::CONTROL,
    )))
}

fn themes() -> [Theme; 2] {
    [Theme::dusk(), Theme::light()]
}

fn question(extra: serde_json::Value) -> AppEvent {
    let mut question = serde_json::json!({
        "id": "q1", "sessionId": "sn_child", "rootSessionId": ROOT, "agent": "explore",
        "items": [{ "text": "Which folder?", "heading": "F",
            "choices": [{ "label": "a", "description": "" }] }]
    });
    if let (Some(base), Some(more)) = (question.as_object_mut(), extra.as_object()) {
        base.extend(more.clone());
    }
    server(
        "question.requested",
        serde_json::json!({ "question": question }),
    )
}

#[test]
fn the_sidebar_shows_the_sub_agent_tree_with_status_and_cost() {
    for theme in themes() {
        let mut app = opened(theme);
        with_tree(&mut app);
        let text = render(&mut app, 140, 40);
        assert!(text.contains("AGENTS  3 · 1 waiting"), "{text}");
        assert!(text.contains("⚠ general · Fix the"), "{text}");
        assert!(text.contains("  ✔ explore · Find"), "{text}");
        assert!(text.contains("$0.0200"), "{text}");
    }
}

#[test]
fn the_sub_agent_picker_lists_scope_and_cost() {
    let mut app = opened(Theme::dusk());
    with_tree(&mut app);
    app.apply(ctrl('t'));
    let text = render(&mut app, 120, 30);
    assert!(text.contains("sub-agents · Enter opens"), "{text}");
    assert!(text.contains("waiting on you · $0.0200"), "{text}");
    assert!(text.contains("Improvement attempt 1"), "{text}");
}

#[test]
fn the_sidebar_and_footer_show_own_subtree_and_persona_cost() {
    let mut app = opened(Theme::dusk());
    app.apply(AppEvent::SessionRefreshed(root_session(Some(usage()))));
    let text = render(&mut app, 140, 40);
    assert!(text.contains("COST  $0.0123 own"), "{text}");
    assert!(text.contains("$0.0456 total"), "{text}");
    assert!(text.contains("explore       $0.0333"), "{text}");
}

#[test]
fn a_trigger_result_renders_inline_in_the_conversation() {
    for theme in themes() {
        let mut app = opened(theme);
        app.apply(server(
            "harness.trigger.ran",
            serde_json::json!({
                "resultId": "tr_live", "sessionId": ROOT, "event": "before_finish",
                "action": "run_script", "name": "lint", "outcome": "failed", "exitCode": 2
            }),
        ));
        let text = render(&mut app, 100, 30);
        assert!(
            text.contains("⚑ ✖ Check `lint` failed (exit 2) · before finishing"),
            "{text}"
        );
    }
}

fn stored_result(fields: serde_json::Value) -> ellmgate_client::ListedTriggerResult {
    let mut value = serde_json::json!({
        "sessionId": ROOT, "event": "before_finish", "action": "run_script",
        "name": "lint", "outcome": "failed", "exitCode": 2
    });
    if let (Some(base), Some(more)) = (value.as_object_mut(), fields.as_object()) {
        base.extend(more.clone());
    }
    serde_json::from_value(value).expect("trigger result")
}

#[test]
fn earlier_trigger_results_render_inline_once_beside_a_live_copy() {
    for theme in themes() {
        let mut app = opened(theme);
        app.apply(server(
            "harness.trigger.ran",
            serde_json::json!({
                "resultId": "tr_live", "sessionId": ROOT, "event": "before_finish",
                "action": "run_script", "name": "lint", "outcome": "failed", "exitCode": 2
            }),
        ));
        app.apply(AppEvent::Harness(HarnessEvent::TriggerResults {
            session_id: ROOT.into(),
            results: vec![
                stored_result(serde_json::json!({
                    "resultId": "tr_old", "name": "stale-check",
                    "createdAt": "2024-11-14T02:00:00.000Z"
                })),
                stored_result(serde_json::json!({
                    "resultId": "tr_unreadable", "name": "unreadable-check",
                    "createdAt": "soon"
                })),
                stored_result(serde_json::json!({
                    "resultId": "tr_review", "sessionId": "sn_child", "rootSessionId": ROOT,
                    "action": "delegate_check", "name": "code-review", "outcome": "delegated",
                    "exitCode": null, "event": "file_changed", "childSessionId": "sn_review",
                    "createdAt": "2024-11-14T02:07:00.000Z", "messageId": "msg_in_the_child"
                })),
                stored_result(serde_json::json!({
                    "resultId": "tr_live", "createdAt": "2024-11-14T02:07:05.000Z",
                    "messageId": "msg_u"
                })),
            ],
        }));
        let text = render(&mut app, 180, 30);
        assert_eq!(
            text.matches("⚑ ✖ Check `lint` failed (exit 2) · before finishing")
                .count(),
            1,
            "{text}"
        );
        assert!(
            text.contains(
                "⚑ → Reviewer `code-review` started a reviewer sub-agent · after a file changed · in a sub-agent"
            ),
            "{text}"
        );
        assert!(!text.contains("stale-check"), "{text}");
        assert!(!text.contains("unreadable-check"), "{text}");
    }
}

fn offering(theme: Theme, offered: bool) -> AppState {
    let mut app = opened(theme);
    let build: ellmgate_engine_api::catalog::AgentProfile =
        serde_json::from_value(serde_json::json!({
            "name": "build", "mode": "primary", "isDefault": true,
            "improvementOffered": offered, "toolRules": []
        }))
        .expect("agent profile");
    app.apply(AppEvent::Agents(vec![build]));
    app
}

fn typed_slash_menu(mut app: AppState) -> String {
    app.focus = Focus::Composer;
    for ch in "/impr".chars() {
        app.apply(AppEvent::Input(Event::Key(KeyEvent::new(
            KeyCode::Char(ch),
            KeyModifiers::empty(),
        ))));
    }
    render(&mut app, 100, 30)
}

const IMPROVE_ROW: &str = "Run a task through the improvement loop";

#[test]
fn improve_is_offered_in_the_slash_menu_only_when_the_persona_offers_it() {
    for theme in themes() {
        let offered = typed_slash_menu(offering(theme, true));
        assert!(offered.contains(IMPROVE_ROW), "{offered}");
        let hidden = typed_slash_menu(offering(theme, false));
        assert!(!hidden.contains(IMPROVE_ROW), "{hidden}");
    }
}

#[test]
fn improve_leaves_the_slash_menu_while_a_loop_runs_in_the_chat() {
    for theme in themes() {
        let mut app = offering(theme, true);
        app.apply(progress(false));
        let text = typed_slash_menu(app);
        assert!(!text.contains(IMPROVE_ROW), "{text}");
    }
}

#[test]
fn the_improvement_card_shows_phase_attempts_and_spend() {
    for theme in themes() {
        let mut app = opened(theme);
        app.apply(progress(false));
        let text = render(&mut app, 100, 30);
        assert!(
            text.contains("improving · trying attempts · $0.1600 of $2.00"),
            "{text}"
        );
        assert!(
            text.contains("base attempt ✔ finished $0.1200 · attempt 1 ▸ running $0.0400"),
            "{text}"
        );
    }
}

#[test]
fn a_pending_lesson_offers_keep_or_discard() {
    let mut app = opened(Theme::dusk());
    app.apply(progress(true));
    let text = render(&mut app, 100, 30);
    assert!(text.contains("Ctrl+L keep or discard"), "{text}");
    assert!(text.contains("lesson Read the failing test"), "{text}");
    app.apply(ctrl('l'));
    let modal = render(&mut app, 100, 30);
    assert!(
        modal.contains("lesson from the improvement loop"),
        "{modal}"
    );
    assert!(modal.contains("[k] keep it for later turns"), "{modal}");
    assert!(modal.contains("[d] discard it"), "{modal}");
}

#[test]
fn a_harness_check_approval_is_labelled_honestly() {
    let mut app = opened(Theme::dusk());
    app.apply(server(
        "approval.requested",
        serde_json::json!({ "approval": {
            "id": "ap_1", "sessionId": ROOT, "permission": "bash", "patterns": ["npm run lint"],
            "metadata": { "mcp": false, "severity": "normal", "sessionApproval": false },
            "alwaysPatterns": [], "allowForSession": false,
            "harnessCheck": { "script": "lint", "event": "before_finish" }
        }}),
    ));
    let text = render(&mut app, 100, 30);
    assert!(
        text.contains("Harness check `lint` before finishing"),
        "{text}"
    );
    assert!(text.contains("npm run lint"), "{text}");
}

#[test]
fn a_reviewers_waiting_card_is_labelled_and_counted() {
    let mut app = opened(Theme::dusk());
    app.apply(question(serde_json::json!({
        "agent": "code-review",
        "harnessCheckSubAgent": { "persona": "code-review", "event": "file_changed" }
    })));
    let text = render(&mut app, 120, 30);
    assert!(text.contains("waiting on you · Ctrl+L answer"), "{text}");
    assert!(
        text.contains("Sub-agent `code-review` started by a harness check after a file changed"),
        "{text}"
    );
    assert!(text.contains("Which folder?"), "{text}");
    assert!(text.contains("1 waiting · Ctrl+L"), "{text}");
}

#[test]
fn a_hostile_label_never_reaches_the_screen_as_control_text() {
    let mut app = opened(Theme::dusk());
    app.apply(server(
        "approval.requested",
        serde_json::json!({ "approval": {
            "id": "ap_1", "sessionId": ROOT, "permission": "bash", "patterns": ["make"],
            "metadata": { "mcp": false, "severity": "normal", "sessionApproval": false },
            "alwaysPatterns": [], "allowForSession": false,
            "harnessCheck": { "script": "li\u{1b}]0;pwned\u{7}nt", "event": "check_failed" }
        }}),
    ));
    let text = render(&mut app, 100, 30);
    assert!(
        text.contains("Harness check `lint` after a check failed"),
        "{text}"
    );
    assert!(!text.contains("pwned"), "{text}");
}

#[test]
fn an_opened_card_says_tab_puts_it_back() {
    let mut app = opened(Theme::dusk());
    app.apply(server(
        "approval.requested",
        serde_json::json!({ "approval": {
            "id": "ap_1", "sessionId": "sn_child", "rootSessionId": ROOT, "agent": "explore",
            "probe": { "loopId": "lp_1", "index": 2 },
            "permission": "bash", "patterns": ["cargo test"],
            "metadata": { "mcp": false, "severity": "normal", "sessionApproval": false },
            "alwaysPatterns": [], "allowForSession": false
        }}),
    ));
    app.apply(ctrl('l'));
    let text = render(&mut app, 120, 30);
    assert!(text.contains("permission required"), "{text}");
    assert!(text.contains("Improvement attempt 2"), "{text}");
    assert!(text.contains("Tab later"), "{text}");
}

#[test]
fn a_short_terminal_drops_the_dock_but_keeps_the_footer_count() {
    let mut app = opened(Theme::dusk());
    app.apply(question(serde_json::json!({})));
    let text = render(&mut app, 100, 14);
    assert!(!text.contains("Which folder?"), "{text}");
    assert!(text.contains("1 waiting · Ctrl+L"), "{text}");
}
