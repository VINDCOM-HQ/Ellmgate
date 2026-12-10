use ellmgate_engine_api::EventFrame;
use ellmgate_engine_api::message::SessionMessage;
use ellmgate_engine_api::session::{AgentSession, BackgroundProcess};
use ellmgate_tui_core::state::ConfigState;
use ratatui::crossterm::event::{Event, KeyCode, KeyEvent, KeyModifiers};
use ratatui::{Terminal, backend::TestBackend, buffer::Buffer};

use crate::state::{AppEvent, AppState, Focus};
use ellmgate_engine_api::settings::{
    CompactionSettings, EffectiveSettings, ElevatedExecutionMode, ExecutionStatus, PrivilegeKind,
};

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

fn key(code: KeyCode) -> AppEvent {
    AppEvent::Input(Event::Key(KeyEvent::new(code, KeyModifiers::empty())))
}

fn session(hold: Option<serde_json::Value>) -> AgentSession {
    let mut value = serde_json::json!({
        "id": SESSION,
        "workspaceId": "ws_1",
        "workspacePath": "/abs/path",
        "slug": "calm-heron",
        "title": "Clean the build",
        "engineVersion": "0.1.0",
        "createdAt": "2024-11-14T02:06:40.000Z",
        "updatedAt": "2024-11-14T02:07:10.000Z"
    });
    if let (Some(hold), Some(object)) = (hold, value.as_object_mut()) {
        object.insert("policyHold".into(), hold);
    }
    serde_json::from_value(value).expect("session")
}

fn opened(messages: Vec<SessionMessage>, hold: Option<serde_json::Value>) -> AppState {
    let mut app = AppState::new();
    app.apply(AppEvent::Sessions(vec![session(hold)]));
    app.selected = 0;
    app.apply(key(KeyCode::Enter));
    app.apply(AppEvent::TranscriptLoaded(SESSION.into(), messages));
    app.focus = Focus::Composer;
    app
}

fn session_limit_hold() -> serde_json::Value {
    serde_json::json!({
        "class": "file_delete",
        "heldAt": "2024-11-14T02:07:10.000Z",
        "reason": "session_limit",
        "acknowledgementRequired": true
    })
}

fn approval(allow_for_session: bool) -> AppEvent {
    engine_event(
        "approval.requested",
        serde_json::json!({
            "approval": {
                "id": "ap_1",
                "sessionId": SESSION,
                "permission": "bash",
                "patterns": ["rm -rf build"],
                "metadata": {"mcp": false, "severity": "normal", "sessionApproval": allow_for_session},
                "alwaysPatterns": if allow_for_session { serde_json::json!(["rm -rf build"]) } else { serde_json::json!([]) },
                "allowForSession": allow_for_session
            }
        }),
    )
}

fn stopped_reply(finish_reason: &str) -> SessionMessage {
    stopped_reply_for(finish_reason, "file_delete")
}

fn stopped_reply_for(finish_reason: &str, class: &str) -> SessionMessage {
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
                "policyDetail": "Your organisation's policy does not allow bash \"rm *\".",
                "startedAt": "2024-11-14T02:06:41.000Z",
                "endedAt": "2024-11-14T02:06:41.010Z"
            }
        }]
    }))
    .expect("reply")
}

#[test]
fn an_ask_every_time_prompt_offers_no_session_option() {
    let mut app = opened(Vec::new(), None);
    app.apply(approval(false));
    let text = screen_text(&render(&mut app, 120, 36));
    assert!(text.contains("[y] allow once"), "{text}");
    assert!(text.contains("[d] reject with reason"), "{text}");
    assert!(text.contains("[n] reject"), "{text}");
    assert!(!text.contains("this session"), "{text}");
    assert!(!text.contains("[a]"), "{text}");
    assert!(text.contains("y/d/n shortcuts"), "{text}");
    assert!(text.contains("y allow once · n reject"), "{text}");
    assert!(!text.contains("approval every time"), "{text}");
}

#[test]
fn a_plain_ask_offers_this_exact_command_for_this_session() {
    let mut app = opened(Vec::new(), None);
    app.apply(approval(true));
    let text = screen_text(&render(&mut app, 120, 36));
    assert!(
        text.contains("[a] allow this exact command for this session"),
        "{text}"
    );
    assert!(text.contains("y/a/d/n shortcuts"), "{text}");
    app.apply(key(KeyCode::Char('a')));
    let confirm = screen_text(&render(&mut app, 120, 36));
    assert!(
        confirm.contains("Allow only this exact command for the rest of this"),
        "{confirm}"
    );
    assert!(confirm.contains("  rm -rf build"), "{confirm}");
    assert!(
        confirm.contains("Anything else still asks you first."),
        "{confirm}"
    );
}

#[test]
fn a_refused_session_approval_comes_back_without_the_option_and_without_a_toast() {
    let mut app = opened(Vec::new(), None);
    app.apply(approval(true));
    app.apply(key(KeyCode::Char('a')));
    app.apply(key(KeyCode::Char('y')));
    app.apply(AppEvent::SessionApprovalRefused(String::from("ap_1")));
    let text = screen_text(&render(&mut app, 120, 36));
    assert!(text.contains("permission required"), "{text}");
    assert!(!text.contains("this session"), "{text}");
    assert!(!text.contains("administrator"), "{text}");
}

#[test]
fn a_turn_the_policy_ended_shows_the_class_inline_and_never_the_rule() {
    let mut app = opened(vec![stopped_reply("policy_blocked")], None);
    let text = screen_text(&render(&mut app, 140, 40));
    assert!(
        text.contains("stopped by your organisation's policy"),
        "{text}"
    );
    assert!(
        text.contains("Your organisation's policy blocked deleting files. The agent stopped so"),
        "{text}"
    );
    assert!(!text.contains("does not allow"), "{text}");
    assert!(!text.contains("rm *"), "{text}");
}

#[test]
fn a_turn_ended_at_the_block_limit_says_it_was_blocked_again() {
    let mut app = opened(vec![stopped_reply("policy_block_limit")], None);
    let text = screen_text(&render(&mut app, 140, 40));
    assert!(
        text.contains("Your organisation's policy blocked deleting files again, so the agent"),
        "{text}"
    );
}

#[test]
fn a_session_limit_hold_shows_retry_and_continue_above_the_prompt() {
    let mut app = opened(Vec::new(), Some(session_limit_hold()));
    let buffer = render(&mut app, 140, 40);
    let text = screen_text(&buffer);
    assert!(
        text.contains("Paused by your organisation's policy"),
        "{text}"
    );
    assert!(
        text.contains("blocked deleting files several times in"),
        "{text}"
    );
    assert!(text.contains("[r] Retry"), "{text}");
    assert!(text.contains("[c] Continue without it"), "{text}");
    let retry = text.find("[r] Retry").expect("retry");
    let continue_at = text.find("[c] Continue without it").expect("continue");
    assert!(retry < continue_at, "{text}");
    assert!(text.contains("POLICY HOLD"), "{text}");
    assert!(text.contains("r retry · c continue · esc review"), "{text}");
}

#[test]
fn hiding_the_hold_keeps_the_footer_marker() {
    let mut app = opened(Vec::new(), Some(session_limit_hold()));
    app.apply(key(KeyCode::Esc));
    let text = screen_text(&render(&mut app, 140, 40));
    assert!(!text.contains("[r] Retry"), "{text}");
    assert!(text.contains("POLICY HOLD"), "{text}");
    assert!(text.contains("sending paused"), "{text}");
}

#[test]
fn an_engine_update_requirement_blocks_with_the_fixed_message_and_no_retry() {
    let mut app = opened(Vec::new(), None);
    app.apply(AppEvent::EngineUpdateRequired);
    assert_eq!(app.config_state, ConfigState::EngineUpdateRequired);
    let text = screen_text(&render(&mut app, 120, 36));
    assert!(text.contains("Update required"), "{text}");
    assert!(
        text.contains("Your organisation's policy needs a newer version of Ellmgate."),
        "{text}"
    );
    assert!(text.contains("Ask your IT team"), "{text}");
    assert!(text.contains("to update it."), "{text}");
    assert!(!text.contains("retry"), "{text}");
}

#[test]
fn the_background_process_list_shows_the_count_and_each_process() {
    let mut app = opened(Vec::new(), None);
    app.apply(AppEvent::BackgroundProcesses {
        session_id: SESSION.into(),
        processes: vec![BackgroundProcess {
            id: String::from("bp_1"),
            session_id: SESSION.into(),
            pid: 41872,
            description: String::from("Start the dev server"),
            started_at: ellmgate_engine_api::Timestamp::from_millis(1),
        }],
    });
    let text = screen_text(&render(&mut app, 120, 36));
    assert!(text.contains("background processes (1)"), "{text}");
    assert!(text.contains("Start the dev server"), "{text}");
    assert!(text.contains("pid 41872"), "{text}");
    app.apply(key(KeyCode::Enter));
    let confirm = screen_text(&render(&mut app, 120, 36));
    assert!(confirm.contains("stop background process"), "{confirm}");
    assert!(confirm.contains("Start the dev server"), "{confirm}");
}

#[test]
fn the_help_panel_lists_the_processes_key_and_the_session_option() {
    let mut app = AppState::new();
    app.overlay = Some(crate::dialog::Overlay::Help);
    let text = screen_text(&render(&mut app, 160, 60));
    assert!(text.contains("Ctrl+O"), "{text}");
    assert!(
        text.contains("this exact command for this session"),
        "{text}"
    );
    assert!(text.contains("/processes"), "{text}");
}

fn engine_settings(elevated: bool, effective: ElevatedExecutionMode) -> AppEvent {
    AppEvent::EngineConfig(EffectiveSettings {
        default_model: None,
        compaction: CompactionSettings::default(),
        session_exports: None,
        effort_policy: None,
        logging: None,
        execution: ExecutionStatus {
            elevated,
            kinds: vec![PrivilegeKind::Administrators],
            effective,
        },
    })
}

#[test]
fn a_turn_the_policy_ended_offers_retry_then_continue_above_the_prompt() {
    let mut app = opened(vec![stopped_reply("policy_blocked")], None);
    let text = screen_text(&render(&mut app, 140, 40));
    assert!(text.contains("Organisation policy"), "{text}");
    assert!(text.contains("[r] Retry"), "{text}");
    assert!(text.contains("[c] Continue without it"), "{text}");
    let retry = text.find("[r] Retry").expect("retry");
    let continue_at = text.find("[c] Continue without it").expect("continue");
    assert!(retry < continue_at, "{text}");
    assert!(text.contains("r retry · c continue · esc review"), "{text}");
    assert!(!text.contains("POLICY HOLD"), "{text}");
    assert!(!text.contains("rm *"), "{text}");
}

#[test]
fn a_turn_ended_at_the_block_limit_shows_no_choices() {
    let mut app = opened(vec![stopped_reply("policy_block_limit")], None);
    let text = screen_text(&render(&mut app, 140, 40));
    assert!(!text.contains("[r] Retry"), "{text}");
    assert!(!text.contains("[c] Continue without it"), "{text}");
}

#[test]
fn an_elevated_refusal_offers_only_continue_while_the_engine_refuses() {
    let mut app = opened(
        vec![stopped_reply_for("policy_blocked", "elevated_execution")],
        None,
    );
    app.apply(engine_settings(true, ElevatedExecutionMode::Refuse));
    let text = screen_text(&render(&mut app, 140, 40));
    assert!(text.contains("[c] Continue without it"), "{text}");
    assert!(!text.contains("[r] Retry"), "{text}");
    assert!(text.contains("c continue · esc review"), "{text}");
    assert!(!text.contains("r retry"), "{text}");
}

#[test]
fn an_elevated_engine_the_organisation_refuses_shows_a_persistent_banner() {
    let mut app = opened(Vec::new(), None);
    app.apply(engine_settings(true, ElevatedExecutionMode::Refuse));
    let text = screen_text(&render(&mut app, 140, 40));
    assert!(text.contains("Running with administrator rights"), "{text}");
    assert!(
        text.contains("so your organisation has turned off commands and local"),
        "{text}"
    );
    assert!(
        text.contains("Close Ellmgate and start it as a normal user."),
        "{text}"
    );
    app.apply(key(KeyCode::Esc));
    let again = screen_text(&render(&mut app, 140, 40));
    assert!(
        again.contains("Running with administrator rights"),
        "{again}"
    );
}

#[test]
fn allow_with_approval_and_allow_show_what_the_organisation_allows() {
    let mut app = opened(Vec::new(), None);
    app.apply(engine_settings(true, ElevatedExecutionMode::Approve));
    let approve = screen_text(&render(&mut app, 160, 40));
    assert!(approve.contains("tool call asks you first."), "{approve}");
    app.apply(engine_settings(true, ElevatedExecutionMode::Allow));
    let allow = screen_text(&render(&mut app, 160, 40));
    assert!(allow.contains("to run with those rights."), "{allow}");
}

#[test]
fn a_normal_engine_shows_no_banner() {
    let mut app = opened(Vec::new(), None);
    app.apply(engine_settings(false, ElevatedExecutionMode::Refuse));
    let text = screen_text(&render(&mut app, 140, 40));
    assert!(!text.contains("administrator rights"), "{text}");
}
