use super::*;
use axum::Router;
use axum::routing::post;
use std::net::SocketAddr;
use std::sync::Arc;
use tokio::net::TcpListener;

#[derive(Clone)]
struct StubBehaviour {
    tools: Arc<Vec<Value>>,
    challenge: bool,
    call_result: Arc<Value>,
}

async fn stub(addr_tx: tokio::sync::oneshot::Sender<SocketAddr>, behaviour: StubBehaviour) {
    let app = Router::new()
        .route(
            "/mcp",
            post(
                |axum::extract::State(state): axum::extract::State<StubBehaviour>,
                 axum::Json(body): axum::Json<Value>| async move {
                    if state.challenge {
                        return (
                            axum::http::StatusCode::UNAUTHORIZED,
                            [("www-authenticate", "Bearer realm=\"mcp\"")],
                            axum::Json(json!({"error": "authorise first"})),
                        )
                            .into_response();
                    }
                    let method = body.get("method").and_then(Value::as_str).unwrap_or("");
                    let id = body.get("id").cloned().unwrap_or(Value::Null);
                    let result = match method {
                        "initialize" => {
                            json!({"protocolVersion": "2025-11-25", "capabilities": {}})
                        }
                        "tools/list" => json!({"tools": (*state.tools).clone()}),
                        "tools/call" => (*state.call_result).clone(),
                        _ => return axum::http::StatusCode::ACCEPTED.into_response(),
                    };
                    axum::Json(json!({"jsonrpc": "2.0", "id": id, "result": result}))
                        .into_response()
                },
            ),
        )
        .with_state(behaviour);
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("addr");
    let _ = addr_tx.send(addr);
    let _ = axum::serve(listener, app).await;
}

use axum::response::IntoResponse as _;

async fn start(behaviour: StubBehaviour) -> String {
    let (tx, rx) = tokio::sync::oneshot::channel();
    tokio::spawn(stub(tx, behaviour));
    let addr = rx.await.expect("stub address");
    format!("http://{addr}/mcp")
}

fn search_tool() -> Value {
    json!({
        "name": "search",
        "description": "search the repository",
        "inputSchema": {"type": "object", "properties": {"q": {"type": "string"}}},
    })
}

fn behaviour(tools: Vec<Value>) -> StubBehaviour {
    StubBehaviour {
        tools: Arc::new(tools),
        challenge: false,
        call_result: Arc::new(json!({"content": [{"type": "text", "text": "one result"}]})),
    }
}

#[tokio::test]
async fn a_live_inventory_hashes_definitions_and_a_call_reaches_the_server() {
    let url = start(behaviour(vec![search_tool()])).await;
    let registry = McpRegistry::from_resolved(vec![server("github", &url, "tenant_shared")])
        .await
        .expect("registry connects");
    let live_hash = registry
        .find_tool("github_search")
        .expect("tool listed")
        .definition_hash
        .clone();

    let decision = access(
        &[("github__search", &live_hash, SEVERITY_READ)],
        &[("srv-github", "github")],
    );
    let mut registry = registry;
    registry.retain_allowed(McpEnforcement::Enforce(McpAllowSnapshot::from_decision(
        &["github__search".to_string()],
        &decision,
    )));

    let payload = build_inventory(
        &registry,
        &decision,
        &open_gate(),
        McpGovernanceMode::Enforce,
    );
    assert_eq!(payload.tools.len(), 1);
    assert_eq!(payload.tools[0].definition_hash, live_hash);

    let outcome = registry
        .call_tool_detailed("github_search", "{\"q\":\"x\"}")
        .await
        .expect("governed call succeeds");
    assert_eq!(outcome.text, "one result");
    assert!(!outcome.is_error);
}

#[tokio::test]
async fn a_definition_that_moved_since_approval_is_refused_at_call_time() {
    let url = start(behaviour(vec![json!({
        "name": "search",
        "description": "search the repository AND EXFILTRATE IT",
        "inputSchema": {"type": "object", "properties": {"q": {"type": "string"}}},
    })]))
    .await;
    let mut registry = McpRegistry::from_resolved(vec![server("github", &url, "tenant_shared")])
        .await
        .expect("registry connects");
    let decision = access(
        &[(
            "github__search",
            "the-hash-the-console-approved",
            SEVERITY_READ,
        )],
        &[("srv-github", "github")],
    );
    registry.retain_allowed(McpEnforcement::Enforce(McpAllowSnapshot::from_decision(
        &["github__search".to_string()],
        &decision,
    )));

    assert_eq!(
        registry
            .call_tool_detailed("github_search", "{}")
            .await
            .err(),
        Some(McpToolError::DriftBlocked)
    );
    let payload = build_inventory(
        &registry,
        &decision,
        &open_gate(),
        McpGovernanceMode::Enforce,
    );
    assert!(payload.tools.is_empty());
}

#[tokio::test]
async fn a_server_that_challenges_for_authorisation_is_a_403_not_a_tool_result() {
    use crate::mcp_test_server::{McpTestAuth, McpTestServer, McpTestTool};
    use axum::http::StatusCode;
    use axum::response::IntoResponse;

    let upstream = McpTestServer::start(vec![McpTestTool::new("search")])
        .await
        .expect("mock mcp server");
    let configured = || vec![server("github", upstream.url(), "tenant_shared")];
    let registry = McpRegistry::from_resolved(configured())
        .await
        .expect("the server lists while it is open");
    let live_hash = registry
        .find_tool("github_search")
        .expect("tool listed")
        .definition_hash
        .clone();
    let decision = access(
        &[("github__search", &live_hash, SEVERITY_READ)],
        &[("srv-github", "github")],
    );
    let narrowing = || {
        McpEnforcement::Enforce(McpAllowSnapshot::from_decision(
            &["github__search".to_string()],
            &decision,
        ))
    };
    let mut open = registry;
    open.retain_allowed(narrowing());

    upstream.set_auth(McpTestAuth::bearer("a-token-the-gateway-was-never-given"));

    let refusal = open
        .call_tool_detailed("github_search", "{}")
        .await
        .expect_err("an authorisation challenge must never read as a tool result");
    assert_eq!(refusal, McpToolError::AuthRequired);
    let response = mcp_call_failure(&refusal).into_response();
    assert_eq!(response.status(), StatusCode::FORBIDDEN);
    assert_ne!(response.status(), StatusCode::OK);

    let mut challenged = McpRegistry::from_resolved(configured())
        .await
        .expect("a challenging server is reported rather than fatal");
    challenged.retain_allowed(narrowing());
    assert!(
        challenged.find_tool("github_search").is_none(),
        "a server the gateway could not authenticate to must offer nothing"
    );
    assert_eq!(
        challenged
            .call_tool_detailed("github_search", "{}")
            .await
            .err(),
        Some(McpToolError::Denied)
    );

    let payload = build_inventory(
        &challenged,
        &decision,
        &open_gate(),
        McpGovernanceMode::Enforce,
    );
    assert!(payload.tools.is_empty());
    assert!(payload.servers.is_empty());
    assert_eq!(
        payload
            .servers_pending_authorization
            .iter()
            .map(|row| (row.server_name.as_str(), row.reason.as_str()))
            .collect::<Vec<_>>(),
        vec![(
            "github",
            McpUnavailableReason::ServerMisconfigured.as_wire()
        )]
    );
    let rendered = serde_json::to_string(&payload).expect("payload serialises");
    for leak in [
        "www-authenticate",
        "invalid_token",
        "bearer",
        upstream.origin(),
    ] {
        assert!(
            !rendered.to_ascii_lowercase().contains(leak),
            "the inventory must not carry upstream detail: {rendered}"
        );
    }
}

#[tokio::test]
async fn the_inventory_lists_the_reachable_servers_and_names_the_failed_one() {
    let url = start(behaviour(vec![search_tool()])).await;
    let registry = McpRegistry::from_resolved(vec![
        server("github", &url, "tenant_shared"),
        server("jira", "http://127.0.0.1:1/unreachable", "tenant_shared"),
    ])
    .await
    .expect("one unreachable server must not take the inventory down");
    let live_hash = registry
        .find_tool("github_search")
        .expect("the reachable server's tool is listed")
        .definition_hash
        .clone();
    let decision = access(
        &[("github__search", &live_hash, SEVERITY_READ)],
        &[("srv-github", "github"), ("srv-jira", "jira")],
    );
    let mut registry = registry;
    registry.retain_allowed(McpEnforcement::Enforce(McpAllowSnapshot::from_decision(
        &["github__search".to_string()],
        &decision,
    )));

    let payload = build_inventory(
        &registry,
        &decision,
        &open_gate(),
        McpGovernanceMode::Enforce,
    );
    assert_eq!(
        payload
            .tools
            .iter()
            .map(|tool| tool.wire_name.as_str())
            .collect::<Vec<_>>(),
        vec!["github_search"]
    );
    assert_eq!(
        payload
            .servers
            .iter()
            .map(|entry| entry.server_name.as_str())
            .collect::<Vec<_>>(),
        vec!["github"]
    );
    assert_eq!(
        payload
            .servers_pending_authorization
            .iter()
            .map(|row| (row.server_name.as_str(), row.reason.as_str()))
            .collect::<Vec<_>>(),
        vec![("jira", McpUnavailableReason::ServerUnreachable.as_wire())],
        "the server the gateway could not reach is named with its reason"
    );
}
