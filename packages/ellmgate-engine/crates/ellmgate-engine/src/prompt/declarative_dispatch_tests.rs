use super::*;
use serde_json::json;

#[tokio::test]
async fn dispatch_declarative_tool_respects_deny_policy_before_calling_dispatch() {
    let directory = "/tmp/declarative-dispatch-test-deny";
    let session_id = "session-declarative-dispatch-deny";
    let tool_name = "test_declarative_dispatch_deny_tool";
    let ruleset = vec![json!({ "permission": tool_name, "action": "deny", "pattern": "*" })];

    let (result, halt) =
        dispatch_declarative_tool(directory, session_id, tool_name, &json!({}), &ruleset, &[])
            .await;

    let error = result.expect_err("a denied declarative tool call must not succeed");
    assert_eq!(error.to_string(), "Organisation Policy Denial");
    assert!(
        !halt,
        "a policy denial is not a user rejection and must not halt the run loop"
    );
}

#[tokio::test]
async fn dispatch_declarative_tool_reaches_dispatch_layer_when_allowed() {
    let directory = "/tmp/declarative-dispatch-test-allow";
    let session_id = "session-declarative-dispatch-allow";
    let tool_name = "test_declarative_dispatch_allow_tool";
    let ruleset = vec![json!({ "permission": tool_name, "action": "allow", "pattern": "*" })];

    let (result, halt) =
        dispatch_declarative_tool(directory, session_id, tool_name, &json!({}), &ruleset, &[])
            .await;

    let tool_result = result.expect("an allowed declarative tool call must reach dispatch()");
    assert!(tool_result.output.contains("Unknown declarative tool"));
    assert!(!halt);
}

#[tokio::test]
async fn a_declarative_tool_has_no_trusted_risk_so_it_never_offers_a_session_approval() {
    let directory = "/tmp/declarative-dispatch-test-session";
    let session_id = "session-declarative-dispatch-session";
    let tool_name = "test_declarative_dispatch_session_tool";

    let handle = tokio::spawn({
        let directory = directory.to_string();
        let session_id = session_id.to_string();
        let tool_name = tool_name.to_string();
        async move {
            let ruleset = vec![json!({
                "permission": tool_name,
                "action": "ask_allow_session",
                "pattern": "*",
            })];
            dispatch_declarative_tool(
                &directory,
                &session_id,
                &tool_name,
                &json!({ "q": "x" }),
                &ruleset,
                &[],
            )
            .await
        }
    });

    let request_id = super::mcp_test_support::pending_id(session_id).await;
    assert_eq!(
        crate::permission::respond(directory, &request_id, crate::permission::Reply::Always),
        Err(crate::permission::ReplyRefusal::AlwaysNotPermitted),
        "a plugin tool is treated as destructive for approval purposes"
    );
    crate::permission::respond(directory, &request_id, crate::permission::Reply::Once)
        .expect("a single approval is accepted");
    let _ = handle.await.expect("dispatch joined");
}
