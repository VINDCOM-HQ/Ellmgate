use super::runs::{children_of, drive_root, scope_denials, scoped_child, scoped_task};
use super::*;

#[tokio::test(flavor = "current_thread")]
async fn a_scoped_sub_agent_is_refused_changes_outside_its_scope_by_tool_and_shell_and_audited_as_scope()
 {
    let script = Script::new(vec![
        Step::Call(call("task", scoped_task(&["src/**"]))),
        Step::Call(call(
            "write",
            json!({ "filePath": "outside.txt", "content": "x" }),
        )),
        Step::Call(call("bash", bash("echo x > shell-outside.txt"))),
        Step::Call(call(
            "write",
            json!({ "filePath": "src/inside.txt", "content": "x" }),
        )),
        Step::Text,
        Step::Text,
    ]);
    let live = live("phase2-scope-enforced", Model::Scripted(script), json!({})).await;
    std::fs::create_dir_all(Path::new(&live.world.directory).join("src"))
        .unwrap_or_else(|error| panic!("{error}"));
    let (root, _) = live.ask_root("build", "delegate");
    let mut events = crate::event_hub::subscribe();
    drive_root(&live, &root).await;
    let folder = Path::new(&live.world.directory);
    assert!(!folder.join("outside.txt").exists(), "tool write refused");
    assert!(
        !folder.join("shell-outside.txt").exists(),
        "shell write refused"
    );
    assert!(
        folder.join("src/inside.txt").exists(),
        "in scope is allowed"
    );
    let child = children_of(&live.world, &root)
        .pop()
        .unwrap_or_else(|| panic!("the sub-agent session exists"));
    let refused = scope_denials(&mut events, &child);
    assert!(refused.len() >= 2, "both refusals are audited: {refused:?}");
    assert!(
        refused
            .iter()
            .all(|tool| tool == crate::delegation::SCOPE_PERMISSION),
        "tool and shell refusals are audited as {}: {refused:?}",
        crate::delegation::SCOPE_PERMISSION
    );
}

#[tokio::test]
async fn the_scope_is_sealed_with_the_sub_agents_rules() {
    let world = world("phase2-scope-sealed");
    let (_, child) = scoped_child(&world, &["src/**"]).await;
    let record = session::session_record(&world.state, &world.directory, &child)
        .unwrap_or_else(|| panic!("the child record exists"));
    assert!(crate::delegation::sealed(&world.state, &record));
    assert_eq!(
        crate::delegation::stored_scope(&record),
        Some(vec![String::from("src/**")])
    );
    world.amend(&child, |record| {
        if let Some(rules) = record["permission"].as_array_mut() {
            rules.retain(|rule| !rule.to_string().contains(crate::delegation::SCOPE_MARKER));
        }
    });
    let tampered = session::session_record(&world.state, &world.directory, &child)
        .unwrap_or_else(|| panic!("the child record exists"));
    assert_eq!(crate::delegation::stored_scope(&tampered), None);
}

#[tokio::test]
async fn scope_rules_decide_tool_and_shell_writes_in_a_scoped_sub_agent() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("phase2-scope-gate");
    let (root, child) = scoped_child(&world, &["src/**"]).await;
    world.rules(&child, "general");
    let inside = json!({ "filePath": format!("{}/src/a.txt", world.directory), "content": "x" });
    let outside = json!({ "filePath": format!("{}/b.txt", world.directory), "content": "x" });
    let everything = allow_everything();
    for (tool, input, refused) in [
        ("write", inside, false),
        ("write", outside, true),
        ("bash", bash("echo x > src/c.txt"), false),
        ("bash", bash("echo x > d.txt"), true),
        ("bash", bash("rm e.txt"), true),
    ] {
        let seen = settle(
            &world,
            &child,
            &everything,
            tool,
            input.clone(),
            Reply::Once,
        )
        .await;
        assert_eq!(seen == Seen::Denied, refused, "{tool} {input}: {seen:?}");
    }
    crate::permission::revoke_session_approvals(&root);
}

#[tokio::test]
async fn an_unresolved_shell_write_in_a_scoped_sub_agent_still_asks() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("phase2-scope-unresolved");
    let (root, child) = scoped_child(&world, &["src/**"]).await;
    world.rules(&child, "general");
    let seen = settle(
        &world,
        &child,
        &allow_everything(),
        "bash",
        bash("echo x > \"$TARGET\""),
        Reply::Reject(None),
    )
    .await;
    assert!(matches!(seen, Seen::Asked { .. }), "{seen:?}");
    crate::permission::revoke_session_approvals(&root);
}

#[tokio::test]
async fn a_writer_needs_a_scope_when_its_delegator_requires_one() {
    let world = world("phase2-scope-required");
    let (root, _) = world.root("build");
    let required = crate::harness::limits::DelegationPolicy {
        require_scope: true,
        ..crate::harness::limits::DelegationPolicy::default()
    };
    let mut events = crate::event_hub::subscribe();
    let refused = crate::delegation::scope_refusal(&world.directory, &root, &required, true, &[]);
    assert_eq!(
        refused.map(|error| error.to_string()),
        Some(crate::delegation::scope_required_message())
    );
    assert!(refusal_audited(
        &mut events,
        &root,
        crate::delegation::SCOPE_PERMISSION
    ));
    let scope = [String::from("src/**")];
    assert!(
        crate::delegation::scope_refusal(&world.directory, &root, &required, true, &scope)
            .is_none()
    );
    assert!(
        crate::delegation::scope_refusal(&world.directory, &root, &required, false, &[]).is_none(),
        "a read-only sub-agent needs no scope"
    );
    let open = crate::harness::limits::DelegationPolicy::default();
    assert!(crate::delegation::scope_refusal(&world.directory, &root, &open, true, &[]).is_none());
}

#[tokio::test]
async fn a_scope_that_reaches_outside_the_project_is_refused() {
    let world = world("phase2-scope-invalid");
    let (root, message) = world.root("build");
    for scope in [
        json!(["../elsewhere/**"]),
        json!(["/etc/**"]),
        json!([""]),
        json!(["src/\u{0}"]),
    ] {
        let refused = execute_task(
            &world.state,
            &world.directory,
            &root,
            &world.directory,
            &world.directory,
            &message,
            &json!({ "subagent_type": "general", "prompt": "p", "description": "d", "scope": scope }),
        )
        .await;
        let message = refused
            .err()
            .map(|error| error.to_string())
            .unwrap_or_default();
        assert!(message.contains("scope"), "{scope} is refused: {message}");
    }
    assert!(children_of(&world, &root).is_empty());
}

#[tokio::test]
async fn a_resumed_sub_agent_keeps_its_scope() {
    let world = world("phase2-scope-resume");
    let (root, child) = scoped_child(&world, &["src/**"]).await;
    let message = world.speak(&root, "build");
    let other = execute_task(
        &world.state,
        &world.directory,
        &root,
        &world.directory,
        &world.directory,
        &message,
        &json!({ "subagent_type": "general", "prompt": "p", "description": "d", "task_id": child, "scope": ["docs/**"] }),
    )
    .await;
    assert_eq!(
        other.err().map(|error| error.to_string()),
        Some(crate::delegation::scope_changed_message())
    );
}

#[tokio::test]
async fn an_agent_that_can_write_through_the_shell_is_a_writer() {
    let world = world("phase2-scope-shell-writer");
    let (root, message) = world.root("build");
    let builder = delegator(&world.state, &world.directory, &root, &message)
        .unwrap_or_else(|error| panic!("{error}"));
    let explore = agent::agent_get(&world.directory, "explore").unwrap_or_default();
    let shell_writer = without_read_only_core(&explore);
    let rules = agent_rules(&shell_writer);
    assert_eq!(
        crate::permission::decide(crate::permission::TargetKind::Text, "edit", "*", &rules),
        "deny",
        "the shell writer cannot edit"
    );
    assert!(
        scope::writes_files(&builder, &shell_writer),
        "an agent with edit denied still writes through the shell"
    );
    let (planner_root, planner_message) = world.root("plan");
    let planner = delegator(
        &world.state,
        &world.directory,
        &planner_root,
        &planner_message,
    )
    .unwrap_or_else(|error| panic!("{error}"));
    assert!(
        !scope::writes_files(&planner, &shell_writer),
        "a read-only delegation writes nothing"
    );
}

fn without_read_only_core(agent: &Value) -> Value {
    let mut unmarked = agent.clone();
    if let Some(fields) = unmarked.as_object_mut() {
        fields.remove("readOnlyDelegation");
    }
    unmarked
}

fn with_read_only_core(agent: &Value) -> Value {
    let mut marked = agent.clone();
    marked["readOnlyDelegation"] = json!(true);
    marked
}

#[tokio::test]
async fn an_agent_carrying_the_read_only_core_never_writes_even_with_the_shell_allowed() {
    let world = world("s1-scope-read-only-core");
    let (root, message) = world.root("build");
    let builder = delegator(&world.state, &world.directory, &root, &message)
        .unwrap_or_else(|error| panic!("{error}"));
    let explore = agent::agent_get(&world.directory, "explore").unwrap_or_default();
    let reader = with_read_only_core(&explore);
    assert!(
        !scope::writes_files(&builder, &reader),
        "the read-only core keeps its shell to the read-only allowlist"
    );
    let general = agent::agent_get(&world.directory, "general").unwrap_or_default();
    assert!(
        scope::writes_files(&builder, &with_read_only_core(&general)),
        "an agent whose edit tools are allowed still writes through them"
    );
    for name in ["plan", "spec"] {
        let mode = agent::agent_get(&world.directory, name).unwrap_or_default();
        assert!(
            !scope::writes_files(&builder, &mode),
            "{name} carries the read-only core"
        );
    }
}

const READ_ONLY_CORE_BUILT_INS: [&str; 6] = [
    "explore",
    "plan",
    "spec",
    "security-review",
    "code-review",
    "documentation",
];

#[tokio::test]
async fn every_read_only_core_built_in_carries_the_core_and_never_writes() {
    let world = world("integ2-read-only-built-ins");
    let (root, message) = world.root("build");
    let builder = delegator(&world.state, &world.directory, &root, &message)
        .unwrap_or_else(|error| panic!("{error}"));
    for name in READ_ONLY_CORE_BUILT_INS {
        let agent = agent::agent_get(&world.directory, name).unwrap_or_default();
        assert!(
            crate::delegation::delegates_read_only(&agent),
            "{name} carries the read-only core"
        );
        assert!(
            !scope::writes_files(&builder, &agent),
            "{name} never takes a write claim"
        );
    }
}

#[tokio::test]
async fn a_resumed_scoped_writer_meets_a_required_scope_with_its_stored_scope() {
    let world = world("phase2-scope-resumed-required");
    let (root, child) = scoped_child(&world, &["src/**"]).await;
    let checked = scope::scope_to_check(&world.state, &world.directory, Some(&child), &[]);
    assert_eq!(checked, vec![String::from("src/**")]);
    let required = crate::harness::limits::DelegationPolicy {
        require_scope: true,
        ..crate::harness::limits::DelegationPolicy::default()
    };
    assert!(
        crate::delegation::scope_refusal(&world.directory, &root, &required, true, &checked)
            .is_none()
    );
    let fresh = scope::scope_to_check(&world.state, &world.directory, None, &[]);
    assert!(fresh.is_empty());
}
