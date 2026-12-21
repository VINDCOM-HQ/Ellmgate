use super::*;

fn lead(tool_set: &[&str]) -> Value {
    json!({
        "managed": true,
        "mode": "primary",
        "prompt": "You lead.",
        "permission": { "*": "allow" },
        "harness": { "version": 1, "toolSet": tool_set },
    })
}

fn checker_with(harness_value: Value) -> Value {
    json!({
        "managed": true,
        "mode": "all",
        "prompt": "You check your work.",
        "permission": { "*": "allow" },
        "harness": harness_value,
    })
}

fn delegate_check() -> Value {
    harness(
        Vec::new(),
        vec![json!({ "event": "before_finish", "action": {
            "kind": "delegate_check", "persona": "reviewer", "prompt": "Review the change."
        } })],
        0,
    )
}

fn reviewer() -> Value {
    json!({
        "managed": true,
        "mode": "subagent",
        "prompt": "You review.",
        "permission": { "*": "allow" },
    })
}

fn team(lead_tools: &[&str], checker_harness: Value) -> Value {
    json!({ "agent": {
        "lead": lead(lead_tools),
        "checker": checker_with(checker_harness),
        "reviewer": reviewer(),
    } })
}

async fn child_turn(name: &str, config: Value) -> (String, Vec<crate::event_hub::Notice>) {
    let live = live(name, Model::Answer, config).await;
    let (root, root_message) = live.world.root("lead");
    let child = live
        .world
        .delegate(
            (&root, &root_message),
            "checker",
            "Check (@checker subagent)",
        )
        .await;
    live.say(&child, "checker", "check");
    let mut events = crate::event_hub::subscribe();
    let (_asks, responder) = answer_asks(live.world.directory.clone(), Reply::Once);
    drive(&live, &child).await;
    responder.abort();
    (child, drained(&mut events))
}

#[tokio::test(flavor = "current_thread")]
async fn a_check_script_is_refused_when_the_delegator_withholds_the_shell() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let (child, notices) = child_turn(
        "triggers-withheld-shell",
        team(
            &["invalid", "question", "read", "task"],
            one_script("npm test\n"),
        ),
    )
    .await;
    assert_eq!(outcomes(&notices, &child), vec![String::from("denied")]);
    assert_eq!(denials(&notices, &child, "bash"), 1);
}

#[tokio::test(flavor = "current_thread")]
async fn a_delegate_check_is_refused_when_the_delegator_withholds_the_task_tool() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let (child, notices) = child_turn(
        "triggers-withheld-task",
        team(
            &["invalid", "question", "read", "teammate"],
            delegate_check(),
        ),
    )
    .await;
    assert_eq!(outcomes(&notices, &child), vec![String::from("denied")]);
    assert_eq!(denials(&notices, &child, "task"), 1);
}

#[tokio::test(flavor = "current_thread")]
async fn a_check_script_is_refused_when_its_own_tool_set_leaves_out_the_shell() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let mut own = one_script("npm test\n");
    own["toolSet"] = json!(["invalid", "question", "read"]);
    let config = json!({ "agent": { "checker": checker_with(own) } });
    let (root, notices, _) = trigger_alone("triggers-own-tool-set", config, Reply::Once).await;
    assert_eq!(outcomes(&notices, &root), vec![String::from("denied")]);
    assert_eq!(denials(&notices, &root, "bash"), 1);
}
