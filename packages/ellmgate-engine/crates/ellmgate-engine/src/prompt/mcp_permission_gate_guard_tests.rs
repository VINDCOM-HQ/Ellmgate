use super::mcp_test_support::{call, fresh, pending_id};
use super::*;
use serde_json::json;

async fn next_event_for(
    events: &mut tokio::sync::broadcast::Receiver<crate::event_hub::Notice>,
    event_type: &str,
    session_id: &str,
) -> Value {
    for _ in 0..2000 {
        match events.try_recv() {
            Ok(event) => {
                let payload = event.payload;
                let matches_type = payload.get("type").and_then(Value::as_str) == Some(event_type);
                let matches_session = payload
                    .get("properties")
                    .and_then(|properties| properties.get("sessionId"))
                    .and_then(Value::as_str)
                    == Some(session_id);
                if matches_type && matches_session {
                    return payload;
                }
            }
            Err(tokio::sync::broadcast::error::TryRecvError::Empty) => {
                tokio::task::yield_now().await;
            }
            Err(error) => panic!("bus subscription failed: {error:?}"),
        }
    }
    panic!("never observed a {event_type} event for {session_id}");
}

#[tokio::test]
async fn an_mcp_call_with_no_standing_rule_asks_the_human_with_mcp_metadata_and_a_scoped_pattern() {
    let directory = "/tmp/mcp-gate-guard-asks";
    let session_id = "session-mcp-gate-guard-asks";
    let tool_name = "guard_asks_mcp_tool";
    let mut events = crate::event_hub::subscribe();

    let handle = tokio::spawn({
        let directory = directory.to_string();
        let session_id = session_id.to_string();
        let tool_name = tool_name.to_string();
        async move {
            let client = reqwest::Client::new();
            let inventory = fresh(&tool_name, crate::mcp_client::Severity::Unknown);
            dispatch_mcp_tool(
                call(&client, &inventory, &directory, &session_id, &[]),
                &tool_name,
                &json!({ "path": "/etc/hosts" }),
            )
            .await
        }
    });

    let asked = next_event_for(&mut events, "approval.requested", session_id).await;
    let properties = &asked["properties"];
    assert_eq!(
        properties["metadata"]["mcp"],
        json!(true),
        "an MCP permission request must be marked is_mcp so forbids_blanket_always and is_audited apply"
    );
    let patterns = properties["patterns"]
        .as_array()
        .expect("the request carries patterns")
        .clone();
    assert_eq!(
        patterns,
        vec![json!("guard_asks_mcp_tool(path=/etc/hosts)")]
    );
    assert!(
        !patterns.iter().any(|pattern| pattern == "*"),
        "an MCP approval must never be offered as a blanket wildcard"
    );

    let request_id = pending_id(session_id).await;
    crate::permission::respond(
        directory,
        &request_id,
        crate::permission::Reply::Reject(None),
    )
    .expect("the reply is accepted");
    let (result, _) = handle.await.expect("dispatch task joined");
    assert!(result.is_err(), "a rejected MCP call must not execute");
}

fn session_rule() -> Vec<serde_json::Value> {
    vec![
        json!({ "permission": "guard_always_mcp_tool", "pattern": "*", "action": "ask_allow_session" }),
    ]
}

#[tokio::test]
async fn an_always_reply_on_an_mcp_call_never_becomes_a_blanket_grant() {
    let directory = "/tmp/mcp-gate-guard-always";
    let session_id = "session-mcp-gate-guard-always";
    let tool_name = "guard_always_mcp_tool";

    assert!(
        crate::permission::forbids_blanket_always(tool_name, true),
        "every MCP permission must be barred from a blanket standing grant"
    );

    let first = tokio::spawn({
        let directory = directory.to_string();
        let session_id = session_id.to_string();
        let tool_name = tool_name.to_string();
        async move {
            let client = reqwest::Client::new();
            let inventory = fresh(&tool_name, crate::mcp_client::Severity::Read);
            dispatch_mcp_tool(
                call(
                    &client,
                    &inventory,
                    &directory,
                    &session_id,
                    &session_rule(),
                ),
                &tool_name,
                &json!({ "repository": "alpha" }),
            )
            .await
        }
    });
    let request_id = pending_id(session_id).await;
    crate::permission::respond(directory, &request_id, crate::permission::Reply::Always)
        .expect("the reply is accepted");
    let _ = first.await.expect("first dispatch joined");

    let second = tokio::spawn({
        let directory = directory.to_string();
        let session_id = session_id.to_string();
        let tool_name = tool_name.to_string();
        async move {
            let client = reqwest::Client::new();
            let inventory = fresh(&tool_name, crate::mcp_client::Severity::Read);
            dispatch_mcp_tool(
                call(
                    &client,
                    &inventory,
                    &directory,
                    &session_id,
                    &session_rule(),
                ),
                &tool_name,
                &json!({ "repository": "beta" }),
            )
            .await
        }
    });
    let second_request_id = pending_id(session_id).await;
    assert!(
        !second_request_id.is_empty(),
        "a different argument shape must re-prompt: the earlier always was scoped, not blanket"
    );
    crate::permission::respond(
        directory,
        &second_request_id,
        crate::permission::Reply::Reject(None),
    )
    .expect("the reply is accepted");
    let _ = second.await.expect("second dispatch joined");
}

#[tokio::test]
async fn an_allowed_mcp_call_is_always_audited() {
    let directory = "/tmp/mcp-gate-guard-audit";
    let session_id = "session-mcp-gate-guard-audit";
    let tool_name = "guard_audit_mcp_tool";
    let ruleset = vec![json!({ "permission": tool_name, "action": "allow", "pattern": "*" })];
    let client = reqwest::Client::new();
    let inventory = fresh(tool_name, crate::mcp_client::Severity::Read);
    let mut events = crate::event_hub::subscribe();

    let _ = dispatch_mcp_tool(
        call(&client, &inventory, directory, session_id, &ruleset),
        tool_name,
        &json!({}),
    )
    .await;

    let allowed = next_event_for(&mut events, "enterprise.permission.allowed", session_id).await;
    assert_eq!(allowed["properties"]["toolName"], json!(tool_name));
}

#[tokio::test]
async fn a_denied_mcp_call_never_reaches_dispatch() {
    let directory = "/tmp/mcp-gate-guard-deny";
    let session_id = "session-mcp-gate-guard-deny";
    let tool_name = "guard_deny_mcp_tool";
    let ruleset = vec![json!({ "permission": tool_name, "action": "deny", "pattern": "*" })];
    let client = reqwest::Client::new();
    let inventory = fresh(tool_name, crate::mcp_client::Severity::Read);

    let (result, halt) = dispatch_mcp_tool(
        call(&client, &inventory, directory, session_id, &ruleset),
        tool_name,
        &json!({}),
    )
    .await;

    let error = result.expect_err("a denied MCP tool call must not succeed");
    assert_eq!(error.to_string(), "Organisation Policy Denial");
    assert!(!halt);
}
