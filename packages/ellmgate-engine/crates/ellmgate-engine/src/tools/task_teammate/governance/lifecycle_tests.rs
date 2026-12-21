use super::*;

#[tokio::test]
async fn deleting_a_session_forgets_its_delegation_scope() {
    let world = world("review-forget");
    let (root, root_message) = world.root("build");
    let child = world
        .delegate(
            (&root, &root_message),
            "general",
            "Gone (@general subagent)",
        )
        .await;
    let _rules = world.rules(&child, "general");
    assert_eq!(crate::delegation::approval_session(&child), root);
    let project = project::resolve_project_id(&world.directory);
    session::remove_session(&world.state, &world.directory, &project, &child);
    assert_eq!(crate::delegation::approval_session(&child), child);
}

#[tokio::test(flavor = "current_thread")]
async fn deleting_the_root_stops_its_running_sub_agents_and_keeps_their_limits() {
    let probe = "deleted-by-shell.txt";
    let script = Script::new(vec![
        Step::Gated(call(
            "bash",
            json!({ "command": format!("echo hi > {probe}"), "description": "Writes a file" }),
        )),
        Step::Text,
    ]);
    let live = live("round2-delete", Model::Scripted(script.clone()), json!({})).await;
    let (root, message) = live.ask_root("build", "start");
    let mut events = crate::event_hub::subscribe();
    let started = live
        .task((&root, &message), background("work"))
        .await
        .unwrap_or_else(|error| panic!("{error}"));
    let child = task_id_of(&started);
    let turns = live.gateway.turns.clone();
    wait_until("the sub-agent is mid-step", || {
        turns.load(Ordering::SeqCst) == 1
    })
    .await;
    let responder = approve_everything(live.world.directory.clone(), child.clone());
    let project = project::resolve_project_id(&live.world.directory);
    session::remove_session(&live.world.state, &live.world.directory, &project, &root);
    script.open();
    let ended = finished(&mut events, &child).await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    responder.abort();
    assert!(ended, "the sub-agent's turn ends");
    assert_eq!(
        turns.load(Ordering::SeqCst),
        1,
        "the sub-agent was stopped: no further model call"
    );
    assert!(
        !Path::new(&live.world.directory).join(probe).exists(),
        "a call in the running step is stopped"
    );
}

#[tokio::test(flavor = "current_thread")]
async fn retention_never_removes_a_tree_while_a_sub_agent_in_it_runs() {
    let live = live("round2-retention", Model::Hang, json!({})).await;
    let (root, message) = live.ask_root("plan", "start");
    let started = live
        .task((&root, &message), background("work"))
        .await
        .unwrap_or_else(|error| panic!("{error}"));
    let child = task_id_of(&started);
    let turns = live.gateway.turns.clone();
    wait_until("the sub-agent runs", || turns.load(Ordering::SeqCst) == 1).await;
    let removed = crate::retention::apply_with_days(&live.world.state, 0).unwrap_or_default();
    assert_eq!(removed, 0);
    assert!(session::session_record(&live.world.state, &live.world.directory, &root).is_some());
    assert_eq!(crate::delegation::approval_session(&child), root);
    crate::abort::trigger(&root);
}

#[tokio::test]
async fn a_finished_turn_never_removes_the_scope_of_the_next_one() {
    let world = world("round3-lease");
    let (root, _) = world.root("build");
    let first = crate::delegation::ScopeLease::new(&root);
    world.rules(&root, "build");
    let second = crate::delegation::ScopeLease::new(&root);
    world.rules(&root, "plan");
    drop(first);
    assert!(
        crate::delegation::is_read_only(&root),
        "the second turn's plan scope is kept"
    );
    drop(second);
    assert!(!crate::delegation::is_read_only(&root));
}

#[tokio::test]
async fn deleting_a_tree_or_ending_it_drops_its_bookkeeping() {
    let world = world("round3-prune");
    let (root, child) = child_of_build(&world).await;
    world.rules(&child, "general");
    crate::delegation::redelegate(
        &world.state,
        &world.directory,
        &child,
        "build",
        &general_restrictions(),
    )
    .unwrap_or_else(|error| panic!("{error}"));
    crate::delegation::note_root_turn(&root, "build");
    assert!(crate::delegation::freshness_floor(&child) > 0);
    let project = project::resolve_project_id(&world.directory);
    session::remove_session(&world.state, &world.directory, &project, &root);
    assert_eq!(crate::delegation::freshness_floor(&child), 0);
    assert!(crate::delegation::tree_state(&root).is_none());
    let (other, _) = world.root("build");
    let lease = crate::delegation::ScopeLease::new(&other);
    world.rules(&other, "build");
    assert!(crate::delegation::tree_state(&other).is_some());
    drop(lease);
    assert!(crate::delegation::tree_state(&other).is_none());
}

#[test]
fn scratch_clean_up_never_follows_a_link_out_of_the_scratch_folder() {
    let outside = ellmgate_safe_remove::ScratchDir::new("round3-outside")
        .unwrap_or_else(|error| panic!("{error}"));
    std::fs::write(outside.path().join("keep.txt"), "x").unwrap_or_else(|error| panic!("{error}"));
    let inside = ellmgate_safe_remove::ScratchDir::new("round3-inside")
        .unwrap_or_else(|error| panic!("{error}"));
    let link = inside.path().join("escape");
    let made = link_to(&link, outside.path());
    drop(inside);
    assert!(made, "the test link was made");
    assert!(Path::new(&outside.path().join("keep.txt")).exists());
}

#[tokio::test]
async fn one_sessions_turn_does_not_rebuild_anothers_environment() {
    let world = world("round4-cache");
    let first = crate::protected_locations::for_session("round4-cache-a", &world.directory);
    let second = crate::protected_locations::for_session("round4-cache-b", &world.directory);
    crate::protected_locations::begin_turn("round4-cache-a");
    let second_again = crate::protected_locations::for_session("round4-cache-b", &world.directory);
    let first_again = crate::protected_locations::for_session("round4-cache-a", &world.directory);
    assert!(Arc::ptr_eq(&second, &second_again));
    assert!(!Arc::ptr_eq(&first, &first_again));
}

#[tokio::test]
async fn forget_keeps_the_marks_of_children_still_running() {
    let world = world("round4-forget");
    let (root, child) = child_of_build(&world).await;
    world.rules(&child, "general");
    crate::delegation::redelegate(
        &world.state,
        &world.directory,
        &child,
        "build",
        &crate::delegation::child_restrictions(&[], false),
    )
    .unwrap_or_else(|error| panic!("{error}"));
    let marked = crate::delegation::freshness_floor(&child);
    let lease = crate::delegation::ScopeLease::new(&child);
    crate::delegation::forget(&root);
    assert_eq!(crate::delegation::freshness_floor(&child), marked);
    drop(lease);
    assert!(marked > 0);
}
