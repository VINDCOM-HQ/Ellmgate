use super::mcp_test_support::{call, fresh, pending_id};
use super::*;
use serde_json::json;

fn reached_dispatch(result: &anyhow::Result<tools::ToolResult>) -> bool {
    result.as_ref().err().is_some_and(|error| {
        error
            .downcast_ref::<crate::mcp_client::DispatchFailure>()
            .is_some_and(|failure| failure.safe_code() == "mcp_unavailable")
    })
}

async fn prompted_mcp(
    tag: &str,
    severity: crate::mcp_client::Severity,
    ruleset: Vec<Value>,
) -> Value {
    let directory = format!("/tmp/tool-default-{tag}");
    let session_id = format!("session-tool-default-{tag}");
    let tool_name = format!("tool_default_{tag}");
    let handle = tokio::spawn({
        let directory = directory.clone();
        let session_id = session_id.clone();
        let tool_name = tool_name.clone();
        async move {
            let client = reqwest::Client::new();
            let inventory = fresh(&tool_name, severity);
            dispatch_mcp_tool(
                call(&client, &inventory, &directory, &session_id, &ruleset),
                &tool_name,
                &json!({ "q": "x" }),
            )
            .await
        }
    });
    let request_id = pending_id(&session_id).await;
    let request = crate::permission::list()
        .into_iter()
        .find(|item| item.get("id").and_then(Value::as_str) == Some(request_id.as_str()))
        .unwrap_or(Value::Null);
    let _ = crate::permission::respond(
        &directory,
        &request_id,
        crate::permission::Reply::Reject(None),
    );
    let _ = handle.await;
    request
}

#[tokio::test]
async fn a_read_mcp_tool_no_rule_matches_runs_without_asking() {
    let client = reqwest::Client::new();
    let tool_name = "tool_default_read";
    let inventory = fresh(tool_name, crate::mcp_client::Severity::Read);
    let (result, _) = dispatch_mcp_tool(
        call(
            &client,
            &inventory,
            "/tmp/tool-default-read",
            "session-tool-default-read",
            &[],
        ),
        tool_name,
        &json!({}),
    )
    .await;
    assert!(reached_dispatch(&result), "{result:?}");
}

#[tokio::test]
async fn an_unknown_mcp_tool_asks_and_offers_this_exact_call_for_the_session() {
    let request = prompted_mcp("unknown", crate::mcp_client::Severity::Unknown, Vec::new()).await;
    assert_eq!(request["allowForSession"], json!(true), "{request}");
}

#[tokio::test]
async fn a_destructive_or_forced_mcp_tool_asks_every_time() {
    for (tag, severity) in [
        ("change", crate::mcp_client::Severity::Destructive),
        ("forced", crate::mcp_client::Severity::Forced),
    ] {
        let request = prompted_mcp(tag, severity, Vec::new()).await;
        assert_eq!(request["allowForSession"], json!(false), "{tag}: {request}");
    }
}

#[tokio::test]
async fn a_custom_rule_still_decides_over_the_default() {
    let tool_name = "tool_default_custom";
    let ruleset =
        vec![json!({ "permission": tool_name, "pattern": "*", "action": "deny", "managed": true })];
    let client = reqwest::Client::new();
    let inventory = fresh(tool_name, crate::mcp_client::Severity::Read);
    let (result, _) = dispatch_mcp_tool(
        call(
            &client,
            &inventory,
            "/tmp/tool-default-custom",
            "session-tool-default-custom",
            &ruleset,
        ),
        tool_name,
        &json!({}),
    )
    .await;
    assert!(!reached_dispatch(&result));
    assert!(result.is_err());
    let asked = prompted_mcp(
        "custom-ask",
        crate::mcp_client::Severity::Read,
        vec![json!({ "permission": "tool_default_custom-ask", "pattern": "*", "action": "ask", "managed": true })],
    )
    .await;
    assert_eq!(asked["permission"], json!("tool_default_custom-ask"));
}

#[tokio::test]
async fn a_plugin_tool_listed_read_only_runs_and_any_other_asks_every_time() {
    let listed_session = "session-tool-default-plugin-listed";
    crate::capability::controls::test_controls::set(
        listed_session,
        crate::capability::controls::from_value(Some(&json!([
            { "id": "read_only", "version": 2, "params": { "readOnlyTools": ["plugin_lookup"] } }
        ]))),
    );
    let (result, _) = dispatch_declarative_tool(
        "/tmp/tool-default-plugin-listed",
        listed_session,
        "plugin_lookup",
        &json!({}),
        &[],
        &[],
    )
    .await;
    let output = result.map(|result| result.output).unwrap_or_default();
    assert!(output.contains("Unknown declarative tool"), "{output}");

    let directory = "/tmp/tool-default-plugin-other";
    let session_id = "session-tool-default-plugin-other";
    let handle = tokio::spawn(async move {
        dispatch_declarative_tool(
            directory,
            session_id,
            "plugin_change",
            &json!({ "q": "x" }),
            &[],
            &[],
        )
        .await
    });
    let request_id = pending_id(session_id).await;
    assert_eq!(
        crate::permission::respond(directory, &request_id, crate::permission::Reply::Always),
        Err(crate::permission::ReplyRefusal::AlwaysNotPermitted)
    );
    let _ = crate::permission::respond(
        directory,
        &request_id,
        crate::permission::Reply::Reject(None),
    );
    let _ = handle.await;
}
