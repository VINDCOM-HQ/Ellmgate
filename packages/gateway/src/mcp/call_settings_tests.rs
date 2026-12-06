use std::time::{Duration, Instant};

use axum::Router;
use axum::response::IntoResponse;
use axum::routing::post;
use serde_json::{Value, json};
use tokio::net::TcpListener;

use super::governance_tests::{access, enforced, remote_server};
use super::*;
use crate::mcp_test_server::{McpTestServer, McpTestTool, McpToolBehaviour};

fn with_timeouts(server: ResolvedMcpServer, connect_ms: u64, call_ms: u64) -> ResolvedMcpServer {
    ResolvedMcpServer {
        connect_timeout_ms: connect_ms,
        tool_call_timeout_ms: call_ms,
        ..server
    }
}

async fn governed(server: ResolvedMcpServer) -> McpRegistry {
    let mut registry = McpRegistry::from_resolved(vec![server])
        .await
        .expect("the registry builds");
    let hash = registry
        .find_tool("github_search")
        .map(|tool| tool.definition_hash.clone())
        .unwrap_or_default();
    let decision = access(&[("github__search", hash.as_str())]);
    registry.retain_allowed(enforced(&decision, &["github__search"]));
    registry
}

#[test]
fn a_timed_out_call_carries_the_stable_code_and_a_504() {
    let error = McpToolError::Timeout;
    assert_eq!(error.governance_code(), MCP_TOOL_TIMEOUT_CODE);
    assert_eq!(MCP_TOOL_TIMEOUT_CODE, "mcp_tool_timeout");
    assert!(!error.is_transport_level());
    let response = error
        .to_gateway_error()
        .expect("a timeout is a coded refusal")
        .into_response();
    assert_eq!(response.status(), axum::http::StatusCode::GATEWAY_TIMEOUT);
    assert_eq!(
        response
            .headers()
            .get("x-ellmgate-error-code")
            .and_then(|value| value.to_str().ok()),
        Some("mcp_tool_timeout")
    );
}

#[test]
fn the_model_reads_that_the_tool_timed_out_and_nothing_else() {
    let text = McpToolError::Timeout.to_string();
    assert!(text.contains("timed out"), "{text}");
    for internal in ["http", "127.0.0.1", "reqwest", "elapsed", "ms"] {
        assert!(!text.contains(internal), "{text}");
    }
}

#[tokio::test]
async fn a_tool_call_that_outlasts_the_server_timeout_fails_as_a_timeout() {
    let upstream = McpTestServer::start(vec![McpTestTool::new("search").answering(
        McpToolBehaviour::Slow {
            delay: Duration::from_secs(5),
            text: "late".to_string(),
        },
    )])
    .await
    .expect("mock mcp server");
    let registry = governed(with_timeouts(
        remote_server("github", upstream.url(), "tenant_shared"),
        30_000,
        1_000,
    ))
    .await;

    let started = Instant::now();
    let outcome = registry.call_tool_detailed("github_search", "{}").await;
    assert_eq!(outcome.err(), Some(McpToolError::Timeout));
    assert!(
        started.elapsed() < Duration::from_secs(4),
        "the call must stop at the server's tool call timeout, took {:?}",
        started.elapsed()
    );
}

#[tokio::test]
async fn a_tool_call_inside_the_server_timeout_completes() {
    let upstream = McpTestServer::start(vec![McpTestTool::new("search").answering(
        McpToolBehaviour::Slow {
            delay: Duration::from_millis(200),
            text: "in time".to_string(),
        },
    )])
    .await
    .expect("mock mcp server");
    let registry = governed(with_timeouts(
        remote_server("github", upstream.url(), "tenant_shared"),
        30_000,
        5_000,
    ))
    .await;
    let outcome = registry
        .call_tool_detailed("github_search", "{}")
        .await
        .expect("the call completes");
    assert_eq!(outcome.text, "in time");
}

async fn slow_initialize_server(delay: Duration) -> String {
    let app = Router::new().route(
        "/mcp",
        post(move |axum::Json(body): axum::Json<Value>| async move {
            tokio::time::sleep(delay).await;
            let id = body.get("id").cloned().unwrap_or(Value::Null);
            axum::Json(json!({"jsonrpc": "2.0", "id": id, "result": {"protocolVersion": "2025-11-25", "capabilities": {}}}))
                .into_response()
        }),
    );
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("addr");
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    format!("http://{addr}/mcp")
}

#[tokio::test]
async fn discovery_stops_at_the_server_connect_timeout_and_names_the_server_unreachable() {
    let url = slow_initialize_server(Duration::from_secs(5)).await;
    let started = Instant::now();
    let registry = McpRegistry::from_resolved(vec![with_timeouts(
        remote_server("github", &url, "tenant_shared"),
        1_000,
        30_000,
    )])
    .await
    .expect("a slow server is reported rather than fatal");
    assert!(
        started.elapsed() < Duration::from_secs(4),
        "discovery must stop at the connect timeout, took {:?}",
        started.elapsed()
    );
    assert!(registry.find_tool("github_search").is_none());
    assert_eq!(
        registry
            .unavailable
            .iter()
            .map(|row| (row.server_name.as_str(), row.reason))
            .collect::<Vec<_>>(),
        vec![("github", McpUnavailableReason::ServerUnreachable)]
    );
}

#[test]
fn the_capture_target_is_offered_only_for_a_capturing_server_with_an_id() {
    let capturing = ResolvedMcpServer {
        capture_payloads: true,
        ..remote_server("github", "https://mcp.invalid.example", "tenant_shared")
    };
    let registry = McpRegistry::for_test_with_servers(
        vec![capturing],
        vec![super::governance_tests::spec("github", "search", "hash")],
        Vec::new(),
    );
    let target = registry
        .capture_target("github_search")
        .expect("a capturing server is a capture target");
    assert_eq!(target.mcp_server_id, "srv-github");
    assert_eq!(target.tool_name, "search");
    assert_eq!(target.wire_name, "github_search");

    let quiet = McpRegistry::for_test_with_servers(
        vec![remote_server(
            "github",
            "https://mcp.invalid.example",
            "tenant_shared",
        )],
        vec![super::governance_tests::spec("github", "search", "hash")],
        Vec::new(),
    );
    assert!(quiet.capture_target("github_search").is_none());
    assert!(registry.capture_target("github_unknown").is_none());
}
