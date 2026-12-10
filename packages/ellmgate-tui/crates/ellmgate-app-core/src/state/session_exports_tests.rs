use super::*;
use crate::session_export::ShareStep;

const EXPORT_ID: &str = "0f8fad5b-d9cb-469f-a165-70867728950e";

fn key(code: KeyCode) -> AppEvent {
    AppEvent::Input(Event::Key(ratatui::crossterm::event::KeyEvent::new(
        code,
        KeyModifiers::empty(),
    )))
}

fn session_json(id: &str) -> AgentSession {
    AgentSession {
        title: String::from("Parser fix"),
        ..crate::test_support::session(id)
    }
}

fn open(app: &mut AppState, id: &str) {
    app.apply(AppEvent::Sessions(vec![session_json(id)]));
    app.selected = 0;
    app.apply(key(KeyCode::Enter));
    app.apply(AppEvent::TranscriptLoaded(id.into(), Vec::new()));
    app.focus = Focus::Composer;
}

fn enable(app: &mut AppState) {
    app.apply(AppEvent::EngineConfig(settings_with_policy(serde_json::json!({
            "enabled": true,
            "maxBundleBytes": 10485760,
            "defaultTtlDays": 30,
            "maxTtlDays": 90,
            "allowedPurposes": ["colleague", "support"],
            "audience": { "users": true, "roles": true, "departments": true, "includeSubDepartments": true },
            "supportRoleIds": [],
            "includeReasoning": false,
            "toolOutput": "truncated",
            "secretHandling": "redact",
            "ownerCanDelete": true,
            "adminContentAccess": "full"
    }))));
}

fn settings_with_policy(
    policy: serde_json::Value,
) -> ellmgate_engine_api::settings::EffectiveSettings {
    ellmgate_engine_api::settings::EffectiveSettings {
        default_model: None,
        compaction: ellmgate_engine_api::settings::CompactionSettings::default(),
        session_exports: Some(
            serde_json::from_value(policy).unwrap_or_else(|error| panic!("policy: {error}")),
        ),
        effort_policy: None,
        logging: None,
        execution: ellmgate_engine_api::settings::ExecutionStatus {
            elevated: false,
            kinds: Vec::new(),
            effective: ellmgate_engine_api::settings::ElevatedExecutionMode::Refuse,
        },
    }
}

fn type_text(app: &mut AppState, text: &str) {
    for ch in text.chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
}

fn run(app: &mut AppState, command: &str) -> Option<Effect> {
    type_text(app, command);
    app.apply(key(KeyCode::Enter))
}

fn slash_ids(app: &AppState) -> Vec<String> {
    app.slash_matches
        .iter()
        .map(|(id, _, _)| id.clone())
        .collect()
}

fn palette_ids(app: &AppState) -> Vec<String> {
    match &app.overlay {
        Some(Overlay::Commands(picker)) => {
            picker.items.iter().map(|item| item.id.clone()).collect()
        }
        _ => Vec::new(),
    }
}

#[test]
fn disabled_exports_hide_the_commands_from_autocomplete_and_palette() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    type_text(&mut app, "/sh");
    assert!(!slash_ids(&app).contains(&String::from("share")));
    app.apply(key(KeyCode::Esc));
    app.composer = composer::new_composer();
    type_text(&mut app, "/ex");
    assert!(!slash_ids(&app).contains(&String::from("exports")));
    app.composer = composer::new_composer();
    app.slash_query = None;
    app.open_command_palette();
    let ids = palette_ids(&app);
    assert!(ids.contains(&String::from("new")));
    for id in SESSION_EXPORT_COMMANDS {
        assert!(!ids.contains(&id.to_string()));
    }
}

#[test]
fn enabled_exports_show_the_commands() {
    let mut app = AppState::new();
    enable(&mut app);
    open(&mut app, "ses_1");
    type_text(&mut app, "/ex");
    assert!(slash_ids(&app).contains(&String::from("exports")));
    app.composer = composer::new_composer();
    app.slash_query = None;
    app.open_command_palette();
    let ids = palette_ids(&app);
    for id in SESSION_EXPORT_COMMANDS {
        assert!(ids.contains(&id.to_string()));
    }
}

#[test]
fn typing_a_disabled_command_explains_why() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    for command in ["/share", "/exports"] {
        assert!(run(&mut app, command).is_none());
        assert!(app.overlay.is_none());
        assert_eq!(
            app.toast.as_ref().map(|toast| toast.text.as_str()),
            Some(ellmgate_client::EXPORTS_DISABLED_MESSAGE)
        );
    }
}

#[test]
fn share_opens_the_dialog_and_searches_the_audience() {
    let mut app = AppState::new();
    enable(&mut app);
    open(&mut app, "ses_1");
    assert!(run(&mut app, "/share").is_none());
    assert!(matches!(app.overlay, Some(Overlay::Share(_))));
    let effect = app.apply(key(KeyCode::Enter));
    assert!(matches!(
        effect,
        Some(Effect::SessionExport(SessionExportEffect::SearchAudience { ref query })) if query.is_empty()
    ));
    if let Some(Overlay::Share(dialog)) = &app.overlay {
        assert_eq!(dialog.step, ShareStep::Audience);
        assert_eq!(dialog.session_id, "ses_1");
    }
    app.apply(key(KeyCode::Esc));
    app.apply(key(KeyCode::Esc));
    assert!(app.overlay.is_none());
}

#[test]
fn exports_opens_the_list_and_loads_mine() {
    let mut app = AppState::new();
    enable(&mut app);
    open(&mut app, "ses_1");
    let effect = run(&mut app, "/exports");
    assert!(matches!(
        effect,
        Some(Effect::SessionExport(SessionExportEffect::List {
            scope: ellmgate_client::ExportScope::Mine
        }))
    ));
    assert!(matches!(app.overlay, Some(Overlay::Exports(_))));
    let effect = app.apply(key(KeyCode::Tab));
    assert!(matches!(
        effect,
        Some(Effect::SessionExport(SessionExportEffect::List {
            scope: ellmgate_client::ExportScope::Shared
        }))
    ));
}

#[test]
fn a_disabled_response_from_the_engine_hides_the_commands() {
    let mut app = AppState::new();
    enable(&mut app);
    open(&mut app, "ses_1");
    run(&mut app, "/exports");
    app.apply(AppEvent::SessionExport(SessionExportEvent::Listed {
        scope: ellmgate_client::ExportScope::Mine,
        result: Err(SessionExportError::from_body(
            403,
            br#"{"error":{"code":"session_exports_disabled","message":"off","status":403}}"#,
        )),
    }));
    assert!(!app.session_exports_enabled());
    if let Some(Overlay::Exports(panel)) = &app.overlay {
        assert_eq!(
            panel.error.as_deref(),
            Some(ellmgate_client::EXPORTS_DISABLED_MESSAGE)
        );
    }
}

#[test]
fn import_is_not_a_command_and_exports_never_import() {
    let mut app = AppState::new();
    enable(&mut app);
    open(&mut app, "ses_1");
    type_text(&mut app, "/im");
    assert!(!slash_ids(&app).contains(&String::from("import")));
    app.composer = composer::new_composer();
    app.slash_query = None;
    assert!(!SESSION_EXPORT_COMMANDS.contains(&"import"));
    run(&mut app, "/exports");
    let recorded =
        include_str!("../../../../../sdk/contract/v1/exchanges/listSessionExports.mine.json");
    let exchange: serde_json::Value = serde_json::from_str(recorded).unwrap_or_default();
    let mut raw = exchange["response"]["body"].clone();
    raw["data"][0]["id"] = serde_json::json!(EXPORT_ID);
    raw["data"][0]["permissions"]["revoke"] = serde_json::json!(false);
    raw["data"][0]["permissions"]["import"] = serde_json::json!(true);
    let page: ellmgate_client::SessionExportList =
        serde_json::from_value(raw).unwrap_or_else(|_| panic!("page did not parse"));
    app.apply(AppEvent::SessionExport(SessionExportEvent::Listed {
        scope: ellmgate_client::ExportScope::Mine,
        result: Ok(page),
    }));
    assert!(app.apply(key(KeyCode::Char('i'))).is_none());
    assert!(app.apply(key(KeyCode::Enter)).is_none());
    assert!(app.apply(key(KeyCode::Char('y'))).is_none());
    assert!(matches!(&app.overlay, Some(Overlay::Exports(panel)) if panel.confirm.is_none()));
}

#[test]
fn leave_ask_mode_is_not_a_command() {
    let mut app = AppState::new();
    open(&mut app, "ses_1");
    app.open_command_palette();
    assert!(!palette_ids(&app).contains(&String::from("leave-ask-mode")));
}
