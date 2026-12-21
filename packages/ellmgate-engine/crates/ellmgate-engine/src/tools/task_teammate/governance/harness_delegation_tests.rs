use super::*;

async fn try_delegate(
    world: &World,
    parent: (&str, &str),
    child_agent: &str,
) -> anyhow::Result<String> {
    let (parent_id, message_id) = parent;
    let delegator = delegator(&world.state, &world.directory, parent_id, message_id)?;
    let agent_value = agent::agent_get(&world.directory, child_agent)
        .unwrap_or_else(|| panic!("{child_agent} is a known agent"));
    open_child(
        &world.state,
        &world.directory,
        &ChildRequest {
            parent_session_id: parent_id,
            delegator: &delegator,
            agent_value: &agent_value,
            title: format!("{child_agent} (@{child_agent} subagent)"),
            task_id: None,
        },
    )
    .await
}

#[tokio::test]
async fn a_specialist_started_by_build_can_start_its_explore_sweep() {
    let world = world("harness-specialist-sweep");
    let (root, root_message) = world.root("build");
    for specialist in [
        "security-review",
        "code-review",
        "test-writer",
        "documentation",
    ] {
        let child = world
            .delegate(
                (&root, &root_message),
                specialist,
                "Review (@specialist subagent)",
            )
            .await;
        let child_message = world.speak(&child, specialist);
        let sweep = try_delegate(&world, (&child, &child_message), "explore").await;
        assert!(sweep.is_ok(), "{specialist}: {sweep:?}");
    }
}

#[tokio::test]
async fn a_specialist_child_still_cannot_start_a_target_outside_its_list() {
    let world = world("harness-specialist-outside");
    let (root, root_message) = world.root("build");
    let child = world
        .delegate(
            (&root, &root_message),
            "security-review",
            "Review (@security-review subagent)",
        )
        .await;
    let child_message = world.speak(&child, "security-review");
    let refused = try_delegate(&world, (&child, &child_message), "general").await;
    assert!(refused.is_err());
}

#[tokio::test]
async fn a_harness_depth_counts_levels_below_the_delegating_agent() {
    let world = world("harness-relative-depth");
    let (root, root_message) = world.root("plan");
    let child = world
        .delegate(
            (&root, &root_message),
            "general",
            "Survey (@general subagent)",
        )
        .await;
    let child_message = world.speak(&child, "general");
    let nested = try_delegate(&world, (&child, &child_message), "explore").await;
    assert!(nested.is_ok(), "{nested:?}");
}

#[tokio::test]
async fn the_engine_ceiling_still_stops_the_third_level() {
    let world = world("harness-depth-ceiling");
    let (root, root_message) = world.root("build");
    let child = world
        .delegate(
            (&root, &root_message),
            "general",
            "Work (@general subagent)",
        )
        .await;
    let child_message = world.speak(&child, "general");
    let nested = world
        .delegate(
            (&child, &child_message),
            "general",
            "Deeper (@general subagent)",
        )
        .await;
    let nested_message = world.speak(&nested, "general");
    let refused = try_delegate(&world, (&nested, &nested_message), "explore")
        .await
        .err()
        .map(|error| error.to_string());
    assert_eq!(
        refused,
        Some(delegation::depth_message(delegation::MAX_SUBAGENT_DEPTH))
    );
}

#[tokio::test]
async fn a_policy_depth_stays_absolute_from_the_root() {
    let world = world("harness-policy-depth");
    let (root, root_message) = world.root("build");
    let child = world
        .delegate(
            (&root, &root_message),
            "general",
            "Work (@general subagent)",
        )
        .await;
    let child_message = world.speak(&child, "general");
    let refused = under_policy(
        r#"{ "subagentPolicy": { "maxDepth": 1 } }"#,
        "harness-policy-depth",
        || {
            delegator(&world.state, &world.directory, &child, &child_message)
                .err()
                .map(|error| error.to_string())
        },
    );
    assert_eq!(refused, Some(delegation::depth_message(1)));
}

#[tokio::test]
async fn a_sweep_inherits_the_narrower_tool_set_of_the_specialist_that_started_it() {
    let world = world("harness-inherited-tools");
    let (root, root_message) = world.root("build");
    let reviewer = world
        .delegate(
            (&root, &root_message),
            "security-review",
            "Review (@security-review subagent)",
        )
        .await;
    let reviewer_message = world.speak(&reviewer, "security-review");
    let sweep = world
        .delegate(
            (&reviewer, &reviewer_message),
            "explore",
            "Sweep (@explore subagent)",
        )
        .await;
    world.rules(&sweep, "explore");
    assert_eq!(
        delegation::withheld_by(&world.directory, &sweep, "webfetch"),
        Some(String::from("security-review"))
    );
    assert_eq!(
        delegation::withheld_by(&world.directory, &sweep, "read"),
        None
    );
    assert_eq!(
        delegation::withheld_by(&world.directory, &sweep, "question"),
        None
    );
    world.rules(&reviewer, "security-review");
    assert_eq!(
        delegation::withheld_by(&world.directory, &reviewer, "webfetch"),
        None
    );
}

#[tokio::test]
async fn a_root_session_is_never_narrowed_by_a_delegator() {
    let world = world("harness-inherited-root");
    let (root, _) = world.root("security-review");
    world.rules(&root, "security-review");
    assert_eq!(
        delegation::withheld_by(&world.directory, &root, "webfetch"),
        None
    );
}

fn written(world: &World, relative: &str) -> Value {
    json!({ "filePath": format!("{}/{relative}", world.directory), "content": "x" })
}

async fn orchestrated_writes(world: &World, policy: &str) -> (Seen, Seen) {
    let (root, child) = super::runs::scoped_child_of(world, "orchestrator", &["src/**"]).await;
    let rules = under_policy(policy, "orchestrated-writer", || {
        world.rules(&child, "general")
    });
    let inside = settle(
        world,
        &child,
        &rules,
        "write",
        written(world, "src/lib.rs"),
        Reply::Once,
    )
    .await;
    let outside = settle(
        world,
        &child,
        &rules,
        "write",
        written(world, "README.md"),
        Reply::Once,
    )
    .await;
    crate::permission::revoke_session_approvals(&root);
    (inside, outside)
}

#[tokio::test]
async fn the_orchestrator_leaves_writing_to_its_scoped_writer() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("harness-orchestrated-writer");
    let (inside, outside) = orchestrated_writes(&world, r#"{"permission": {"*": "allow"}}"#).await;
    assert_eq!(inside, Seen::Allowed);
    assert_eq!(outside, Seen::Denied);
}

#[tokio::test]
async fn a_policy_edit_deny_still_refuses_the_orchestrated_writer() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("harness-orchestrated-policy");
    let (inside, outside) =
        orchestrated_writes(&world, r#"{"permission": {"*": "allow", "edit": "deny"}}"#).await;
    assert_eq!(inside, Seen::Denied);
    assert_eq!(outside, Seen::Denied);
}

fn elsewhere() -> &'static str {
    match crate::agent_controls::host_client() {
        Some(ellmgate_engine_config::ClientApp::Desktop) => "vscode",
        _ => "desktop",
    }
}

#[tokio::test(flavor = "current_thread")]
async fn starting_a_persona_offered_only_in_another_app_is_refused_and_audited() {
    let config = json!({ "agent": { "hr-helper": {
        "managed": true, "mode": "subagent", "prompt": "HR.", "apps": [elsewhere()]
    } } });
    let live = live("harness-unavailable-persona", Model::Answer, config).await;
    let (root, message) = live.world.root("build");
    let mut events = crate::event_hub::subscribe();
    let refused = execute_task(
        &live.world.state,
        &live.world.directory,
        &root,
        &live.world.directory,
        &live.world.directory,
        &message,
        &json!({ "subagent_type": "hr-helper", "prompt": "Help.", "description": "help" }),
    )
    .await;
    let error = refused
        .err()
        .unwrap_or_else(|| panic!("the persona is refused"));
    assert!(
        error.to_string().contains("not available in this app"),
        "{error}"
    );
    assert!(refusal_audited(
        &mut events,
        &root,
        crate::harness::availability::REFUSAL_PERMISSION
    ));
}
