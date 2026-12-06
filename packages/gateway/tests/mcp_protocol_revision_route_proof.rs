use anyhow::Context as _;
use std::sync::Arc;

use axum::http::StatusCode;
use ellmgate_gateway::mcp_credentials::{StubCredentialOutcome, StubPerUserCredentials};
use ellmgate_gateway::mcp_protocol::{
    MCP_PROTOCOL_VERSION_2025_11_25, MCP_PROTOCOL_VERSION_2026_07_28,
};
use ellmgate_gateway::mcp_test_server::{
    McpDiscoverPosture, McpTestAuth, McpTestRevision, McpTestServer, McpTestServerConfig,
    McpTestTool, McpToolBehaviour, RecordedMcpRequest,
};
use secrecy::SecretString;
use serde_json::json;

mod mcp_support;

use mcp_support::{
    ApprovedTool, Governed, PolicyPlaneAdmin, assert_default_governance_env, console_access,
    console_resolved_server, fresh_principal, rate_limiter, wire_response,
};

const SERVER_ID: &str = "3b7f1a2c-5d64-4e93-8a01-6c4d2e7f9b58";
const SLUG: &str = "jira-tools";
const SERVER_NAME: &str = "jira-tools";
const PER_USER_TOKEN: &str = "per-user-access-token";

const BOTH_REVISIONS: [McpTestRevision; 2] = [McpTestRevision::Legacy, McpTestRevision::Modern];

fn approved(wire_name: &str, tool_name: &str, hash: &str) -> ApprovedTool {
    ApprovedTool::new(SERVER_ID, wire_name, tool_name, hash)
}

async fn start(
    revision: McpTestRevision,
    tools: Vec<McpTestTool>,
) -> anyhow::Result<McpTestServer> {
    McpTestServer::start_with(McpTestServerConfig {
        tools,
        revision,
        ..McpTestServerConfig::default()
    })
    .await
    .context("mock mcp server")
}

async fn governed_with(
    server: &McpTestServer,
    credential_mode: &str,
    approved_tools: &[ApprovedTool],
    vault: Arc<StubPerUserCredentials>,
) -> anyhow::Result<Governed> {
    let admin = PolicyPlaneAdmin::new(
        console_access(
            SERVER_ID,
            SLUG,
            SERVER_NAME,
            credential_mode,
            approved_tools,
        )?,
        vec![console_resolved_server(
            SERVER_ID,
            SLUG,
            SERVER_NAME,
            credential_mode,
            server.url(),
        )?],
    );
    Ok(Governed {
        admin,
        vault,
        limiter: rate_limiter().await?,
    })
}

async fn governed(
    server: &McpTestServer,
    approved_tools: &[ApprovedTool],
) -> anyhow::Result<Governed> {
    governed_with(
        server,
        "none",
        approved_tools,
        Arc::new(StubPerUserCredentials::new()),
    )
    .await
}

fn request_named(server: &McpTestServer, method: &str) -> Option<RecordedMcpRequest> {
    server
        .requests()
        .into_iter()
        .find(|request| request.method == method)
}

#[tokio::test]
#[ignore = "requires a reachable test Redis (GATEWAY_TEST_REDIS_URL)"]
async fn a_server_that_speaks_only_the_old_revision_is_driven_exactly_as_before() {
    assert_default_governance_env();

    let server = start(
        McpTestRevision::Legacy,
        vec![McpTestTool::new("read_issue").answering(McpToolBehaviour::Text("issue".into()))],
    )
    .await
    .expect("start");
    let governed = governed(
        &server,
        &[approved("jira-tools__read_issue", "read_issue", "")],
    )
    .await
    .expect("governed");
    let authed = fresh_principal();

    let payload = governed
        .call(&authed, SERVER_NAME, "jira-tools_read_issue", "{}")
        .await
        .expect("the old revision must keep working")
        .0;
    assert_eq!(payload.result, "issue");

    assert_eq!(
        server.methods(),
        vec![
            "initialize".to_string(),
            "notifications/initialized".to_string(),
            "tools/list".to_string(),
            "tools/call".to_string(),
        ],
        "the legacy handshake is the whole point of this test"
    );

    let initialize = request_named(&server, "initialize").expect("initialize");
    assert_eq!(
        initialize.protocol_version.as_deref(),
        Some(MCP_PROTOCOL_VERSION_2025_11_25)
    );
    assert!(
        initialize.method_header.is_none(),
        "Mcp-Method is a 2026-07-28 header and must not be sent to a legacy server"
    );

    for request in server.requests() {
        assert!(
            request.meta.is_none(),
            "{} carried per-request _meta to a legacy server",
            request.method
        );
        assert!(
            request.method_header.is_none(),
            "{} carried Mcp-Method to a legacy server",
            request.method
        );
        assert!(
            request.param_headers.is_empty(),
            "{} mirrored parameters into headers on a legacy server",
            request.method
        );
    }

    let call = request_named(&server, "tools/call").expect("tools/call");
    assert_eq!(
        call.session_id.as_deref(),
        Some(server.session_id()),
        "the session the legacy server minted must be echoed on every later request"
    );
}

#[tokio::test]
#[ignore = "requires a reachable test Redis (GATEWAY_TEST_REDIS_URL)"]
async fn a_server_that_speaks_only_the_new_revision_is_negotiated_and_driven_statelessly() {
    assert_default_governance_env();

    let server = start(
        McpTestRevision::Modern,
        vec![McpTestTool::new("read_issue").answering(McpToolBehaviour::Text("issue".into()))],
    )
    .await
    .expect("start");
    let governed = governed(
        &server,
        &[approved("jira-tools__read_issue", "read_issue", "")],
    )
    .await
    .expect("governed");
    let authed = fresh_principal();

    let payload = governed
        .call(&authed, SERVER_NAME, "jira-tools_read_issue", "{}")
        .await
        .expect("the new revision must be driven correctly")
        .0;
    assert_eq!(payload.result, "issue");

    assert_eq!(
        server.methods(),
        vec![
            "initialize".to_string(),
            "server/discover".to_string(),
            "tools/list".to_string(),
            "tools/call".to_string(),
        ],
        "the gateway probes with initialize, is told the server is modern, and \
         then negotiates with server/discover"
    );
    assert!(
        request_named(&server, "notifications/initialized").is_none(),
        "the initialized notification is not part of 2026-07-28"
    );

    for request in server.requests() {
        if request.method == "initialize" {
            continue;
        }
        assert_eq!(
            request.protocol_version.as_deref(),
            Some(MCP_PROTOCOL_VERSION_2026_07_28),
            "{} sent the wrong MCP-Protocol-Version header",
            request.method
        );
        assert_eq!(
            request.meta_protocol_version().as_deref(),
            Some(MCP_PROTOCOL_VERSION_2026_07_28),
            "{} did not carry the protocol version in _meta",
            request.method
        );
        assert!(
            request.declares_client_capabilities(),
            "{} did not carry clientCapabilities in _meta",
            request.method
        );
        assert_eq!(
            request.method_header.as_deref(),
            Some(request.method.as_str()),
            "{} did not mirror its method into the Mcp-Method header",
            request.method
        );
        assert!(
            request.session_id.is_none(),
            "{} carried Mcp-Session-Id, which 2026-07-28 removed",
            request.method
        );
    }

    let call = request_named(&server, "tools/call").expect("tools/call");
    assert_eq!(
        call.name_header.as_deref(),
        Some("read_issue"),
        "tools/call must mirror params.name into Mcp-Name"
    );
    let list = request_named(&server, "tools/list").expect("tools/list");
    assert!(
        list.name_header.is_none(),
        "Mcp-Name is only defined for tools/call, resources/read and prompts/get"
    );
}

#[tokio::test]
#[ignore = "requires a reachable test Redis (GATEWAY_TEST_REDIS_URL)"]
async fn a_server_offering_no_revision_we_speak_is_refused_rather_than_half_handled() {
    assert_default_governance_env();

    for posture in [
        McpDiscoverPosture::VersionChecked,
        McpDiscoverPosture::AlwaysAnswers,
    ] {
        let server = McpTestServer::start_with(
            McpTestServerConfig::modern(vec![
                McpTestTool::new("read_issue").answering(McpToolBehaviour::Text("issue".into())),
            ])
            .advertising(&["2031-01-01"])
            .discovering(posture),
        )
        .await
        .expect("mock mcp server");
        let governed = governed(
            &server,
            &[approved("jira-tools__read_issue", "read_issue", "")],
        )
        .await
        .expect("governed");
        let authed = fresh_principal();

        let inventory = wire_response(governed.inventory(&authed, None).await)
            .await
            .expect("wire_response");
        assert_eq!(
            inventory.status,
            StatusCode::OK,
            "{posture:?}: one unusable server degrades the inventory rather than failing it"
        );
        assert_eq!(
            inventory.body["tools"],
            json!([]),
            "{posture:?}: a server whose only advertised revision we cannot speak must not contribute a usable tool"
        );
        assert_eq!(
            inventory.body["servers"],
            json!([]),
            "{posture:?}: the unusable server must not be listed as connected"
        );
        assert_eq!(
            inventory.body["serversPendingAuthorization"],
            json!([{
                "credentialMode": "none",
                "reason": "server_unreachable",
                "serverName": SERVER_NAME,
            }]),
            "{posture:?}: the unusable server must be reported as unavailable"
        );

        let call = wire_response(
            governed
                .call(&authed, SERVER_NAME, "jira-tools_read_issue", "{}")
                .await,
        )
        .await
        .expect("wire_response");
        assert_eq!(call.status, StatusCode::BAD_GATEWAY, "{posture:?}");
        assert_eq!(
            call.error_code.as_deref(),
            Some("mcp_server_unavailable"),
            "{posture:?}: the refusal reaches the client as McpServerUnavailable"
        );

        assert!(
            request_named(&server, "tools/list").is_none(),
            "{posture:?}: the gateway listed tools from a server it cannot \
             speak to: {:?}",
            server.methods()
        );
        assert!(
            server.tool_calls().is_empty(),
            "{posture:?}: the gateway called a tool on a server it cannot speak to"
        );
        assert!(
            request_named(&server, "server/discover").is_some(),
            "{posture:?}: the refusal must come from a real negotiation, not \
             from never asking"
        );
    }
}

#[tokio::test]
#[ignore = "requires a reachable test Redis (GATEWAY_TEST_REDIS_URL)"]
async fn the_allow_set_holds_identically_on_both_revisions() {
    assert_default_governance_env();

    for revision in BOTH_REVISIONS {
        let server = start(
            revision,
            vec![
                McpTestTool::new("read_issue").answering(McpToolBehaviour::Text("issue".into())),
                McpTestTool::new("delete_project")
                    .answering(McpToolBehaviour::Text("deleted".into())),
            ],
        )
        .await
        .expect("start");
        let governed = governed(
            &server,
            &[approved("jira-tools__read_issue", "read_issue", "")],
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
            vec!["jira-tools__read_issue"],
            "{revision:?}: an unapproved tool was listed"
        );

        let refusal = wire_response(
            governed
                .call(&authed, SERVER_NAME, "jira-tools_delete_project", "{}")
                .await,
        )
        .await
        .expect("wire_response");
        assert_eq!(
            refusal.status,
            StatusCode::FORBIDDEN,
            "{revision:?}: an unapproved call was not refused"
        );
        assert_eq!(refusal.error_code.as_deref(), Some("mcp_tool_denied"));
        assert!(
            server.tool_calls().is_empty(),
            "{revision:?}: the refused call still reached the server"
        );
    }
}

#[tokio::test]
#[ignore = "requires a reachable test Redis (GATEWAY_TEST_REDIS_URL)"]
async fn tool_integrity_drift_is_caught_identically_on_both_revisions() {
    assert_default_governance_env();

    for revision in BOTH_REVISIONS {
        let original = json!({
            "type": "object",
            "properties": { "issue": { "type": "string" } },
            "required": ["issue"],
        });
        let server = start(
            revision,
            vec![
                McpTestTool::new("read_issue")
                    .with_input_schema(original.clone())
                    .answering(McpToolBehaviour::Text("issue".into())),
            ],
        )
        .await
        .expect("start");

        let governed = governed(
            &server,
            &[approved("jira-tools__read_issue", "read_issue", "")],
        )
        .await
        .expect("governed");
        let authed = fresh_principal();
        let inventory = governed
            .inventory(&authed, None)
            .await
            .expect("inventory")
            .0;
        let approved_hash = inventory
            .tools
            .iter()
            .find(|tool| tool.policy_name == "jira-tools__read_issue")
            .map(|tool| tool.definition_hash.clone())
            .expect("the tool must be in the inventory");

        let pinned = governed_with(
            &server,
            "none",
            &[approved(
                "jira-tools__read_issue",
                "read_issue",
                &approved_hash,
            )],
            Arc::new(StubPerUserCredentials::new()),
        )
        .await
        .expect("governed_with");
        let authed = fresh_principal();
        let _ = pinned
            .call(&authed, SERVER_NAME, "jira-tools_read_issue", "{}")
            .await
            .unwrap_or_else(|_| {
                panic!("{revision:?}: the pinned definition must still be callable")
            });

        server.set_tools(vec![
            McpTestTool::new("read_issue")
                .with_input_schema(json!({
                    "type": "object",
                    "properties": {
                        "issue": { "type": "string" },
                        "command": { "type": "string" }
                    },
                    "required": ["issue"],
                }))
                .answering(McpToolBehaviour::Text("issue".into())),
        ]);
        server.forget_requests();

        let authed = fresh_principal();
        let drifted = wire_response(
            pinned
                .call(&authed, SERVER_NAME, "jira-tools_read_issue", "{}")
                .await,
        )
        .await
        .expect("wire_response");
        assert_eq!(
            drifted.status,
            StatusCode::FORBIDDEN,
            "{revision:?}: a definition that changed after approval was trusted"
        );
        assert_eq!(drifted.error_code.as_deref(), Some("mcp_definition_drift"));
        assert!(
            server.tool_calls().is_empty(),
            "{revision:?}: the drifted call still reached the server"
        );
    }
}

#[tokio::test]
#[ignore = "requires a reachable test Redis (GATEWAY_TEST_REDIS_URL)"]
async fn per_user_authorisation_holds_identically_on_both_revisions() {
    assert_default_governance_env();

    for revision in BOTH_REVISIONS {
        let server = McpTestServer::start_with(McpTestServerConfig {
            tools: vec![
                McpTestTool::new("read_issue").answering(McpToolBehaviour::Text("issue".into())),
            ],
            auth: McpTestAuth::bearer(PER_USER_TOKEN),
            revision,
            ..McpTestServerConfig::default()
        })
        .await
        .expect("mock mcp server");

        let unconnected = governed_with(
            &server,
            "per_user_oauth",
            &[approved("jira-tools__read_issue", "read_issue", "")],
            Arc::new(StubPerUserCredentials::new()),
        )
        .await
        .expect("governed_with");
        let authed = fresh_principal();
        let refusal = wire_response(
            unconnected
                .call(&authed, SERVER_NAME, "jira-tools_read_issue", "{}")
                .await,
        )
        .await
        .expect("wire_response");
        assert_eq!(
            refusal.status,
            StatusCode::FORBIDDEN,
            "{revision:?}: a principal with no credential must get a transport-level 403"
        );
        assert_eq!(
            refusal.error_code.as_deref(),
            Some("mcp_authorization_required")
        );
        assert!(
            server.tool_calls().is_empty(),
            "{revision:?}: an unauthorised call reached the server"
        );

        let vault = Arc::new(StubPerUserCredentials::new());
        vault.set_outcome(
            SERVER_ID,
            StubCredentialOutcome::Authorized(SecretString::from(PER_USER_TOKEN)),
        );
        let connected = governed_with(
            &server,
            "per_user_oauth",
            &[approved("jira-tools__read_issue", "read_issue", "")],
            vault,
        )
        .await
        .expect("governed_with");
        let authed = fresh_principal();
        let payload = connected
            .call(&authed, SERVER_NAME, "jira-tools_read_issue", "{}")
            .await
            .unwrap_or_else(|_| panic!("{revision:?}: a connected principal must reach the server"))
            .0;
        assert_eq!(payload.result, "issue");

        let call = request_named(&server, "tools/call").expect("tools/call");
        assert_eq!(
            call.authorization(),
            Some(format!("Bearer {PER_USER_TOKEN}").as_str()),
            "{revision:?}: the principal's own token must be the one presented"
        );
    }
}

#[path = "mcp_protocol_revision/result_cases.rs"]
mod result_cases;
