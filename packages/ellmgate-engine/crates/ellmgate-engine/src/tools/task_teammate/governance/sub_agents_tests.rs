use super::*;

#[tokio::test]
async fn a_sub_agent_of_a_read_only_planner_cannot_change_files() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("governance-read-only");
    let (root, root_message) = world.root("plan");
    let child = world
        .delegate(
            (&root, &root_message),
            "general",
            "Survey (@general subagent)",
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
    for session in [&child, &nested] {
        let rules = world.rules(session, "general");
        let target = format!("{}/notes.txt", world.directory);
        let mut events = crate::event_hub::subscribe();
        let edit = json!({ "filePath": target, "content": "x" });
        assert_eq!(
            settle(&world, session, &rules, "write", edit, Reply::Once).await,
            Seen::Denied
        );
        assert!(denial_published_any(
            &mut events,
            session,
            &["edit", "capability:file_write"]
        ));
        let shell = tokio::time::timeout(
            Duration::from_secs(10),
            crate::prompt::dispatch_bash_through_the_gate(
                &world.directory,
                &rules.ruleset,
                &json!({ "command": "echo hi > notes.txt", "description": "Writes a file" }),
                world.ctx(session),
            ),
        )
        .await
        .unwrap_or_else(|_| panic!("a shell write is decided without asking"));
        let refused = shell
            .0
            .err()
            .map(|error| crate::tool_refusal::failure_of(&error).0);
        assert_eq!(
            refused,
            Some(ellmgate_engine_api::block::ToolFailure::PermissionDenied)
        );
        assert!(
            !std::path::Path::new(&world.directory)
                .join("notes.txt")
                .exists()
        );
    }
}

#[tokio::test]
async fn a_sub_agent_cannot_take_over_a_session_it_did_not_start() {
    let world = world("governance-resume");
    let (root, root_message) = world.root("build");
    let (other, _) = world.root("build");
    let delegator = delegator(&world.state, &world.directory, &root, &root_message)
        .unwrap_or_else(|error| panic!("{error}"));
    let general = agent::agent_get(&world.directory, "general").unwrap_or_default();
    for task_id in [root.as_str(), other.as_str()] {
        let opened = open_child(
            &world.state,
            &world.directory,
            &ChildRequest {
                parent_session_id: &root,
                delegator: &delegator,
                agent_value: &general,
                title: String::from("Resume"),
                task_id: Some(task_id),
            },
        )
        .await;
        assert_eq!(
            opened.err().map(|error| error.to_string()),
            Some(crate::delegation::foreign_task_message()),
            "{task_id} is not a sub-agent of this session"
        );
    }
}

#[tokio::test]
async fn a_foreign_task_id_refusal_is_audited() {
    let world = world("review-foreign-task");
    let (root, root_message) = world.root("build");
    let (other, _) = world.root("build");
    let delegator = delegator(&world.state, &world.directory, &root, &root_message)
        .unwrap_or_else(|error| panic!("{error}"));
    let general = agent::agent_get(&world.directory, "general").unwrap_or_default();
    let mut events = crate::event_hub::subscribe();
    let opened = open_child(
        &world.state,
        &world.directory,
        &ChildRequest {
            parent_session_id: &root,
            delegator: &delegator,
            agent_value: &general,
            title: String::from("Take over"),
            task_id: Some(&other),
        },
    )
    .await;
    assert_eq!(
        opened.err().map(|error| error.to_string()),
        Some(crate::delegation::foreign_task_message())
    );
    assert!(refusal_audited(&mut events, &root, "task"));
}

#[tokio::test]
async fn the_parent_agent_is_part_of_the_child_record_when_it_is_created() {
    let world = world("review-atomic-record");
    let (root, root_message) = world.root("plan");
    let mut events = crate::event_hub::subscribe();
    let child = world
        .delegate(
            (&root, &root_message),
            "general",
            "Look (@general subagent)",
        )
        .await;
    let opened = std::iter::from_fn(|| events.try_recv().ok()).find(|notice| {
        notice.kind == Some(crate::event_kind::EventKind::SessionOpened)
            && notice.payload["properties"]["info"]["id"] == json!(child)
    });
    let announced = opened
        .map(|notice| notice.payload["properties"]["info"].clone())
        .unwrap_or_default();
    assert_eq!(
        announced["delegation"]["parentAgent"], "plan",
        "the child record is complete when it is first written"
    );
    assert!(crate::delegation::sealed(&world.state, &announced));
    let record =
        session::session_record(&world.state, &world.directory, &child).unwrap_or_default();
    assert_eq!(record["delegation"]["parentAgent"], "plan");
    assert!(crate::delegation::sealed(&world.state, &record));
}

#[tokio::test]
async fn an_opaque_command_meets_an_inherited_capability_deny() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("review-opaque");
    let local = r#"{"agent": {"auditor": {"mode": "primary", "permission": {"capability:file_delete": "deny"}}}}"#;
    let (root, root_message) = world.root("auditor");
    let delegator = crate::config::developer_override_scope::with(local, || {
        delegator(&world.state, &world.directory, &root, &root_message)
    })
    .unwrap_or_else(|error| panic!("{error}"));
    let general = agent::agent_get(&world.directory, "general").unwrap_or_default();
    let child = open_child(
        &world.state,
        &world.directory,
        &ChildRequest {
            parent_session_id: &root,
            delegator: &delegator,
            agent_value: &general,
            title: String::from("Run (@general subagent)"),
            task_id: None,
        },
    )
    .await
    .unwrap_or_else(|error| panic!("{error}"));
    let rules =
        crate::config::developer_override_scope::with(local, || world.rules(&child, "general"));
    let opaque = json!({ "command": "eval \"$x\"", "description": "Runs a variable" });
    assert!(matches!(
        decided(&world, &child, &rules, "bash", opaque).await,
        Decision::Denied(_)
    ));
}

#[tokio::test]
async fn a_literal_allow_cannot_open_a_read_only_sub_agent_to_shell_writes() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("review-literal-allow");
    let (root, root_message) = world.root("plan");
    let child = world
        .delegate(
            (&root, &root_message),
            "general",
            "Look (@general subagent)",
        )
        .await;
    let policy = r#"{"permission": {"bash": {"git *": "allow"}}}"#;
    let rules = under_policy(policy, "literal-allow", || world.rules(&child, "general"));
    let discard = json!({ "command": "git checkout -- .", "description": "Discards changes" });
    assert_eq!(
        settle(&world, &child, &rules, "bash", discard, Reply::Once).await,
        Seen::Denied
    );
}

#[tokio::test]
async fn a_built_in_parents_own_narrowing_passes_down() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("review-built-in-narrowing");
    let local = r#"{"agent": {"build": {"permission": {"webfetch": "deny"}}}}"#;
    let (root, root_message) = world.root("build");
    let child = crate::config::developer_override_scope::with(local, || {
        delegator(&world.state, &world.directory, &root, &root_message)
    })
    .unwrap_or_else(|error| panic!("{error}"));
    let general = agent::agent_get(&world.directory, "general").unwrap_or_default();
    let child = open_child(
        &world.state,
        &world.directory,
        &ChildRequest {
            parent_session_id: &root,
            delegator: &child,
            agent_value: &general,
            title: String::from("Fetch (@general subagent)"),
            task_id: None,
        },
    )
    .await
    .unwrap_or_else(|error| panic!("{error}"));
    let rules =
        crate::config::developer_override_scope::with(local, || world.rules(&child, "general"));
    assert_eq!(
        settle(
            &world,
            &child,
            &rules,
            "webfetch",
            fetch(),
            Reply::Reject(None)
        )
        .await,
        Seen::Denied
    );
}

#[tokio::test(flavor = "current_thread")]
async fn a_foreign_task_id_gets_the_foreign_refusal_even_while_its_owner_runs_it() {
    let live = live("round2-foreign-busy", Model::Answer, json!({})).await;
    let (owner, owner_message) = live.ask_root("build", "start");
    let child = live
        .world
        .delegate(
            (&owner, &owner_message),
            "general",
            "Owned (@general subagent)",
        )
        .await;
    let running = crate::delegation::slots::occupy(&owner, &child).await;
    let (other, other_message) = live.ask_root("build", "start");
    let mut input = background("take over");
    input["task_id"] = json!(child);
    let refused = live.task((&other, &other_message), input).await;
    assert_eq!(
        refused.err().map(|error| error.to_string()),
        Some(crate::delegation::foreign_task_message())
    );
    drop(running);
}

#[tokio::test]
async fn a_read_only_sub_agent_cannot_run_code_install_packages_or_write_memory() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("round2-read-only-code");
    let (root, message) = world.root("plan");
    let child = world
        .delegate((&root, &message), "general", "Look (@general subagent)")
        .await;
    let rules = world.rules(&child, "general");
    for command in [
        "python -c \"print(1)\"",
        "node -e \"1\"",
        "npm install left-pad",
        "docker run --rm alpine true",
    ] {
        let shell = json!({ "command": command, "description": "Runs something" });
        assert!(
            matches!(
                decided(&world, &child, &rules, "bash", shell).await,
                Decision::Denied(_)
            ),
            "{command}"
        );
    }
    let memory = json!({ "content": "remember this", "hall": "facts" });
    assert!(matches!(
        decided(&world, &child, &rules, "remember", memory).await,
        Decision::Denied(_)
    ));
}

#[tokio::test]
async fn an_unresolved_write_is_asked_about_and_refused_for_a_read_only_sub_agent() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("round3-unresolved");
    let (root, _) = world.root("build");
    let unresolved = bash(r#"echo x > "$ELLMGATE_ROUND3_UNSET/out.txt""#);
    assert_eq!(
        settle(
            &world,
            &root,
            &only_bash_allowed(),
            "bash",
            unresolved.clone(),
            Reply::Once
        )
        .await,
        Seen::Asked { for_session: false }
    );
    assert_eq!(
        settle(
            &world,
            &root,
            &only_bash_allowed(),
            "bash",
            bash("echo x > out.txt"),
            Reply::Once
        )
        .await,
        Seen::Allowed
    );
    let (plan_root, plan_message) = world.root("plan");
    let child = world
        .delegate(
            (&plan_root, &plan_message),
            "explore",
            "Look (@explore subagent)",
        )
        .await;
    let rules = world.rules(&child, "explore");
    let mut events = crate::event_hub::subscribe();
    assert_eq!(
        settle(&world, &child, &rules, "bash", unresolved, Reply::Always).await,
        Seen::Denied
    );
    assert!(denial_published(
        &mut events,
        &child,
        crate::delegation::READ_ONLY_SHELL_PERMISSION
    ));
}
