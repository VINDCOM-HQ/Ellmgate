use std::collections::HashMap;

use ellmgate_gateway::mcp::{McpRegistry, ResolvedMcpServer};
use ellmgate_gateway::mcp_test_server::{
    McpTestServer, McpTestServerConfig, McpTestTool, McpTestTransport,
};

use crate::capture::{capture, install};

fn remote_server(name: &str, url: &str, mode: &str) -> ResolvedMcpServer {
    ResolvedMcpServer {
        name: name.to_string(),
        server_type: "remote".to_string(),
        url: Some(url.to_string()),
        slug: Some(name.to_string()),
        mcp_server_id: Some(format!("srv-{name}")),
        credential_mode: Some(mode.to_string()),
        command: Vec::new(),
        args: Vec::new(),
        env: HashMap::new(),
        headers: HashMap::new(),
        ..ResolvedMcpServer::default()
    }
}

fn unavailable(registry: &McpRegistry) -> usize {
    registry.unavailable_servers().len()
}

#[tokio::test]
async fn an_optional_oauth_advertisement_is_recorded_for_the_operator_not_swallowed() {
    install();
    let upstream = McpTestServer::start_with(
        McpTestServerConfig {
            tools: vec![McpTestTool::new("resolve-library-id")],
            transport: McpTestTransport::Sse,
            ..McpTestServerConfig::default()
        }
        .advertising_optional_authorization(),
    )
    .await
    .expect("mock mcp server");
    let logs = capture();
    let registry =
        McpRegistry::from_resolved(vec![remote_server("context7", upstream.url(), "none")])
            .await
            .expect("registry builds");

    assert_eq!(unavailable(&registry), 0);
    let recorded = logs.text();
    assert!(
        recorded.contains("advertises optional oauth"),
        "an operator must still learn the server offers oauth: {recorded}"
    );
    assert!(
        recorded.contains("context7"),
        "the advertisement must name the server it came from: {recorded}"
    );
    assert!(
        !recorded.contains("resource_metadata"),
        "the challenge text itself must not reach the log: {recorded}"
    );
}

#[tokio::test]
async fn an_open_server_with_no_challenge_logs_no_oauth_advertisement() {
    install();
    let upstream = McpTestServer::start(vec![McpTestTool::new("search")])
        .await
        .expect("mock mcp server");
    let logs = capture();
    let registry =
        McpRegistry::from_resolved(vec![remote_server("github", upstream.url(), "none")])
            .await
            .expect("registry builds");

    assert_eq!(unavailable(&registry), 0);
    assert!(!logs.text().contains("advertises optional oauth"));
}
