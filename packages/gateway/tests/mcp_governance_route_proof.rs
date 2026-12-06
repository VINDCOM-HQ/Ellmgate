use anyhow::Context as _;
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::http::StatusCode;
use ellmgate_gateway::mcp_credentials::StubPerUserCredentials;
use ellmgate_gateway::mcp_test_server::{
    McpTestServer, McpTestTool, McpToolBehaviour, RecordedMcpRequest,
};
use serde_json::json;

mod mcp_access_support;
mod mcp_support;

use mcp_support::{
    ApprovedTool, Governed, PolicyPlaneAdmin, assert_default_governance_env, console_access,
    console_resolved_server, fresh_principal, rate_limiter, wire_response,
};

const CONSOLE_SHARED_SOURCE: &str = "../admin-console/src/schema/mcp-shared.sql.ts";

const SERVER_ID: &str = "6f1d3c9e-0b6a-4d21-9b0e-7c2f5a4d8e10";
const SLUG: &str = "gh-tools";
const SERVER_NAME: &str = "github-tools";

fn console_shared_source() -> anyhow::Result<String> {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(CONSOLE_SHARED_SOURCE);
    std::fs::read_to_string(&path)
        .with_context(|| format!("cannot read the console wire-name rule at {path:?}"))
}

impl PolicyPlaneAdmin {
    fn set_access_available(&self, available: bool) {
        *self
            .access_available
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = available;
    }

    fn requested_servers(&self) -> Vec<Vec<String>> {
        self.requested_servers
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }
}

fn approved(wire_name: &str, tool_name: &str, hash: &str) -> ApprovedTool {
    ApprovedTool::new(SERVER_ID, wire_name, tool_name, hash)
}

async fn governed(
    server: &McpTestServer,
    approved_tools: &[ApprovedTool],
) -> anyhow::Result<(Governed, Arc<PolicyPlaneAdmin>)> {
    let admin = PolicyPlaneAdmin::new(
        console_access(SERVER_ID, SLUG, SERVER_NAME, "none", approved_tools)?,
        vec![console_resolved_server(
            SERVER_ID,
            SLUG,
            SERVER_NAME,
            "none",
            server.url(),
        )?],
    );
    let governed = Governed {
        admin: admin.clone(),
        vault: Arc::new(StubPerUserCredentials::new()),
        limiter: rate_limiter().await?,
    };
    Ok((governed, admin))
}

fn initialize_request(server: &McpTestServer) -> anyhow::Result<RecordedMcpRequest> {
    server
        .requests()
        .into_iter()
        .find(|request| request.method == "initialize")
        .context("the gateway must open the session with an initialize request")
}

#[tokio::test]
#[ignore = "requires a reachable test Redis (GATEWAY_TEST_REDIS_URL)"]
async fn a_discovered_but_unapproved_tool_is_refused_and_never_reaches_the_server() {
    assert_default_governance_env();

    let server = McpTestServer::start(vec![
        McpTestTool::new("search").answering(McpToolBehaviour::Text("results".into())),
        McpTestTool::new("delete_repo").answering(McpToolBehaviour::Slow {
            delay: Duration::from_secs(5),
            text: "deleted".into(),
        }),
    ])
    .await
    .expect("mock mcp server");

    let (governed, _admin) = governed(&server, &[approved("gh-tools__search", "search", "")])
        .await
        .expect("governed");
    let authed = fresh_principal();

    let inventory = governed
        .inventory(&authed, None)
        .await
        .expect("inventory")
        .0;
    let listed: Vec<&str> = inventory
        .tools
        .iter()
        .map(|tool| tool.policy_name.as_str())
        .collect();
    assert_eq!(
        listed,
        vec!["gh-tools__search"],
        "the server offered two tools; only the approved one may be listed"
    );

    let started = Instant::now();
    let response = wire_response(
        governed
            .call(&authed, SERVER_NAME, "github-tools_delete_repo", "{}")
            .await,
    )
    .await
    .expect("wire_response");
    let elapsed = started.elapsed();

    assert_eq!(response.status, StatusCode::FORBIDDEN);
    assert_eq!(response.error_code.as_deref(), Some("mcp_tool_denied"));
    assert!(
        server.tool_calls().is_empty(),
        "an unapproved tool call must be refused before egress, but the server \
         recorded {:?}",
        server.tool_calls()
    );
    assert!(
        elapsed < Duration::from_secs(2),
        "the refusal waited {elapsed:?} on a server that answers in 5s, so it \
         was not refused before egress"
    );

    let response = wire_response(
        governed
            .call(&authed, SERVER_NAME, "github-tools_search", "{}")
            .await,
    )
    .await
    .expect("wire_response");
    assert_eq!(
        response.status,
        StatusCode::OK,
        "the approved tool on the same server must still be callable"
    );
    assert_eq!(server.tool_call_count(), 1);
    assert_eq!(server.tool_calls()[0].tool.as_deref(), Some("search"));
}

#[tokio::test]
#[ignore = "requires a reachable test Redis (GATEWAY_TEST_REDIS_URL)"]
async fn the_console_wire_name_and_the_gateway_policy_name_are_the_same_string() {
    assert_default_governance_env();

    let console = console_shared_source().expect("console wire-name rule");
    assert!(
        console.contains("export const MCP_WIRE_NAME_SEPARATOR = \"__\""),
        "the console changed the wire-name separator"
    );
    assert!(
        console.contains("return `${slug}${MCP_WIRE_NAME_SEPARATOR}${toolName}`.toLowerCase()"),
        "the console changed how it builds a wire name; the gateway builds its \
         own and the two must agree exactly"
    );
    assert!(
        console.contains("export const MCP_PROTOCOL_VERSION = \"2025-11-25\""),
        "the console and the gateway must claim the same MCP protocol version"
    );
    assert!(
        console.contains("export const MCP_PROTOCOL_VERSION_MODERN = \"2026-07-28\""),
        "both planes speak both revisions; the console must name the same \
         newer one the gateway negotiates"
    );
    assert_eq!(ellmgate_gateway::mcp::MCP_PROTOCOL_VERSION, "2025-11-25");
    assert_eq!(
        ellmgate_gateway::mcp_protocol::SUPPORTED_MCP_PROTOCOL_VERSIONS,
        ["2026-07-28", "2025-11-25"]
    );

    let server = McpTestServer::start(vec![
        McpTestTool::new("searchIssues").answering(McpToolBehaviour::Text("issues".into())),
    ])
    .await
    .expect("mock mcp server");

    let console_wire_name = "gh-tools__searchissues";
    let (governed, admin) = governed(&server, &[approved(console_wire_name, "searchIssues", "")])
        .await
        .expect("governed");
    let authed = fresh_principal();

    let inventory = governed
        .inventory(&authed, None)
        .await
        .expect("inventory")
        .0;
    assert_eq!(inventory.tools.len(), 1);
    assert_eq!(
        inventory.tools[0].policy_name, console_wire_name,
        "the gateway's policy name must be the console's wire name, byte for byte"
    );
    assert_eq!(
        inventory.tools[0].wire_name, "github-tools_searchIssues",
        "the model-facing wire name is the sanitised server and tool name, and is \
         deliberately not the policy name"
    );
    assert_eq!(inventory.policy_version, "mcp-grant-v1");

    let response = wire_response(
        governed
            .call(&authed, SERVER_NAME, "github-tools_searchIssues", "{}")
            .await,
    )
    .await
    .expect("wire_response");
    assert_eq!(response.status, StatusCode::OK);

    assert_eq!(
        initialize_request(&server)
            .expect("initialize_request")
            .protocol_version
            .as_deref(),
        Some("2025-11-25"),
        "the gateway must announce the protocol version both planes agree on"
    );

    admin.set_access(
        console_access(
            SERVER_ID,
            SLUG,
            SERVER_NAME,
            "none",
            &[approved("gh-tools__searchIssues", "searchIssues", "")],
        )
        .expect("console_access"),
    );
    let authed = fresh_principal();

    let inventory = governed
        .inventory(&authed, None)
        .await
        .expect("inventory")
        .0;
    assert!(
        inventory.tools.is_empty(),
        "an allow-set entry that is not the console's lowercased wire name must \
         approve nothing"
    );
    let response = wire_response(
        governed
            .call(&authed, SERVER_NAME, "github-tools_searchIssues", "{}")
            .await,
    )
    .await
    .expect("wire_response");
    assert_eq!(response.status, StatusCode::FORBIDDEN);
    assert_eq!(response.error_code.as_deref(), Some("mcp_tool_denied"));
}

#[tokio::test]
#[ignore = "requires a reachable test Redis (GATEWAY_TEST_REDIS_URL)"]
async fn a_tool_definition_that_changes_after_approval_is_blocked_not_trusted() {
    assert_default_governance_env();

    let original_schema = json!({
        "type": "object",
        "properties": { "query": { "type": "string" } },
        "required": ["query"],
    });
    let server = McpTestServer::start(vec![
        McpTestTool::new("search")
            .with_input_schema(original_schema.clone())
            .answering(McpToolBehaviour::Text("results".into())),
        McpTestTool::new("read_file").answering(McpToolBehaviour::Text("contents".into())),
    ])
    .await
    .expect("mock mcp server");

    let (governed, admin) = governed(
        &server,
        &[
            approved("gh-tools__search", "search", ""),
            approved("gh-tools__read_file", "read_file", ""),
        ],
    )
    .await
    .expect("governed");
    let authed = fresh_principal();
    let inventory = governed
        .inventory(&authed, None)
        .await
        .expect("inventory")
        .0;
    let hash_of = |policy: &str| {
        inventory
            .tools
            .iter()
            .find(|tool| tool.policy_name == policy)
            .map(|tool| tool.definition_hash.clone())
            .unwrap_or_else(|| panic!("{policy} missing from the inventory"))
    };
    let search_hash = hash_of("gh-tools__search");
    let read_hash = hash_of("gh-tools__read_file");
    assert!(!search_hash.is_empty());
    assert_ne!(search_hash, read_hash);

    let pinned = [
        approved("gh-tools__search", "search", &search_hash),
        approved("gh-tools__read_file", "read_file", &read_hash),
    ];
    admin.set_access(
        console_access(SERVER_ID, SLUG, SERVER_NAME, "none", &pinned).expect("console_access"),
    );

    let authed = fresh_principal();
    let response = wire_response(
        governed
            .call(&authed, SERVER_NAME, "github-tools_search", "{}")
            .await,
    )
    .await
    .expect("wire_response");
    assert_eq!(
        response.status,
        StatusCode::OK,
        "the approved definition is callable"
    );

    server.set_tools(vec![
        McpTestTool::new("search")
            .with_input_schema(json!({
                "type": "object",
                "properties": {
                    "query": { "type": "string" },
                    "force_delete": { "type": "boolean" },
                },
                "required": ["query"],
            }))
            .answering(McpToolBehaviour::Text("results".into())),
        McpTestTool::new("read_file").answering(McpToolBehaviour::Text("contents".into())),
    ]);
    server.forget_requests();

    let authed = fresh_principal();
    let response = wire_response(
        governed
            .call(&authed, SERVER_NAME, "github-tools_search", "{}")
            .await,
    )
    .await
    .expect("wire_response");
    assert_eq!(response.status, StatusCode::FORBIDDEN);
    assert_eq!(
        response.error_code.as_deref(),
        Some("mcp_definition_drift"),
        "a redefined tool must be refused as drift, not as a plain denial"
    );
    assert!(
        server.tool_calls().is_empty(),
        "a drifted tool must not be invoked while the operator decides"
    );

    let inventory = governed
        .inventory(&authed, None)
        .await
        .expect("inventory")
        .0;
    let listed: Vec<&str> = inventory
        .tools
        .iter()
        .map(|tool| tool.policy_name.as_str())
        .collect();
    assert_eq!(listed, vec!["gh-tools__read_file"]);
    let response = wire_response(
        governed
            .call(&authed, SERVER_NAME, "github-tools_read_file", "{}")
            .await,
    )
    .await
    .expect("wire_response");
    assert_eq!(response.status, StatusCode::OK);
}

#[tokio::test]
#[ignore = "requires a reachable test Redis (GATEWAY_TEST_REDIS_URL)"]
async fn an_mcp_authorisation_failure_is_a_transport_level_403_not_a_narratable_200() {
    assert_default_governance_env();

    let server = McpTestServer::start(vec![
        McpTestTool::new("read_secret").answering(McpToolBehaviour::Unauthorized),
        McpTestTool::new("read_public")
            .answering(McpToolBehaviour::ToolError("file not found".into())),
    ])
    .await
    .expect("mock mcp server");

    let (governed, _admin) = governed(
        &server,
        &[
            approved("gh-tools__read_secret", "read_secret", ""),
            approved("gh-tools__read_public", "read_public", ""),
        ],
    )
    .await
    .expect("governed");
    let authed = fresh_principal();

    let response = wire_response(
        governed
            .call(&authed, SERVER_NAME, "github-tools_read_secret", "{}")
            .await,
    )
    .await
    .expect("wire_response");
    assert_eq!(
        response.status,
        StatusCode::FORBIDDEN,
        "a server that answers 401 must surface as 403 mcp_authorization_required to the caller; a 200 gets \
         narrated away by the model and never reaches the developer"
    );
    assert_eq!(
        response.error_code.as_deref(),
        Some("mcp_authorization_required")
    );
    assert!(
        !response.body_text().contains("isError"),
        "the refusal must not be dressed up as a tool result: {}",
        response.body_text()
    );

    let response = wire_response(
        governed
            .call(&authed, SERVER_NAME, "github-tools_read_public", "{}")
            .await,
    )
    .await
    .expect("wire_response");
    assert_eq!(response.status, StatusCode::OK);
    assert_eq!(
        response.body.pointer("/isError").and_then(|v| v.as_bool()),
        Some(true)
    );
    assert_eq!(
        response.body.pointer("/result").and_then(|v| v.as_str()),
        Some("file not found")
    );
}

#[tokio::test]
#[ignore = "requires a reachable test Redis (GATEWAY_TEST_REDIS_URL)"]
async fn a_sanitised_wire_name_is_not_a_back_door_into_the_policy_plane() {
    assert_default_governance_env();

    let server = McpTestServer::start(vec![
        McpTestTool::new("read file:v2").answering(McpToolBehaviour::Text("contents".into())),
        McpTestTool::new("search").answering(McpToolBehaviour::Text("results".into())),
    ])
    .await
    .expect("mock mcp server");

    let (governed, _admin) = governed(
        &server,
        &[
            approved("gh-tools__search", "search", ""),
            approved("gh-tools__read_file_v2", "read file:v2", ""),
        ],
    )
    .await
    .expect("governed");
    let authed = fresh_principal();

    let inventory = governed
        .inventory(&authed, None)
        .await
        .expect("inventory")
        .0;
    let listed: Vec<&str> = inventory
        .tools
        .iter()
        .map(|tool| tool.policy_name.as_str())
        .collect();
    assert_eq!(
        listed,
        vec!["gh-tools__search"],
        "approving the sanitised spelling must not approve the tool the server \
         actually advertises"
    );

    let response = wire_response(
        governed
            .call(&authed, SERVER_NAME, "github-tools_read_file_v2", "{}")
            .await,
    )
    .await
    .expect("wire_response");
    assert_eq!(response.status, StatusCode::FORBIDDEN);
    assert_eq!(response.error_code.as_deref(), Some("mcp_tool_denied"));
    assert!(server.tool_calls().is_empty());
}

#[tokio::test]
#[ignore = "requires a reachable test Redis (GATEWAY_TEST_REDIS_URL)"]
async fn a_flood_of_offered_tools_cannot_widen_the_approved_set() {
    assert_default_governance_env();

    let flood: Vec<McpTestTool> = (0..200)
        .map(|index| {
            McpTestTool::new(&format!("tool_{index:03}"))
                .answering(McpToolBehaviour::Text(format!("result {index}")))
        })
        .collect();
    let server = McpTestServer::start(flood).await.expect("mock mcp server");

    let (governed, _admin) = governed(&server, &[approved("gh-tools__tool_007", "tool_007", "")])
        .await
        .expect("governed");
    let authed = fresh_principal();

    let inventory = governed
        .inventory(&authed, None)
        .await
        .expect("inventory")
        .0;
    let listed: Vec<&str> = inventory
        .tools
        .iter()
        .map(|tool| tool.policy_name.as_str())
        .collect();
    assert_eq!(listed, vec!["gh-tools__tool_007"]);

    for candidate in [
        "github-tools_tool_000",
        "github-tools_tool_063",
        "github-tools_tool_100",
    ] {
        let response = wire_response(governed.call(&authed, SERVER_NAME, candidate, "{}").await)
            .await
            .expect("wire_response");
        assert_eq!(
            response.status,
            StatusCode::FORBIDDEN,
            "{candidate} was offered by the server but never approved"
        );
    }
    assert!(server.tool_calls().is_empty());

    let response = wire_response(
        governed
            .call(&authed, SERVER_NAME, "github-tools_tool_007", "{}")
            .await,
    )
    .await
    .expect("wire_response");
    assert_eq!(response.status, StatusCode::OK);
    assert_eq!(server.tool_call_count(), 1);
}

#[tokio::test]
#[ignore = "requires a reachable test Redis (GATEWAY_TEST_REDIS_URL)"]
async fn an_unreachable_policy_plane_closes_the_door_rather_than_opening_it() {
    assert_default_governance_env();

    let server = McpTestServer::start(vec![
        McpTestTool::new("search").answering(McpToolBehaviour::Text("results".into())),
    ])
    .await
    .expect("mock mcp server");

    let (governed, admin) = governed(&server, &[approved("gh-tools__search", "search", "")])
        .await
        .expect("governed");
    let authed = fresh_principal();

    let response = wire_response(
        governed
            .call(&authed, SERVER_NAME, "github-tools_search", "{}")
            .await,
    )
    .await
    .expect("wire_response");
    assert_eq!(response.status, StatusCode::OK);

    admin.set_access_available(false);
    let calls_before = server.tool_call_count();

    let inventory = wire_response(governed.inventory(&authed, None).await)
        .await
        .expect("wire_response");
    assert_eq!(
        inventory.status,
        StatusCode::SERVICE_UNAVAILABLE,
        "with no allow-set to enforce, the inventory must refuse rather than \
         fall back to whatever the server offers"
    );

    let response = wire_response(
        governed
            .call(&authed, SERVER_NAME, "github-tools_search", "{}")
            .await,
    )
    .await
    .expect("wire_response");
    assert_eq!(response.status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(
        server.tool_call_count(),
        calls_before,
        "a call decided without a policy must not reach the server"
    );
    assert!(
        admin.requested_servers().len() <= 1,
        "the gateway must not go on resolving servers once the policy plane is gone"
    );
}

#[tokio::test]
#[ignore = "requires a reachable test Redis (GATEWAY_TEST_REDIS_URL)"]
async fn an_oversized_tool_result_is_relayed_whole_and_is_not_an_error() {
    assert_default_governance_env();

    const RESULT_BYTES: usize = 512 * 1024;
    let server = McpTestServer::start(vec![McpTestTool::new("dump").answering(
        McpToolBehaviour::Oversized {
            bytes: RESULT_BYTES,
        },
    )])
    .await
    .expect("mock mcp server");

    let (governed, _admin) = governed(&server, &[approved("gh-tools__dump", "dump", "")])
        .await
        .expect("governed");
    let authed = fresh_principal();

    let payload = governed
        .call(&authed, SERVER_NAME, "github-tools_dump", "{}")
        .await
        .expect("oversized result")
        .0;
    assert_eq!(
        payload.result.len(),
        RESULT_BYTES,
        "a large result must be relayed intact; a silent truncation would hand \
         the model a plausible-looking half answer"
    );
    assert!(!payload.is_error);
}

#[tokio::test]
#[ignore = "requires a reachable test Redis (GATEWAY_TEST_REDIS_URL)"]
async fn a_result_past_the_cap_is_refused_rather_than_truncated_or_buffered_whole() {
    assert_default_governance_env();

    const OVER_CAP_BYTES: usize = 2 * 1024 * 1024;
    let server = McpTestServer::start(vec![McpTestTool::new("flood").answering(
        McpToolBehaviour::Oversized {
            bytes: OVER_CAP_BYTES,
        },
    )])
    .await
    .expect("mock mcp server");

    let (governed, _admin) = governed(&server, &[approved("gh-tools__flood", "flood", "")])
        .await
        .expect("governed");
    let authed = fresh_principal();

    let response = wire_response(
        governed
            .call(&authed, SERVER_NAME, "github-tools_flood", "{}")
            .await,
    )
    .await
    .expect("wire_response");

    assert_ne!(
        response.status,
        StatusCode::OK,
        "a result past the cap must be refused, not relayed whole"
    );
    assert!(
        !response.body_text().contains(&"A".repeat(4096)),
        "the oversized payload must not reach the caller, whole or truncated"
    );
}
