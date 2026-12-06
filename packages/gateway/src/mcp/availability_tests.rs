use super::governance_tests::{access, enforced, remote_server, spec};
use super::*;
use crate::mcp_test_server::{
    McpTestAuth, McpTestServer, McpTestServerConfig, McpTestTool, McpTestTransport,
};
use gateway_core::mcp::ResolvedMcpAccessServer;

#[test]
fn a_server_whose_tools_are_all_excluded_by_governance_is_listed_with_its_reason() {
    let decision = access(&[("github__search", "hash-search")]);
    let mut registry = McpRegistry::for_test_with_servers(
        vec![remote_server(
            "github",
            "https://mcp.invalid.example",
            "tenant_shared",
        )],
        vec![spec("github", "search", "drifted-hash")],
        Vec::new(),
    );
    registry.retain_allowed(enforced(&decision, &["github__search"]));

    assert_eq!(
        registry.unavailable_servers(),
        vec![McpUnavailableServer {
            server_name: "github".to_string(),
            credential_mode: "tenant_shared".to_string(),
            reason: McpUnavailableReason::ExcludedByGovernance,
        }],
        "a configured server the principal holds a grant for must stay visible with its reason"
    );
}

fn access_with_server_reason(
    server_id: &str,
    reason: Option<McpUnavailableReason>,
) -> ResolvedMcpAccess {
    ResolvedMcpAccess {
        servers: vec![ResolvedMcpAccessServer {
            mcp_server_id: server_id.to_string(),
            unavailable_reason: reason,
            ..ResolvedMcpAccessServer::default()
        }],
        ..access(&[])
    }
}

fn excluded_registry(decision: &ResolvedMcpAccess) -> McpRegistry {
    let mut registry = McpRegistry::for_test_with_servers(
        vec![remote_server(
            "jira",
            "https://mcp.invalid.example",
            "per_user_oauth",
        )],
        Vec::new(),
        Vec::new(),
    );
    registry.retain_allowed(enforced(decision, &[]));
    registry
}

#[test]
fn the_console_reason_explains_a_server_the_policy_offers_nothing_from() {
    let decision = access_with_server_reason(
        "srv-jira",
        Some(McpUnavailableReason::UserAuthorizationRequired),
    );
    let registry = excluded_registry(&decision);

    assert_eq!(
        registry.unavailable_servers(),
        vec![McpUnavailableServer {
            server_name: "jira".to_string(),
            credential_mode: "per_user_oauth".to_string(),
            reason: McpUnavailableReason::UserAuthorizationRequired,
        }]
    );
}

#[test]
fn a_server_without_a_console_reason_is_excluded_by_governance() {
    let decision = access_with_server_reason("srv-jira", None);
    let registry = excluded_registry(&decision);
    assert_eq!(
        registry
            .unavailable_servers()
            .into_iter()
            .map(|row| row.reason)
            .collect::<Vec<_>>(),
        vec![McpUnavailableReason::ExcludedByGovernance]
    );
}

#[test]
fn every_reason_round_trips_through_its_wire_token() {
    for reason in McpUnavailableReason::ALL {
        assert_eq!(
            serde_json::from_value::<McpUnavailableReason>(serde_json::json!(reason.as_wire()))
                .expect("closed code"),
            reason
        );
    }
}

#[test]
fn an_unknown_console_reason_is_not_an_access_decision() {
    let server =
        serde_json::json!({ "mcpServerId": "srv-jira", "unavailableReason": "not_a_reason" });
    assert!(serde_json::from_value::<ResolvedMcpAccessServer>(server).is_err());
}

#[test]
fn a_server_that_still_offers_a_tool_is_never_reported_as_unavailable() {
    let decision = access(&[("github__search", "hash-search")]);
    let mut registry = McpRegistry::for_test_with_servers(
        vec![remote_server(
            "github",
            "https://mcp.invalid.example",
            "tenant_shared",
        )],
        vec![spec("github", "search", "hash-search")],
        Vec::new(),
    );
    registry.retain_allowed(enforced(&decision, &["github__search"]));

    assert!(registry.unavailable_servers().is_empty());
}

#[test]
fn an_unnarrowed_registry_never_claims_governance_excluded_anything() {
    let registry = McpRegistry::for_test_with_servers(
        vec![remote_server(
            "github",
            "https://mcp.invalid.example",
            "tenant_shared",
        )],
        vec![spec("github", "search", "hash-search")],
        Vec::new(),
    );

    assert!(
        registry.unavailable_servers().is_empty(),
        "without a narrowing decision the gateway has not excluded anything and must not say so"
    );
}

#[tokio::test]
async fn an_unreachable_server_is_listed_with_its_reason_rather_than_vanishing() {
    let registry = McpRegistry::from_resolved_for_principal(
        vec![
            remote_server("jira", "http://127.0.0.1:1/unreachable", "tenant_shared"),
            remote_server(
                "confluence",
                "https://mcp.invalid.example",
                "per_user_oauth",
            ),
        ],
        &McpPrincipalCredentials::none(),
    )
    .await
    .expect("a pending server keeps the registry alive");

    let rows = registry.unavailable_servers();
    assert_eq!(
        rows.iter()
            .map(|row| (row.server_name.as_str(), row.reason))
            .collect::<Vec<_>>(),
        vec![
            ("jira", McpUnavailableReason::ServerUnreachable),
            (
                "confluence",
                McpUnavailableReason::UserAuthorizationRequired
            ),
        ]
    );
}

#[tokio::test]
async fn a_local_server_is_listed_as_misconfigured_rather_than_dropped() {
    let mut local = remote_server("shell", "https://mcp.invalid.example", "tenant_shared");
    local.server_type = "local".to_string();
    let registry = McpRegistry::from_resolved_for_principal(
        vec![
            local,
            remote_server(
                "confluence",
                "https://mcp.invalid.example",
                "per_user_oauth",
            ),
        ],
        &McpPrincipalCredentials::none(),
    )
    .await
    .expect("a pending server keeps the registry alive");

    assert!(
        registry.unavailable_servers().iter().any(|row| {
            row.server_name == "shell" && row.reason == McpUnavailableReason::ServerMisconfigured
        }),
        "a server the gateway cannot run must say so rather than disappear"
    );
}

#[tokio::test]
async fn the_pending_authorisation_view_is_only_the_servers_awaiting_a_sign_in() {
    let registry = McpRegistry::from_resolved_for_principal(
        vec![
            remote_server("jira", "http://127.0.0.1:1/unreachable", "tenant_shared"),
            remote_server(
                "confluence",
                "https://mcp.invalid.example",
                "per_user_oauth",
            ),
        ],
        &McpPrincipalCredentials::none(),
    )
    .await
    .expect("a pending server keeps the registry alive");

    assert_eq!(
        registry
            .servers_pending_user_authorisation()
            .iter()
            .map(|row| row.server_name.clone())
            .collect::<Vec<String>>(),
        vec!["confluence".to_string()],
        "an unreachable server must never be offered as something a sign-in would fix"
    );
}

fn unreachable_server(name: &str, mode: &str) -> ResolvedMcpServer {
    remote_server(name, "http://127.0.0.1:1/unreachable", mode)
}

async fn listing_server(tool: &str) -> McpTestServer {
    McpTestServer::start(vec![McpTestTool::new(tool)])
        .await
        .expect("mock mcp server")
}

async fn guarded_server(tool: &str) -> McpTestServer {
    McpTestServer::start_with(McpTestServerConfig {
        tools: vec![McpTestTool::new(tool)],
        auth: McpTestAuth::bearer("the-token-the-server-actually-wants"),
        ..McpTestServerConfig::default()
    })
    .await
    .expect("mock mcp server")
}

async fn advisory_challenge_server(tool: &str, transport: McpTestTransport) -> McpTestServer {
    McpTestServer::start_with(
        McpTestServerConfig {
            tools: vec![McpTestTool::new(tool)],
            transport,
            ..McpTestServerConfig::default()
        }
        .advertising_optional_authorization(),
    )
    .await
    .expect("mock mcp server")
}

#[tokio::test]
async fn a_server_advertising_optional_oauth_beside_a_success_still_lists_its_tools() {
    for transport in [McpTestTransport::Sse, McpTestTransport::Json] {
        let upstream = advisory_challenge_server("resolve-library-id", transport).await;
        let registry =
            McpRegistry::from_resolved(vec![remote_server("context7", upstream.url(), "none")])
                .await
                .expect("an advisory challenge must not take the inventory down");

        assert_eq!(reported(&registry), Vec::new());
        assert!(
            registry
                .find_tool(&wire_tool_name("context7", "resolve-library-id"))
                .is_some(),
            "a 200 carrying WWW-Authenticate is a success, so its tools must be kept"
        );
    }
}

#[tokio::test]
async fn a_tool_on_a_server_advertising_optional_oauth_is_callable() {
    let upstream = advisory_challenge_server("resolve-library-id", McpTestTransport::Sse).await;
    let registry =
        McpRegistry::from_resolved(vec![remote_server("context7", upstream.url(), "none")])
            .await
            .expect("registry builds against an advisory challenge");
    let wire = wire_tool_name("context7", "resolve-library-id");
    let live_hash = registry
        .find_tool(&wire)
        .expect("the tool is discovered")
        .definition_hash
        .clone();
    let policy_name = "context7__resolve-library-id";
    let decision = access(&[(policy_name, &live_hash)]);
    let mut registry = registry;
    registry.retain_allowed(enforced(&decision, &[policy_name]));

    let answer = registry
        .call_tool(&wire, "{}")
        .await
        .expect("the call must not be refused as unauthorised");
    assert!(answer.contains("ok"));
}

#[tokio::test]
async fn a_genuine_401_challenge_is_still_an_authorisation_refusal() {
    let upstream = McpTestServer::start_with(
        McpTestServerConfig {
            tools: vec![McpTestTool::new("search")],
            auth: McpTestAuth::bearer("the-token-the-server-actually-wants"),
            transport: McpTestTransport::Sse,
            ..McpTestServerConfig::default()
        }
        .advertising_optional_authorization(),
    )
    .await
    .expect("mock mcp server");
    let registry = McpRegistry::from_resolved(vec![remote_server(
        "github",
        upstream.url(),
        "per_user_oauth",
    )])
    .await
    .expect("registry builds");
    assert_eq!(
        reported(&registry),
        vec![(
            "github".to_string(),
            McpUnavailableReason::UserAuthorizationRequired
        )]
    );
}

fn reported(registry: &McpRegistry) -> Vec<(String, McpUnavailableReason)> {
    registry
        .unavailable_servers()
        .into_iter()
        .map(|row| (row.server_name, row.reason))
        .collect()
}

#[tokio::test]
async fn an_unreachable_neighbour_never_blanks_a_healthy_servers_tools() {
    let healthy = listing_server("search").await;
    let registry = McpRegistry::from_resolved(vec![
        remote_server("github", healthy.url(), "tenant_shared"),
        unreachable_server("jira", "tenant_shared"),
    ])
    .await
    .expect("one unreachable server must not fail the whole inventory");

    let live_hash = registry
        .find_tool(&wire_tool_name("github", "search"))
        .expect("the healthy server's tool is still discovered")
        .definition_hash
        .clone();
    assert_eq!(
        reported(&registry),
        vec![("jira".to_string(), McpUnavailableReason::ServerUnreachable)]
    );

    let decision = access(&[("github__search", &live_hash)]);
    let mut registry = registry;
    registry.retain_allowed(enforced(&decision, &["github__search"]));

    assert_eq!(
        registry
            .tool_definitions()
            .into_iter()
            .map(|tool| tool.function.name)
            .collect::<Vec<String>>(),
        vec![wire_tool_name("github", "search")],
        "the healthy server's tools must survive its neighbour's failure"
    );
    assert!(
        registry
            .authorise_call(&wire_tool_name("github", "search"))
            .is_ok()
    );
    assert_eq!(
        reported(&registry),
        vec![("jira".to_string(), McpUnavailableReason::ServerUnreachable)],
        "a server that was reached and failed keeps its own reason after narrowing"
    );
}

#[tokio::test]
async fn a_refused_stored_sign_in_is_reported_against_that_server_alone() {
    let healthy = listing_server("search").await;
    let guarded = guarded_server("issues").await;
    let credentials = McpPrincipalCredentials::from_entries(vec![(
        "jira".to_string(),
        SecretString::from("Bearer a-stale-per-user-token"),
    )]);

    let registry = McpRegistry::from_resolved_for_principal(
        vec![
            remote_server("github", healthy.url(), "tenant_shared"),
            remote_server("jira", guarded.url(), "per_user_oauth"),
        ],
        &credentials,
    )
    .await
    .expect("an authorisation refusal from one server must not fail the inventory");

    assert!(
        registry
            .find_tool(&wire_tool_name("github", "search"))
            .is_some()
    );
    assert!(
        registry
            .find_tool(&wire_tool_name("jira", "issues"))
            .is_none(),
        "a server the gateway could not authenticate to must offer nothing"
    );
    assert_eq!(
        reported(&registry),
        vec![(
            "jira".to_string(),
            McpUnavailableReason::CredentialUnavailable
        )]
    );
    assert!(
        registry.servers_pending_user_authorisation().is_empty(),
        "a credential the server refused is not a server awaiting its first sign-in"
    );
}

#[tokio::test]
async fn a_shared_credential_server_demanding_a_sign_in_is_an_administrator_fault() {
    let guarded = guarded_server("lookup").await;
    let registry = McpRegistry::from_resolved(vec![remote_server("docs", guarded.url(), "none")])
        .await
        .expect("a misconfigured server must be reported rather than fatal");

    assert_eq!(
        reported(&registry),
        vec![(
            "docs".to_string(),
            McpUnavailableReason::ServerMisconfigured
        )],
        "a server with no per-user credential mode that demands one needs an administrator"
    );
    assert!(registry.servers_pending_user_authorisation().is_empty());
    assert!(
        registry
            .find_tool(&wire_tool_name("docs", "lookup"))
            .is_none()
    );
}

#[tokio::test]
async fn every_server_failing_still_answers_with_each_failure() {
    let registry = McpRegistry::from_resolved(vec![
        unreachable_server("jira", "tenant_shared"),
        unreachable_server("github", "tenant_shared"),
    ])
    .await
    .expect("all servers failing is still an answer, not a dead inventory");

    assert_eq!(
        reported(&registry),
        vec![
            ("jira".to_string(), McpUnavailableReason::ServerUnreachable),
            (
                "github".to_string(),
                McpUnavailableReason::ServerUnreachable
            ),
        ]
    );
    assert!(registry.tool_definitions().is_empty());
    assert!(registry.is_empty());

    let notice = registry.unavailable_notice().expect("a notice is produced");
    assert!(notice.contains("jira") && notice.contains("github"));
    for leak in ["127.0.0.1", "unreachable", "tcp", "os error", "connect"] {
        assert!(
            !notice.to_ascii_lowercase().contains(leak),
            "the notice must stay coarse: {notice}"
        );
    }
}

#[tokio::test]
async fn no_servers_configured_is_an_empty_inventory_rather_than_a_failure() {
    let registry = McpRegistry::from_resolved(Vec::new())
        .await
        .expect("no servers is not a failure");

    assert!(registry.unavailable_servers().is_empty());
    assert!(registry.unavailable_notice().is_none());
    assert!(registry.tool_definitions().is_empty());
    assert!(registry.servers_pending_user_authorisation().is_empty());
}

#[tokio::test]
async fn a_tool_on_a_server_that_has_since_failed_is_refused_however_it_is_named() {
    let healthy = listing_server("search").await;
    let flaky = listing_server("issues").await;
    let configured = || {
        vec![
            remote_server("github", healthy.url(), "tenant_shared"),
            remote_server("jira", flaky.url(), "tenant_shared"),
        ]
    };

    let first = McpRegistry::from_resolved(configured())
        .await
        .expect("both servers list while both are healthy");
    let github_hash = first
        .find_tool(&wire_tool_name("github", "search"))
        .expect("github tool")
        .definition_hash
        .clone();
    let jira_hash = first
        .find_tool(&wire_tool_name("jira", "issues"))
        .expect("jira tool")
        .definition_hash
        .clone();

    flaky.set_auth(McpTestAuth::bearer("rotated-out-from-under-the-client"));
    let mut registry = McpRegistry::from_resolved(configured())
        .await
        .expect("the healthy server still answers");
    let decision = access(&[
        ("github__search", &github_hash),
        ("jira__issues", &jira_hash),
    ]);
    registry.retain_allowed(enforced(&decision, &["github__search", "jira__issues"]));

    assert!(
        registry
            .authorise_call(&wire_tool_name("github", "search"))
            .is_ok()
    );
    assert_eq!(
        registry
            .authorise_call(&wire_tool_name("jira", "issues"))
            .err(),
        Some(McpToolError::Denied),
        "a client holding a stale listing must not reach a server the gateway lost"
    );
    assert!(
        registry
            .tool_definitions()
            .iter()
            .all(|tool| tool.function.name != wire_tool_name("jira", "issues"))
    );

    let calls_before = flaky.tool_call_count();
    assert_eq!(
        registry
            .call_tool_detailed(&wire_tool_name("jira", "issues"), "{}")
            .await
            .err(),
        Some(McpToolError::Denied)
    );
    assert_eq!(
        flaky.tool_call_count(),
        calls_before,
        "a refused call must never reach the server"
    );
}

#[test]
fn extra_unavailable_rows_join_the_registry_without_mutating_it() {
    let registry = McpRegistry::for_test_with_servers(Vec::new(), Vec::new(), Vec::new());
    let widened = registry.with_unavailable(vec![McpUnavailableServer {
        server_name: "jira".to_string(),
        credential_mode: "per_user_oauth".to_string(),
        reason: McpUnavailableReason::CredentialUnavailable,
    }]);

    assert_eq!(
        widened.unavailable_servers(),
        vec![McpUnavailableServer {
            server_name: "jira".to_string(),
            credential_mode: "per_user_oauth".to_string(),
            reason: McpUnavailableReason::CredentialUnavailable,
        }]
    );
    assert!(widened.servers_pending_user_authorisation().is_empty());
}

#[test]
fn the_unavailable_notice_names_only_servers_and_says_what_each_one_needs() {
    let registry = McpRegistry::for_test_with_servers(Vec::new(), Vec::new(), Vec::new())
        .with_unavailable(vec![
            McpUnavailableServer {
                server_name: "confluence".to_string(),
                credential_mode: "per_user_oauth".to_string(),
                reason: McpUnavailableReason::UserAuthorizationRequired,
            },
            McpUnavailableServer {
                server_name: "jira".to_string(),
                credential_mode: "tenant_shared".to_string(),
                reason: McpUnavailableReason::ExcludedByGovernance,
            },
        ]);

    let notice = registry.unavailable_notice().expect("a notice is produced");
    assert!(notice.contains("confluence"));
    assert!(notice.contains("jira"));
    assert!(
        notice.contains(McpUnavailableReason::UserAuthorizationRequired.model_hint()),
        "the model must be told a sign-in is what unblocks it"
    );
    assert!(
        !notice.contains("per_user_oauth"),
        "the credential mode is deployment detail the model has no use for"
    );
}

#[test]
fn a_registry_with_nothing_missing_says_nothing_to_the_model() {
    let registry = McpRegistry::for_test_with_servers(Vec::new(), Vec::new(), Vec::new());
    assert!(registry.unavailable_notice().is_none());
}

#[test]
fn every_unavailable_reason_has_a_stable_wire_token_and_only_one_offers_a_sign_in() {
    assert_eq!(
        McpUnavailableReason::UserAuthorizationRequired.as_wire(),
        "user_authorization_required"
    );
    assert_eq!(
        McpUnavailableReason::CredentialUnavailable.as_wire(),
        "credential_unavailable"
    );
    assert_eq!(
        McpUnavailableReason::ServerMisconfigured.as_wire(),
        "server_misconfigured"
    );
    assert_eq!(
        McpUnavailableReason::ServerUnreachable.as_wire(),
        "server_unreachable"
    );
    assert_eq!(
        McpUnavailableReason::ExcludedByGovernance.as_wire(),
        "excluded_by_governance"
    );
    assert!(McpUnavailableReason::UserAuthorizationRequired.is_user_authorisation());
    for reason in [
        McpUnavailableReason::CredentialUnavailable,
        McpUnavailableReason::ServerMisconfigured,
        McpUnavailableReason::ServerUnreachable,
        McpUnavailableReason::ExcludedByGovernance,
    ] {
        assert!(!reason.is_user_authorisation());
    }
}

#[test]
fn upstream_auth_challenges_become_a_typed_transport_failure() {
    assert!(McpToolError::AuthRequired.is_transport_level());
    assert!(McpToolError::Denied.is_transport_level());
    assert!(McpToolError::DriftBlocked.is_transport_level());
    assert!(!McpToolError::Unavailable.is_transport_level());
    assert!(!McpToolError::Failed("boom".into()).is_transport_level());

    let wrapped = anyhow::Error::from(McpToolError::AuthRequired);
    assert_eq!(
        McpToolError::from_anyhow(&wrapped),
        Some(McpToolError::AuthRequired)
    );
    assert_eq!(
        classify_mcp_transport_error(anyhow::anyhow!("plain failure")),
        McpToolError::Failed("plain failure".to_string())
    );
}
