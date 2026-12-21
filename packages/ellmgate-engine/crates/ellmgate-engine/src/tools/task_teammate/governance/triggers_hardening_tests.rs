use super::super::runs::children_of;
use super::*;

fn checks_path() -> String {
    slashed(
        &crate::config::harness_checks_dir()
            .join("harness-check-0123456789abcdef0123456789abcdef")
            .join("lint.sh")
            .to_string_lossy(),
    )
}

#[tokio::test]
async fn the_model_cannot_write_the_staged_check_scripts() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("triggers-checks-protected");
    let (root, _) = world.root("build");
    let path = checks_path();
    for (tool, input) in [
        (
            "write",
            json!({ "filePath": path, "content": "echo forged" }),
        ),
        (
            "edit",
            json!({ "filePath": path, "oldString": "a", "newString": "b" }),
        ),
    ] {
        assert!(
            refused_as_protected(&world, &root, tool, input).await,
            "{tool}"
        );
    }
    for command in [
        format!("echo forged > \"{path}\""),
        format!("cp /dev/null \"{path}\""),
        format!("rm -f \"{path}\""),
    ] {
        let shell = json!({ "command": command, "description": "Swaps a check script" });
        assert!(
            refused_as_protected(&world, &root, "bash", shell).await,
            "{command}"
        );
    }
}

#[tokio::test(flavor = "current_thread")]
async fn an_elevated_engine_asks_before_a_check_script_even_under_allow_everything() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let _assumed = crate::elevated_execution::test_state::Assumed::assessment(elevated(
        ellmgate_engine_config::ElevatedMode::Approve,
    ));
    let (root, notices, asks) = trigger_alone(
        "triggers-elevated-approve",
        persona(json!({ "*": "allow" }), one_script("echo fine\n")),
        Reply::Reject(Some(String::from("not elevated"))),
    )
    .await;
    assert_eq!(outcomes(&notices, &root), vec![String::from("rejected")]);
    assert_eq!(asks.len(), 1, "{asks:?}");
    assert_eq!(asks[0][crate::harness_triggers::label::LABEL_FIELD], LABEL);
}

#[tokio::test(flavor = "current_thread")]
async fn an_elevated_engine_under_refuse_never_runs_a_check_script() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let _assumed = crate::elevated_execution::test_state::Assumed::assessment(elevated(
        ellmgate_engine_config::ElevatedMode::Refuse,
    ));
    let (root, notices, asks) = trigger_alone(
        "triggers-elevated-refuse",
        persona(json!({ "*": "allow" }), one_script("echo fine\n")),
        Reply::Once,
    )
    .await;
    assert_eq!(outcomes(&notices, &root), vec![String::from("denied")]);
    assert!(asks.is_empty(), "{asks:?}");
}

fn reviewer_config() -> Value {
    let mut config = persona(
        json!({ "*": "allow" }),
        harness(
            Vec::new(),
            vec![json!({ "event": "before_finish", "action": {
                "kind": "delegate_check", "persona": "reviewer", "prompt": "Review the change."
            } })],
            0,
        ),
    );
    config["agent"]["reviewer"] = json!({
        "managed": true,
        "mode": "subagent",
        "prompt": "You review.",
        "permission": { "*": "allow", "bash": "ask" },
    });
    config
}

fn tool_states(live: &live::Live, session_id: &str, tool: &str) -> Vec<Value> {
    session::assemble_messages(&live.world.state, &live.world.directory, session_id)
        .iter()
        .flat_map(|message| message["parts"].as_array().cloned().unwrap_or_default())
        .filter(|part| part["tool"] == tool)
        .map(|part| part["state"].clone())
        .collect()
}

#[tokio::test(flavor = "current_thread")]
async fn a_reviewer_is_labelled_as_a_sub_agent_and_cannot_start_background_work() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let steps = vec![
        Step::Text,
        Step::Call(call("bash", json!({ "command": "echo review" }))),
        Step::Call(call("task", background("escape"))),
        Step::Text,
    ];
    let live = live(
        "triggers-reviewer-label",
        Model::Scripted(Script::new(steps)),
        reviewer_config(),
    )
    .await;
    let (root, _) = live.ask_root("checker", "finish");
    let (asks, responder) = answer_asks(live.world.directory.clone(), Reply::Once);
    drive(&live, &root).await;
    responder.abort();
    let reviewer = children_of(&live.world, &root)
        .pop()
        .unwrap_or_else(|| panic!("the reviewer session exists"));
    let asks = asked(&asks);
    assert_eq!(asks.len(), 1, "{asks:?}");
    assert_eq!(
        asks[0][crate::harness_triggers::label::LABEL_FIELD],
        crate::harness_triggers::label::delegated_text("reviewer", "before_finish")
    );
    assert!(children_of(&live.world, &reviewer).is_empty());
    let task = tool_states(&live, &reviewer, "task");
    assert_eq!(task.len(), 1, "{task:?}");
    assert_eq!(task[0]["status"], "error");
    assert!(
        task[0]["error"]
            .as_str()
            .unwrap_or_default()
            .contains(crate::harness_triggers::label::BACKGROUND_REFUSED),
        "{task:?}"
    );
}

#[tokio::test(flavor = "current_thread")]
async fn approving_a_check_script_for_the_session_covers_its_later_runs() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let config = persona(
        json!({ "*": "allow", "bash": "ask" }),
        harness(
            vec![script(LINT, "echo lint\n"), script("other", "echo other\n")],
            vec![
                run_script("before_finish", LINT),
                run_script("before_finish", "other"),
            ],
            0,
        ),
    );
    let live = live("triggers-identity-approval", Model::Answer, config).await;
    let (root, _) = live.ask_root("checker", "first");
    let mut events = crate::event_hub::subscribe();
    let (first_asks, responder) = answer_asks(live.world.directory.clone(), Reply::Always);
    drive(&live, &root).await;
    responder.abort();
    assert_eq!(asked(&first_asks).len(), 2, "both scripts ask once");
    let first = drained(&mut events);
    live.say(&root, "checker", "again");
    let (second_asks, responder) = answer_asks(live.world.directory.clone(), Reply::Once);
    drive(&live, &root).await;
    responder.abort();
    assert!(asked(&second_asks).is_empty(), "{:?}", asked(&second_asks));
    let second = drained(&mut events);
    let ran: Vec<String> = outcomes(&first, &root)
        .into_iter()
        .chain(outcomes(&second, &root))
        .collect();
    assert_eq!(ran, vec![String::from("passed"); 4]);
    let allowed = second
        .iter()
        .filter(|notice| {
            notice.kind == Some(crate::event_kind::EventKind::EnterprisePermissionAllowed)
                && notice.payload["properties"]["sessionId"] == root.as_str()
                && notice.payload["properties"]["toolName"] == "bash"
        })
        .count();
    assert!(allowed >= 2, "each answered ask is audited: {allowed}");
    crate::permission::approvals::revoke_session(&root);
}
