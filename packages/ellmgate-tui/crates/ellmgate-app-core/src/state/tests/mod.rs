use super::*;
use crossterm::event::MouseEvent;
use ellmgate_engine_api::catalog::AgentProfile;
use ellmgate_engine_api::session::AgentSession;

fn key(code: KeyCode) -> AppEvent {
    AppEvent::Input(Event::Key(ratatui::crossterm::event::KeyEvent::new(
        code,
        KeyModifiers::empty(),
    )))
}

fn mouse_scroll(kind: MouseEventKind) -> AppEvent {
    AppEvent::Input(Event::Mouse(ratatui::crossterm::event::MouseEvent {
        kind,
        column: 1,
        row: 1,
        modifiers: KeyModifiers::empty(),
    }))
}

fn engine_event(name: &str, data: serde_json::Value) -> EngineEvent {
    crate::test_support::event(name, data)
}

fn session(id: &str) -> AgentSession {
    crate::test_support::session(id)
}

fn open(app: &mut AppState, id: &str) {
    app.apply(AppEvent::Sessions(vec![session(id)]));
    app.selected = 0;
    app.apply(key(KeyCode::Enter));
    app.apply(AppEvent::TranscriptLoaded(id.into(), Vec::new()));
}

fn ctrl(code: KeyCode) -> AppEvent {
    AppEvent::Input(Event::Key(ratatui::crossterm::event::KeyEvent::new(
        code,
        KeyModifiers::CONTROL,
    )))
}

fn shift(code: KeyCode) -> AppEvent {
    AppEvent::Input(Event::Key(ratatui::crossterm::event::KeyEvent::new(
        code,
        KeyModifiers::SHIFT,
    )))
}

fn agent(name: &str, mode: &str, hidden: bool) -> AgentProfile {
    serde_json::from_value(serde_json::json!({
        "name": name,
        "mode": mode,
        "hidden": hidden,
        "toolRules": [],
        "options": {}
    }))
    .unwrap()
}

fn part_event(session: &str) -> AppEvent {
    AppEvent::Server(engine_event(
        "message.block.changed",
        serde_json::json!({
            "block": {"id":"p1","type":"text","messageId":"m1","sessionId":session,"order":1,"text":"streamed"}
        }),
    ))
}

fn perm_asked(id: &str, session: &str) -> AppEvent {
    AppEvent::Server(engine_event(
        "approval.requested",
        serde_json::json!({
            "approval": {"id":id,"sessionId":session,"permission":"bash","patterns":["rm -rf /tmp/x"],"metadata":{"mcp":false,"severity":"normal","sessionApproval":true},"alwaysPatterns":["rm -rf /tmp/x"],"allowForSession":true}
        }),
    ))
}

fn question_asked(id: &str) -> AppEvent {
    AppEvent::Server(engine_event(
        "question.requested",
        serde_json::json!({
            "question": {"id":id,"sessionId":"s","items":[{"text":"Pick one","heading":"H","allowMultiple":false,
                "choices":[{"label":"Yes","description":""},{"label":"No","description":""}]}]}
        }),
    ))
}

fn status_event(session: &str, kind: &str) -> AppEvent {
    let status = match kind {
        "retry" => "retrying",
        other => other,
    };
    let mut activity = serde_json::json!({"status": status, "sessionId": session});
    if status == "retrying" {
        activity["attempt"] = serde_json::json!(1);
        activity["message"] = serde_json::json!("retrying");
        activity["nextAttemptAt"] = serde_json::json!(0);
    }
    AppEvent::Server(engine_event(
        "session.activity.changed",
        serde_json::json!({ "activity": activity }),
    ))
}

const CONTEXT_POLICY_FIXTURES: &str =
    include_str!("../../../../../../platform-core/src/schemas/context-policy-fixtures.json");

fn context_policy_message(key: &str) -> String {
    let fixtures: serde_json::Value =
        serde_json::from_str(CONTEXT_POLICY_FIXTURES).expect("fixtures parse");
    fixtures["messages"][key]
        .as_str()
        .unwrap_or_default()
        .to_string()
}

fn server(json: &str) -> AppEvent {
    AppEvent::Server(crate::test_support::frame(json))
}

fn open_with_user_message(app: &mut AppState, id: &str) {
    app.apply(AppEvent::Sessions(vec![session(id)]));
    app.selected = 0;
    app.apply(key(KeyCode::Enter));
    let messages = vec![crate::test_support::user("msg_u", id, 1, "hi")];
    app.apply(AppEvent::TranscriptLoaded(id.into(), messages));
}

fn open_with_reply(app: &mut AppState, id: &str) {
    app.apply(AppEvent::Sessions(vec![session(id)]));
    app.selected = 0;
    app.apply(key(KeyCode::Enter));
    let messages = vec![
        crate::test_support::user("mu", id, 1, "hi"),
        crate::test_support::reply("ma", id, 2)
            .text("pa", "the answer is 42")
            .build(),
    ];
    app.apply(AppEvent::TranscriptLoaded(id.into(), messages));
}

fn materialize_selection(app: &mut AppState) {
    let theme = Theme::dusk();
    let ctx = crate::transcript::RenderContext {
        details: true,
        spinner: "•",
        pending_call_id: None,
        revert_message_id: None,
        diff_wrap: false,
        conceal: false,
        show_thinking: true,
        show_timestamps: false,
    };
    app.transcript
        .as_mut()
        .unwrap()
        .viewport_lines(80, 24, &theme, &ctx);
}

fn two_model_providers(app: &mut AppState) {
    let list = ellmgate_client::testing::catalog_named(&[(
        "anthropic",
        "Anthropic",
        &["claude-haiku", "claude-opus"] as &[&str],
    )]);
    app.apply(AppEvent::Providers(list));
}

fn child_session(id: &str, parent: &str) -> AgentSession {
    AgentSession {
        parent_id: Some(parent.to_string()),
        title: format!("child {id}"),
        ..crate::test_support::session(id)
    }
}

fn family(app: &mut AppState, current: &str) {
    app.apply(AppEvent::Sessions(vec![
        session("parent"),
        child_session("kid_a", "parent"),
        child_session("kid_b", "parent"),
    ]));
    app.loading = Some(current.to_string());
    app.apply(AppEvent::TranscriptLoaded(current.into(), Vec::new()));
}

fn community_config() -> AuthConfig {
    AuthConfig {
        admin_console_url: "http://localhost:5000".into(),
        idp_type: IdpType::Local,
        client_id: "ellmgate-tui".into(),
        discovery_url: None,
        tenant_id: None,
        scopes: Vec::new(),
        redirect_uri: "http://localhost:19284/auth/callback".into(),
        token_exchange: None,
    }
}

fn community_app() -> AppState {
    let mut app = AppState::new();
    app.auth_config = Some(community_config());
    app.auth_state = AuthState::InitialAuthRequired;
    app.overlay = Some(Overlay::Login(LoginState::browser()));
    app
}

fn user_tokens() -> UserTokens {
    UserTokens {
        access_token: "bearer".into(),
        refresh_token: None,
        id_token: Some("id".into()),
        expires_at_ms: 0,
        scope: None,
    }
}

mod attention_bell;
mod improve_offered;
mod improvement_loop;
mod part_1;
mod part_2;
mod part_3;
mod part_4;
mod part_5;
mod part_6;
mod part_7;
mod session_cost;
mod sub_agent_questions;
mod sub_agent_tree;
mod trigger_results;
