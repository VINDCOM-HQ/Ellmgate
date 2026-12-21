use super::runs::scoped_background;
use super::*;

async fn launched(live: &live::Live, parent: (&str, &str), input: Value) -> String {
    let result = live
        .task(parent, input)
        .await
        .unwrap_or_else(|error| panic!("admitted: {error}"));
    task_id_of(&result)
}

async fn settles_at(live: &live::Live, root: &str, running: usize, waiting: usize) {
    let turns = live.gateway.turns.clone();
    let pool = root.to_string();
    wait_until("the writers settle", move || {
        turns.load(Ordering::SeqCst) == running
            && crate::delegation::claims::waiting(&pool) == waiting
    })
    .await;
}

#[tokio::test(flavor = "current_thread")]
async fn an_overlapping_writer_waits_and_a_disjoint_one_runs_alongside() {
    let live = live("phase2-claims-overlap", Model::Hang, json!({})).await;
    let (root, message) = live.ask_root("build", "start");
    let parent = (root.as_str(), message.as_str());
    let mut events = crate::event_hub::subscribe();
    let first = launched(&live, parent, scoped_background("first", &["src/**"])).await;
    settles_at(&live, &root, 1, 0).await;
    launched(&live, parent, scoped_background("overlap", &["src/a/**"])).await;
    settles_at(&live, &root, 1, 1).await;
    launched(&live, parent, scoped_background("docs", &["docs/**"])).await;
    settles_at(&live, &root, 2, 1).await;
    crate::abort::trigger(&first);
    assert!(finished(&mut events, &first).await);
    settles_at(&live, &root, 3, 0).await;
    crate::abort::trigger(&root);
}

#[tokio::test(flavor = "current_thread")]
async fn a_writer_without_a_scope_runs_alone_among_writers() {
    let live = live("phase2-claims-unscoped", Model::Hang, json!({})).await;
    let (root, message) = live.ask_root("build", "start");
    let parent = (root.as_str(), message.as_str());
    let mut events = crate::event_hub::subscribe();
    let first = launched(&live, parent, scoped_background("docs", &["docs/**"])).await;
    settles_at(&live, &root, 1, 0).await;
    let unscoped = launched(&live, parent, background("unscoped")).await;
    settles_at(&live, &root, 1, 1).await;
    crate::abort::trigger(&first);
    assert!(finished(&mut events, &first).await);
    settles_at(&live, &root, 2, 0).await;
    launched(&live, parent, scoped_background("src", &["src/**"])).await;
    settles_at(&live, &root, 2, 1).await;
    crate::abort::trigger(&unscoped);
    crate::abort::trigger(&root);
}

#[tokio::test(flavor = "current_thread")]
async fn read_only_sub_agents_claim_nothing_and_run_together() {
    let live = live("phase2-claims-readers", Model::Hang, json!({})).await;
    let (root, message) = live.ask_root("plan", "start");
    let parent = (root.as_str(), message.as_str());
    for label in ["one", "two"] {
        let reader = json!({ "subagent_type": "explore", "prompt": "look", "description": label, "background": true });
        launched(&live, parent, reader).await;
    }
    settles_at(&live, &root, 2, 0).await;
    assert_eq!(crate::delegation::claims::held(&root), 0);
    crate::abort::trigger(&root);
}

#[tokio::test(flavor = "current_thread")]
async fn parallel_explore_sweeps_run_beside_an_unscoped_writer_without_a_claim() {
    let live = live("integ2-claims-parallel-explore", Model::Hang, json!({})).await;
    let (root, message) = live.ask_root("build", "start");
    let parent = (root.as_str(), message.as_str());
    launched(&live, parent, background("unscoped")).await;
    settles_at(&live, &root, 1, 0).await;
    for label in ["one", "two", "three"] {
        let sweep = json!({ "subagent_type": "explore", "prompt": "look", "description": label, "background": true });
        launched(&live, parent, sweep).await;
    }
    settles_at(&live, &root, 4, 0).await;
    assert_eq!(crate::delegation::claims::held(&root), 1);
    crate::abort::trigger(&root);
}

fn reviewer_policy() -> Value {
    json!({ "agent": { "reviewer": {
        "mode": "subagent",
        "managed": true,
        "description": "Reviews without changing files",
        "readOnlyDelegation": true,
        "permission": { "edit": "deny" },
    } } })
}

#[tokio::test(flavor = "current_thread")]
async fn read_only_core_agents_run_beside_an_unscoped_writer_and_each_other() {
    let live = live("s1-claims-read-only-core", Model::Hang, reviewer_policy()).await;
    let reviewer = agent::agent_get(&live.world.directory, "reviewer").unwrap_or_default();
    assert_eq!(reviewer["readOnlyDelegation"], json!(true), "{reviewer}");
    let (root, message) = live.ask_root("build", "start");
    let parent = (root.as_str(), message.as_str());
    launched(&live, parent, background("unscoped")).await;
    settles_at(&live, &root, 1, 0).await;
    for label in ["one", "two"] {
        let reader = json!({ "subagent_type": "reviewer", "prompt": "look", "description": label, "background": true });
        launched(&live, parent, reader).await;
    }
    settles_at(&live, &root, 3, 0).await;
    assert_eq!(crate::delegation::claims::held(&root), 1);
    crate::abort::trigger(&root);
}

#[tokio::test(flavor = "current_thread")]
async fn team_members_with_overlapping_scopes_run_one_after_another() {
    let live = live("phase2-claims-team", Model::Hang, json!({})).await;
    let (root, message) = live.ask_root("build", "start");
    let world_state = live.world.state.clone();
    let directory = live.world.directory.clone();
    let parent = root.clone();
    let team = tokio::spawn(async move {
        execute_teammate(
            &world_state,
            &directory,
            &parent,
            &directory,
            &directory,
            &message,
            &json!({ "tasks": [
                { "subagent_type": "general", "prompt": "p", "description": "a", "scope": ["src/**"] },
                { "subagent_type": "general", "prompt": "p", "description": "b", "scope": ["src/lib/**"] },
                { "subagent_type": "general", "prompt": "p", "description": "c", "scope": ["docs/**"] },
            ] }),
        )
        .await
        .map(|result| result.title)
    });
    settles_at(&live, &root, 2, 1).await;
    crate::abort::trigger(&root);
    let ended = tokio::time::timeout(WAIT, team).await;
    assert!(ended.is_ok(), "the stopped team returns");
    assert_eq!(
        live.gateway.turns.load(Ordering::SeqCst),
        2,
        "the overlapping member never started"
    );
}
