use ellmgate_engine_api::sub_agent::SubAgentRun;

use super::*;

fn tree() -> Vec<SubAgentRun> {
    let list: ellmgate_engine_api::sub_agent::SubAgentRunList = serde_json::from_str(include_str!(
        "../../../../../../engine-api-rs/tests/fixtures/SubAgentRunList.tree.json"
    ))
    .expect("tree fixture");
    list.data
}

fn tick_until_effect(app: &mut AppState) -> Option<Effect> {
    (0..6).find_map(|_| app.apply(AppEvent::Tick))
}

fn settle_open(app: &mut AppState) {
    (0..6).for_each(|_| {
        app.apply(AppEvent::Tick);
    });
}

fn loaded(app: &mut AppState) {
    app.apply(AppEvent::Harness(HarnessEvent::SubAgents {
        session_id: "sn_root".into(),
        runs: tree(),
    }));
}

#[test]
fn opening_a_session_fetches_its_sub_agent_tree() {
    let mut app = AppState::new();
    open(&mut app, "sn_root");
    let effect = tick_until_effect(&mut app);
    assert!(matches!(
        effect,
        Some(Effect::Harness(HarnessEffect::LoadSubAgents { ref session_id })) if session_id == "sn_root"
    ));
}

#[test]
fn the_tree_rows_show_status_scope_and_cost_nested_by_parent() {
    let mut app = AppState::new();
    open(&mut app, "sn_root");
    loaded(&mut app);
    let rows = app.sub_agent_rows();
    assert_eq!(rows.len(), 3);
    assert_eq!(rows[1].depth, 1);
    assert_eq!(app.sub_agents_waiting(), 1);
}

#[test]
fn a_tree_for_another_session_is_ignored() {
    let mut app = AppState::new();
    open(&mut app, "sn_other");
    loaded(&mut app);
    assert!(app.sub_agent_rows().is_empty());
}

#[test]
fn activity_in_the_tree_refetches_it_once_after_a_short_pause() {
    let mut app = AppState::new();
    open(&mut app, "sn_root");
    settle_open(&mut app);
    loaded(&mut app);
    for _ in 0..5 {
        app.apply(status_event("sn_child", "busy"));
    }
    assert!(app.apply(AppEvent::Tick).is_none());
    assert!(matches!(
        app.apply(AppEvent::Tick),
        Some(Effect::Harness(HarnessEffect::LoadSubAgents { .. }))
    ));
    assert!(tick_until_effect(&mut app).is_none());
}

#[test]
fn activity_outside_the_tree_does_not_refetch_it() {
    let mut app = AppState::new();
    open(&mut app, "sn_root");
    settle_open(&mut app);
    loaded(&mut app);
    app.apply(status_event("sn_unrelated", "busy"));
    assert!(tick_until_effect(&mut app).is_none());
}

#[test]
fn the_tasks_picker_lists_the_tree_and_enter_opens_a_sub_agent() {
    let mut app = AppState::new();
    open(&mut app, "sn_root");
    loaded(&mut app);
    let effect = app.apply(ctrl(KeyCode::Char('t')));
    assert!(matches!(
        effect,
        Some(Effect::Harness(HarnessEffect::LoadSubAgents { .. }))
    ));
    let Some(Overlay::Tasks(picker)) = app.overlay.as_ref() else {
        panic!("the tree picker opens");
    };
    assert_eq!(picker.title, TREE_TITLE);
    assert_eq!(
        picker.items[0].detail,
        "waiting on you · $0.0200 · src/parser/**"
    );
    let opened = app.apply(key(KeyCode::Enter));
    assert!(matches!(opened, Some(Effect::LoadTranscript(ref id)) if id == "sn_child"));
}

#[test]
fn a_refetch_while_the_picker_is_open_keeps_the_selection() {
    let mut app = AppState::new();
    open(&mut app, "sn_root");
    loaded(&mut app);
    app.apply(ctrl(KeyCode::Char('t')));
    app.apply(key(KeyCode::Down));
    loaded(&mut app);
    let Some(Overlay::Tasks(picker)) = app.overlay.as_ref() else {
        panic!("the tree picker stays open");
    };
    assert_eq!(picker.selected_id().as_deref(), Some("sn_grandchild"));
}
