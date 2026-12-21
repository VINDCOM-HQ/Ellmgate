use super::*;

fn persona(name: &str, default: bool, offered: Option<bool>) -> AgentProfile {
    let mut value = serde_json::json!({
        "name": name,
        "mode": "primary",
        "isDefault": default,
        "toolRules": []
    });
    if let Some(offered) = offered {
        value["improvementOffered"] = serde_json::json!(offered);
    }
    serde_json::from_value(value).expect("agent profile")
}

fn catalog(app: &mut AppState) {
    app.apply(AppEvent::Agents(vec![
        persona("build", true, Some(true)),
        persona("review", false, Some(false)),
        persona("docs", false, None),
    ]));
}

fn slash_ids(app: &mut AppState, typed: &str) -> Vec<String> {
    app.composer = composer::new_composer();
    app.slash_query = None;
    app.focus = Focus::Composer;
    for ch in typed.chars() {
        app.apply(key(KeyCode::Char(ch)));
    }
    app.slash_matches
        .iter()
        .map(|(id, _, _)| id.clone())
        .collect()
}

fn palette_ids(app: &mut AppState) -> Vec<String> {
    app.open_command_palette();
    let ids = match &app.overlay {
        Some(Overlay::Commands(picker)) => {
            picker.items.iter().map(|item| item.id.clone()).collect()
        }
        _ => Vec::new(),
    };
    app.overlay = None;
    ids
}

fn improve_listed(app: &mut AppState) -> bool {
    let typed = slash_ids(app, "/impr").contains(&String::from("improve"));
    let palette = palette_ids(app).contains(&String::from("improve"));
    assert_eq!(typed, palette, "the menu and the palette agree");
    typed
}

#[test]
fn improve_is_listed_when_the_open_persona_offers_the_loop() {
    let mut app = AppState::new();
    catalog(&mut app);
    open(&mut app, "root");
    assert!(app.improvement_offered());
    assert!(improve_listed(&mut app));
}

#[test]
fn improve_is_hidden_for_a_persona_that_does_not_offer_the_loop() {
    let mut app = AppState::new();
    catalog(&mut app);
    open(&mut app, "root");
    app.selected_agent = Some(String::from("review"));
    assert!(!app.improvement_offered());
    assert!(!improve_listed(&mut app));
    app.selected_agent = Some(String::from("docs"));
    assert!(!improve_listed(&mut app));
}

#[test]
fn improve_is_hidden_without_an_open_session_or_a_known_persona() {
    let mut app = AppState::new();
    catalog(&mut app);
    assert!(!app.improvement_offered());
    let mut unknown = AppState::new();
    open(&mut unknown, "root");
    assert!(!unknown.improvement_offered());
    assert!(!improve_listed(&mut unknown));
}

#[test]
fn typing_improve_for_a_persona_without_the_loop_explains_and_keeps_the_task() {
    let mut app = AppState::new();
    catalog(&mut app);
    open(&mut app, "root");
    app.selected_agent = Some(String::from("review"));
    let effect = app.run_command(crate::commands::CommandId::Improve, "fix the parser");
    assert!(effect.is_none());
    assert!(!app.is_current_busy());
    assert_eq!(
        app.toast.as_ref().map(|t| t.text.as_str()),
        Some(IMPROVEMENT_NOT_OFFERED_NOTICE)
    );
    assert_eq!(app.composer.lines().join(""), "fix the parser");
}

#[test]
fn lessons_stay_listed_whatever_the_persona() {
    let mut app = AppState::new();
    catalog(&mut app);
    open(&mut app, "root");
    app.selected_agent = Some(String::from("review"));
    assert!(slash_ids(&mut app, "/less").contains(&String::from("lessons")));
}

fn progress(session: &str, phase: &str) -> AppEvent {
    AppEvent::Server(engine_event(
        "improvement.progress",
        serde_json::json!({
            "sessionId": session, "loopId": "lp_1", "phase": phase,
            "probes": [], "costUsd": 0.0, "ceilingUsd": 2.0
        }),
    ))
}

#[test]
fn improve_is_hidden_in_a_sub_agent_session() {
    let mut app = AppState::new();
    catalog(&mut app);
    app.apply(AppEvent::Sessions(vec![
        session("root"),
        child_session("kid", "root"),
    ]));
    app.loading = Some(String::from("kid"));
    app.apply(AppEvent::TranscriptLoaded("kid".into(), Vec::new()));
    assert!(!app.improvement_offered());
    assert!(!improve_listed(&mut app));
    app.composer = composer::new_composer();
    let effect = app.run_command(crate::commands::CommandId::Improve, "fix the parser");
    assert!(effect.is_none());
    assert_eq!(
        app.toast.as_ref().map(|t| t.text.as_str()),
        Some(IMPROVEMENT_SUB_AGENT_NOTICE)
    );
    assert_eq!(app.composer.lines().join(""), "fix the parser");
}

#[test]
fn improve_is_hidden_while_a_loop_runs_in_the_chat_and_back_when_it_finishes() {
    let mut app = AppState::new();
    catalog(&mut app);
    open(&mut app, "root");
    app.apply(progress("root", "probing"));
    assert!(!app.improvement_offered());
    assert!(!improve_listed(&mut app));
    let effect = app.run_command(crate::commands::CommandId::Improve, "again");
    assert!(effect.is_none());
    assert_eq!(
        app.toast.as_ref().map(|t| t.text.as_str()),
        Some(IMPROVEMENT_RUNNING_NOTICE)
    );
    app.apply(progress("root", "finished"));
    assert!(improve_listed(&mut app));
}

#[test]
fn a_loop_in_another_chat_does_not_hide_improve() {
    let mut app = AppState::new();
    catalog(&mut app);
    open(&mut app, "root");
    app.apply(progress("elsewhere", "probing"));
    assert!(improve_listed(&mut app));
}

#[test]
fn an_unavailable_answer_does_not_hide_improve() {
    let mut app = AppState::new();
    catalog(&mut app);
    open(&mut app, "root");
    app.apply(AppEvent::Harness(HarnessEvent::ImprovementRefused {
        session_id: "root".into(),
        task: "fix".into(),
        unavailable: true,
    }));
    assert_eq!(
        app.toast.as_ref().map(|t| t.text.as_str()),
        Some(IMPROVEMENT_UNAVAILABLE_NOTICE)
    );
    assert!(improve_listed(&mut app));
}
