use super::*;

#[tokio::test]
async fn every_caller_type_meets_the_same_policy_matrix() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("governance-matrix");
    let cast = cast(&world).await;
    for (action, expected) in [
        ("deny", Seen::Denied),
        ("allow", Seen::Allowed),
        ("ask_every_time", Seen::Asked { for_session: false }),
        ("ask_allow_session", Seen::Asked { for_session: true }),
    ] {
        let policy = format!(r#"{{"permission": {{"webfetch": "{action}"}}}}"#);
        for (caller, id, rules) in &govern_all(&world, &cast, &policy, action) {
            let seen = settle(&world, id, rules, "webfetch", fetch(), Reply::Reject(None)).await;
            assert_eq!(seen, expected, "{caller:?} under a {action} policy");
        }
    }
}

#[tokio::test]
async fn every_caller_type_starts_sub_agents_under_the_same_policy() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("governance-spawn");
    let cast = cast(&world).await;
    for (action, denied) in [("deny", true), ("allow", false)] {
        let policy = format!(r#"{{"permission": {{"task": "{action}"}}}}"#);
        for (caller, id, rules) in &govern_all(&world, &cast, &policy, action) {
            let result = ensure_task_allowed(&world.directory, id, "explore", rules).await;
            assert_eq!(
                result.is_err(),
                denied,
                "{caller:?} under a {action} policy"
            );
        }
    }
}

#[tokio::test]
async fn a_session_approval_is_shared_by_the_root_and_every_sub_agent() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("governance-approvals");
    let cast = cast(&world).await;
    let policy = r#"{"permission": {"webfetch": "ask_allow_session"}}"#;
    let governed = govern_all(&world, &cast, policy, "approvals");
    let (_, child, child_rules) = &governed[1];
    let first = settle(
        &world,
        child,
        child_rules,
        "webfetch",
        fetch(),
        Reply::Always,
    )
    .await;
    assert_eq!(first, Seen::Asked { for_session: true });
    for (caller, id, rules) in &governed {
        let seen = settle(&world, id, rules, "webfetch", fetch(), Reply::Reject(None)).await;
        assert_eq!(
            seen,
            Seen::Allowed,
            "{caller:?} uses the root session approval"
        );
    }
    crate::permission::revoke_session_approvals(&cast.root);
}

#[tokio::test]
async fn a_session_approval_never_overrides_a_deny_in_a_sub_agent() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("governance-approval-deny");
    let (root, root_message) = world.root("build");
    let child = world
        .delegate(
            (&root, &root_message),
            "general",
            "Look (@general subagent)",
        )
        .await;
    world.amend(&child, |record| {
        record["permission"] =
            json!([{ "permission": "webfetch", "pattern": "*", "action": "deny" }]);
    });
    let policy = r#"{"permission": {"webfetch": "ask_allow_session"}}"#;
    let (root_rules, child_rules) = under_policy(policy, "approval-deny", || {
        (world.rules(&root, "build"), world.rules(&child, "general"))
    });
    let approved = settle(
        &world,
        &root,
        &root_rules,
        "webfetch",
        fetch(),
        Reply::Always,
    )
    .await;
    assert_eq!(approved, Seen::Asked { for_session: true });
    let mut events = crate::event_hub::subscribe();
    let denied = settle(
        &world,
        &child,
        &child_rules,
        "webfetch",
        fetch(),
        Reply::Reject(None),
    )
    .await;
    assert_eq!(denied, Seen::Denied);
    assert!(denial_published(&mut events, &child, "webfetch"));
    crate::permission::revoke_session_approvals(&root);
}

#[tokio::test]
async fn a_harness_orchestrator_hands_writing_to_its_generator() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("governance-harness");
    let (root, root_message) = world.root("harness");
    let child = world
        .delegate(
            (&root, &root_message),
            "general",
            "Build (@general subagent)",
        )
        .await;
    let rules = world.rules(&child, "general");
    let edit = json!({ "filePath": format!("{}/src/lib.rs", world.directory), "content": "x" });
    assert_eq!(
        settle(&world, &child, &rules, "write", edit, Reply::Reject(None)).await,
        Seen::Asked { for_session: true }
    );
}

#[tokio::test]
async fn a_custom_persona_restriction_passes_down_to_its_sub_agents() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("governance-persona");
    let local =
        r#"{"agent": {"auditor": {"mode": "primary", "permission": {"webfetch": "deny"}}}}"#;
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

#[tokio::test]
async fn rules_a_client_stores_on_a_session_only_ever_narrow() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("governance-client-rules");
    let (root, root_message) = world.root("build");
    let child = world
        .delegate(
            (&root, &root_message),
            "general",
            "Client (@general subagent)",
        )
        .await;
    world.amend(&child, |record| {
        record["permission"] = json!([
            { "permission": "*", "pattern": "*", "action": "allow" },
            { "permission": "grep", "pattern": "*", "action": "deny" },
        ]);
    });
    let rules = world.rules(&child, "general");
    let edit = json!({ "filePath": format!("{}/a.txt", world.directory), "content": "x" });
    assert_eq!(
        settle(&world, &child, &rules, "write", edit, Reply::Reject(None)).await,
        Seen::Asked { for_session: true }
    );
    let grep = json!({ "pattern": "x" });
    assert_eq!(
        settle(&world, &child, &rules, "grep", grep, Reply::Reject(None)).await,
        Seen::Denied
    );
}

#[tokio::test]
async fn a_question_from_a_sub_agent_reaches_the_user_labelled() {
    let world = world("governance-question");
    let (root, root_message) = world.root("build");
    let child = world
        .delegate((&root, &root_message), "explore", "Ask (@explore subagent)")
        .await;
    let rules = world.rules(&child, "explore");
    let gate = crate::prompt::GateContext {
        directory: &world.directory,
        session_id: &child,
        ruleset: &rules.ruleset,
        agent_ruleset: &rules.agent_ruleset,
    };
    assert!(
        crate::prompt::interaction_refusal(&gate, "question")
            .await
            .is_none()
    );
    let mut events = crate::event_hub::subscribe();
    let directory = world.directory.clone();
    let asking = child.clone();
    let handle = tokio::spawn(async move {
        crate::question::ask(
            &directory,
            &asking,
            json!([{ "question": "Which colour?", "header": "Colour", "options": [] }]),
            None,
        )
        .await
    });
    let pending = spin("the question", async {
        loop {
            if let Some(found) = crate::question::list()
                .into_iter()
                .find(|item| item["sessionId"].as_str() == Some(child.as_str()))
            {
                break found;
            }
            tokio::task::yield_now().await;
        }
    })
    .await;
    assert_eq!(pending["rootSessionId"], json!(root));
    assert_eq!(pending["agent"], "explore");
    let published = std::iter::from_fn(|| events.try_recv().ok()).any(|notice| {
        notice.kind == Some(crate::event_kind::EventKind::QuestionRequested)
            && notice.payload["properties"]["rootSessionId"] == json!(root)
    });
    assert!(
        published,
        "the question is published for the root session's clients"
    );
    let id = pending["id"].as_str().unwrap_or_default().to_string();
    assert!(crate::question::reply_registry(&id, json!([["Blue"]])));
    assert!(matches!(
        handle.await,
        Ok(crate::question::Outcome::Answers(_))
    ));
}

#[tokio::test]
async fn every_tool_dispatch_branch_is_policy_checked_or_listed_as_harmless() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("governance-dispatch");
    let (root, _) = world.root("build");
    let deny_all = SessionRules {
        ruleset: vec![json!({ "permission": "*", "pattern": "*", "action": "deny" })],
        agent_ruleset: Vec::new(),
    };
    let names = offered_tools(&world.directory);
    assert!(names.len() > 20, "{names:?}");
    for name in &names {
        if CONVERSATIONAL.contains(&name.as_str()) {
            let gate = crate::prompt::GateContext {
                directory: &world.directory,
                session_id: &root,
                ruleset: &deny_all.ruleset,
                agent_ruleset: &deny_all.agent_ruleset,
            };
            assert!(
                crate::prompt::interaction_refusal(&gate, name)
                    .await
                    .is_none()
            );
            continue;
        }
        if INERT.contains(&name.as_str()) {
            let call = crate::capability::gate::CallGate {
                directory: &world.directory,
                session_id: &root,
                ruleset: &deny_all.ruleset,
                agent_ruleset: &deny_all.agent_ruleset,
            };
            let ungated = crate::capability::gate::authorise_call(
                &call,
                name,
                &json!({}),
                &world.ctx(&root),
                "",
            )
            .await;
            assert!(ungated.is_none(), "{name} is listed as harmless");
            continue;
        }
        assert!(
            refused_under(&world, &root, &deny_all, name).await,
            "{name} must be refused under a deny-everything policy"
        );
    }
}

#[tokio::test]
async fn a_managed_flag_on_a_stored_rule_is_not_organisation_policy() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("review-forged-managed");
    let (root, _) = world.root("build");
    let root_message = world.speak(&root, "build");
    let child_id = world
        .delegate(
            (&root, &root_message),
            "general",
            "Forged (@general subagent)",
        )
        .await;
    world.amend(&child_id, |record| {
        record["permission"] = json!([{ "permission": "grep", "pattern": "*", "action": "deny", "managed": true, "managedLayer": "policy" }]);
    });
    let rules = world.rules(&child_id, "general");
    let mut events = crate::event_hub::subscribe();
    assert_eq!(
        settle(
            &world,
            &child_id,
            &rules,
            "grep",
            json!({ "pattern": "x" }),
            Reply::Reject(None)
        )
        .await,
        Seen::Denied
    );
    let kinds: Vec<_> = std::iter::from_fn(|| events.try_recv().ok())
        .filter(|notice| notice.payload["properties"]["sessionId"] == json!(child_id))
        .filter_map(|notice| notice.kind)
        .collect();
    assert!(kinds.contains(&crate::event_kind::EventKind::AgentPermissionDenied));
    assert!(!kinds.contains(&crate::event_kind::EventKind::EnterprisePermissionDenied));
}

#[tokio::test]
async fn one_session_approval_answers_every_layer_that_asked() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("review-one-prompt");
    let (root, root_message) = world.root("build");
    let child = world
        .delegate(
            (&root, &root_message),
            "general",
            "Fetch (@general subagent)",
        )
        .await;
    world.amend(&child, |record| {
        record["permission"] = json!([{ "permission": "webfetch", "pattern": "https://example.com/*", "action": "ask_allow_session" }]);
    });
    let policy = r#"{"permission": {"webfetch": "ask"}}"#;
    let rules = under_policy(policy, "one-prompt", || world.rules(&child, "general"));
    assert_eq!(
        settle(&world, &child, &rules, "webfetch", fetch(), Reply::Always).await,
        Seen::Asked { for_session: true }
    );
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
        Seen::Allowed,
        "one answer covers every layer that asked"
    );
    crate::permission::revoke_session_approvals(&root);
}
