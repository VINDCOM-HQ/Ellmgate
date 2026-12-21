use super::*;
use serde_json::json;

fn test_ctx() -> ToolContext {
    ToolContext {
        session_id: String::new(),
        message_id: String::new(),
        worktree: String::from("/tmp"),
        cwd: String::from("/tmp"),
        directory: String::from("/tmp"),
    }
}

async fn wait_for_pending_permission(session_id: &str) -> String {
    for _ in 0..1000 {
        if let Some(item) = crate::permission::list()
            .into_iter()
            .find(|item| item.get("sessionId").and_then(Value::as_str) == Some(session_id))
        {
            return item
                .get("id")
                .and_then(Value::as_str)
                .map(String::from)
                .expect("pending permission has an id");
        }
        tokio::task::yield_now().await;
    }
    panic!("permission request never appeared in pending list");
}

#[test]
fn rm_dash_f_and_rm_dash_rf_classify_to_the_identical_capability() {
    let rf = crate::capability::analyse_and_pin("rm -rf /tmp/x", "/bin/bash", "/tmp").0;
    let f = crate::capability::analyse_and_pin("rm -f /tmp/x", "/bin/bash", "/tmp").0;
    assert!(
        rf.capabilities
            .contains(&crate::capability::Capability::FileDelete)
    );
    assert_eq!(rf.capabilities, f.capabilities);
}

#[tokio::test]
async fn dispatch_bash_tool_enforces_a_literal_bash_pattern_rule_even_though_rm_also_matches_a_capability_category()
 {
    let directory = "/tmp/bash-dispatch-test-literal-deny";
    let session_id = "session-bash-dispatch-literal-deny";
    let ruleset = vec![
        json!({ "permission": "bash:file_delete", "action": "allow", "pattern": "*" }),
        json!({ "permission": "bash", "action": "deny", "pattern": "rm -rf *" }),
    ];

    let (result, halt) = dispatch_bash_tool(
        directory,
        session_id,
        &json!({ "command": "rm -rf /tmp/x" }),
        &ruleset,
        &[],
        test_ctx(),
    )
    .await;

    let error =
        result.expect_err("a command matching the literal `bash` deny pattern must not succeed");
    assert_eq!(error.to_string(), "Organisation Policy Denial");
    assert!(!halt);
}

#[tokio::test]
async fn dispatch_bash_tool_does_not_apply_an_rm_dash_rf_deny_rule_to_rm_dash_f() {
    let directory = "/tmp/bash-dispatch-test-literal-distinct";
    let session_id = "session-bash-dispatch-literal-distinct";
    let ruleset = vec![
        json!({ "permission": "bash:file_delete", "action": "allow", "pattern": "*" }),
        json!({ "permission": "bash", "action": "deny", "pattern": "rm -rf *" }),
    ];

    let handle = tokio::spawn({
        let directory = directory.to_string();
        let session_id = session_id.to_string();
        let ruleset = ruleset.clone();
        async move {
            dispatch_bash_tool(
                &directory,
                &session_id,
                &json!({ "command": "rm -f /tmp/ellmgate-dispatch-bash-test-does-not-exist-xyz" }),
                &ruleset,
                &[],
                test_ctx(),
            )
            .await
        }
    });

    let request_id = wait_for_pending_permission(session_id).await;
    crate::permission::respond(
        directory,
        &request_id,
        crate::permission::Reply::Reject(None),
    )
    .expect("the reply is accepted");

    let (result, halt) = handle.await.unwrap();
    let error = result
        .expect_err("rejecting the pending ask must surface as a rejection, not a policy denial");
    assert_eq!(
        error.to_string(),
        "The user rejected permission to use this specific tool call."
    );
    assert!(halt);
}

#[tokio::test]
async fn dispatch_bash_tool_still_enforces_the_default_protected_path_safety_net_for_a_category_classified_command()
 {
    let directory = "/tmp/bash-dispatch-test-protected-path";
    let session_id = "session-bash-dispatch-protected-path";
    let ruleset =
        vec![json!({ "permission": "bash:file_delete", "action": "allow", "pattern": "*" })];

    let (result, halt) = dispatch_bash_tool(
        directory,
        session_id,
        &json!({ "command": "rm .pypirc" }),
        &ruleset,
        &[],
        test_ctx(),
    )
    .await;

    let error = result.expect_err(
        "deleting a DEFAULT_PROTECTED_PATHS entry must be denied even for a category-classified command",
    );
    assert_eq!(error.to_string(), "Organisation Policy Denial");
    assert!(!halt);
}

#[tokio::test]
async fn dispatch_bash_tool_still_asks_the_plain_bash_permission_when_no_category_matches() {
    let directory = "/tmp/bash-dispatch-test-no-category";
    let session_id = "session-bash-dispatch-no-category";
    let ruleset = vec![json!({ "permission": "bash", "action": "deny", "pattern": "ls *" })];

    let (result, halt) = dispatch_bash_tool(
        directory,
        session_id,
        &json!({ "command": "ls -la" }),
        &ruleset,
        &[],
        test_ctx(),
    )
    .await;

    let error =
        result.expect_err("a plain bash deny rule must still apply to a non-categorised command");
    assert_eq!(error.to_string(), "Organisation Policy Denial");
    assert!(!halt);
}
