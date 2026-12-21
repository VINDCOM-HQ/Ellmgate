use ellmgate_engine_api::EventFrame;
use ellmgate_engine_api::session::AgentSession;
use ratatui::crossterm::event::{Event, KeyCode, KeyEvent, KeyModifiers};
use ratatui::{Terminal, backend::TestBackend};

use crate::state::{AppEvent, AppState, Focus};

const ROOT: &str = "ses_root";
const CHILD: &str = "ses_child";
const LABEL: &str = "Asked by the explore sub-agent";

fn screen(app: &mut AppState) -> String {
    let mut terminal = Terminal::new(TestBackend::new(100, 30)).expect("terminal");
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

fn opened_root() -> AppState {
    let session: AgentSession = serde_json::from_value(serde_json::json!({
        "id": ROOT,
        "workspaceId": "ws_1",
        "workspacePath": "/abs/path",
        "slug": "calm-heron",
        "title": "Map the fixtures",
        "engineVersion": "0.1.0",
        "createdAt": "2024-11-14T02:06:40.000Z",
        "updatedAt": "2024-11-14T02:07:10.000Z"
    }))
    .expect("session");
    let mut app = AppState::new();
    app.apply(AppEvent::Sessions(vec![session]));
    app.selected = 0;
    app.apply(AppEvent::Input(Event::Key(KeyEvent::new(
        KeyCode::Enter,
        KeyModifiers::empty(),
    ))));
    app.apply(AppEvent::TranscriptLoaded(ROOT.into(), Vec::new()));
    app.focus = Focus::Composer;
    app
}

fn sub_agent_question(root: &str) -> AppEvent {
    server(
        "question.requested",
        serde_json::json!({ "question": {
            "id": "que_1",
            "sessionId": CHILD,
            "rootSessionId": root,
            "agent": "explore",
            "items": [{ "text": "Which folder holds the fixtures?", "heading": "Fixtures",
                "choices": [{ "label": "tests", "description": "" }] }]
        }}),
    )
}

#[test]
fn a_sub_agent_question_shows_in_its_root_session_labelled_with_the_agent() {
    let mut app = opened_root();
    app.apply(sub_agent_question(ROOT));
    let text = screen(&mut app);
    assert!(text.contains("Which folder holds the fixtures?"), "{text}");
    assert!(text.contains(LABEL), "{text}");
}

#[test]
fn another_conversations_sub_agent_question_stays_out_of_this_session() {
    let mut app = opened_root();
    app.apply(sub_agent_question("ses_other"));
    let text = screen(&mut app);
    assert!(!text.contains("Which folder holds the fixtures?"), "{text}");
    assert!(app.active_question().is_none());
}

#[test]
fn a_sub_agent_approval_names_the_asking_agent() {
    let mut app = opened_root();
    app.apply(server(
        "approval.requested",
        serde_json::json!({ "approval": {
            "id": "ap_1",
            "sessionId": CHILD,
            "rootSessionId": ROOT,
            "agent": "explore",
            "permission": "bash",
            "patterns": ["git log"],
            "metadata": { "mcp": false, "severity": "normal", "sessionApproval": false },
            "alwaysPatterns": [],
            "allowForSession": false
        }}),
    ));
    let text = screen(&mut app);
    assert!(text.contains("git log"), "{text}");
    assert!(text.contains(LABEL), "{text}");
}

#[test]
fn the_open_sessions_own_approval_has_no_sub_agent_label() {
    let mut app = opened_root();
    app.apply(server(
        "approval.requested",
        serde_json::json!({ "approval": {
            "id": "ap_2",
            "sessionId": ROOT,
            "permission": "bash",
            "patterns": ["git status"],
            "metadata": { "mcp": false, "severity": "normal", "sessionApproval": false },
            "alwaysPatterns": [],
            "allowForSession": false
        }}),
    ));
    let text = screen(&mut app);
    assert!(text.contains("git status"), "{text}");
    assert!(!text.contains("sub-agent"), "{text}");
}
