use super::transport::tool_definition_for_hashing;
use super::*;
use crate::mcp_test_server::{McpTestAuth, McpTestServer, McpTestServerConfig, McpTestTool};
use gateway_core::mcp::{ResolvedMcpAccessTool, mcp_policy_wire_name};
use gateway_core::mcp_tool_hash::mcp_tool_definition_hash;
use serde_json::json;

pub(super) fn spec(slug: &str, tool: &str, hash: &str) -> McpToolSpec {
    McpToolSpec {
        wire_name: wire_tool_name(slug, tool),
        policy_name: Some(mcp_policy_wire_name(slug, tool)),
        server_name: slug.to_string(),
        tool_name: tool.to_string(),
        description: Some(format!("{tool} description")),
        parameters: json!({"type":"object"}),
        definition_hash: hash.to_string(),
        header_bindings: Vec::new(),
    }
}

pub(super) fn access(entries: &[(&str, &str)]) -> ResolvedMcpAccess {
    ResolvedMcpAccess {
        policy_version: "mcp-grant-v1".to_string(),
        policy_source: "mcp_grant".to_string(),
        principal_status: "active".to_string(),
        servers: Vec::new(),
        allowed_tools: entries
            .iter()
            .map(|(wire, hash)| ResolvedMcpAccessTool {
                wire_name: (*wire).to_string(),
                definition_hash: (*hash).to_string(),
                ..ResolvedMcpAccessTool::default()
            })
            .collect(),
    }
}

fn registry() -> McpRegistry {
    McpRegistry::for_test(vec![
        spec("github", "search", "hash-search"),
        spec("github", "delete_repo", "hash-delete"),
        spec("github", "read_file", "hash-read"),
    ])
}

fn enforce(allowed: &[String], access: &ResolvedMcpAccess) -> McpEnforcement {
    McpEnforcement::Enforce(McpAllowSnapshot::from_decision(allowed, access))
}

#[test]
fn a_denied_tool_is_absent_from_the_listing() {
    let mut registry = registry();
    let decision = access(&[("github__search", "hash-search")]);
    let report = registry.retain_allowed(enforce(&["github__search".to_string()], &decision));

    assert_eq!(report.offered, 3);
    assert_eq!(report.retained, 1);
    assert_eq!(report.denied, 2);

    let listed: Vec<String> = registry
        .tool_definitions()
        .into_iter()
        .map(|tool| tool.function.name)
        .collect();
    assert_eq!(listed, vec![wire_tool_name("github", "search")]);
}

#[test]
fn the_listing_never_leaks_a_tool_the_principal_may_not_see() {
    let mut registry = registry();
    let decision = access(&[("github__search", "hash-search")]);
    registry.retain_allowed(enforce(&["github__search".to_string()], &decision));

    let rendered = format!("{:?}", registry.tool_definitions());
    assert!(!rendered.contains("delete_repo"));
    assert!(!rendered.contains("read_file"));
    assert!(!rendered.contains("hash-delete"));

    let denial = registry
        .authorise_call(&wire_tool_name("github", "delete_repo"))
        .expect_err("denied tool must not be callable");
    let denial_rendered = format!("{denial}");
    assert!(!denial_rendered.contains("delete_repo"));
    assert!(!denial_rendered.contains("github"));
    assert!(!denial_rendered.contains("hash-delete"));
    assert_eq!(denial_rendered, "mcp tool denied");
}

#[test]
fn a_denied_tool_is_refused_at_execution_even_when_the_model_names_it_unprompted() {
    let mut registry = registry();
    let decision = access(&[("github__search", "hash-search")]);
    registry.retain_allowed(enforce(&["github__search".to_string()], &decision));

    assert!(
        registry
            .authorise_call(&wire_tool_name("github", "search"))
            .is_ok()
    );
    assert_eq!(
        registry
            .authorise_call(&wire_tool_name("github", "delete_repo"))
            .err(),
        Some(McpToolError::Denied)
    );
    assert_eq!(
        registry.authorise_call("some_tool_never_offered").err(),
        Some(McpToolError::Denied)
    );
}

#[test]
fn a_registry_that_was_never_narrowed_denies_every_call_and_lists_nothing() {
    let registry = registry();
    assert!(registry.tool_definitions().is_empty());
    assert!(registry.is_empty());
    assert_eq!(
        registry
            .authorise_call(&wire_tool_name("github", "search"))
            .err(),
        Some(McpToolError::Denied)
    );
}

#[test]
fn a_store_unavailable_snapshot_fails_closed() {
    let mut registry = registry();
    let report = registry.retain_allowed(McpEnforcement::Enforce(McpAllowSnapshot::default()));
    assert_eq!(report.retained, 0);
    assert_eq!(report.denied, 3);
    assert!(registry.tool_definitions().is_empty());
    assert_eq!(
        registry
            .authorise_call(&wire_tool_name("github", "search"))
            .err(),
        Some(McpToolError::Denied)
    );
}

#[test]
fn a_drifted_definition_is_blocked_distinctly_from_a_denial() {
    let mut registry = registry();
    let decision = access(&[("github__search", "hash-from-console")]);
    let report = registry.retain_allowed(enforce(&["github__search".to_string()], &decision));
    assert_eq!(report.drifted, 1);
    assert_eq!(report.retained, 0);
    assert!(registry.tool_definitions().is_empty());
    assert_eq!(
        registry
            .authorise_call(&wire_tool_name("github", "search"))
            .err(),
        Some(McpToolError::DriftBlocked)
    );
}

#[test]
fn an_unmapped_server_is_dropped_rather_than_trusted() {
    let mut unmapped = spec("github", "search", "hash-search");
    unmapped.policy_name = None;
    let mut registry = McpRegistry::for_test(vec![unmapped]);
    let decision = access(&[("github__search", "hash-search")]);
    let report = registry.retain_allowed(enforce(&["github__search".to_string()], &decision));
    assert_eq!(report.unmapped, 1);
    assert_eq!(report.retained, 0);
    assert!(registry.tool_definitions().is_empty());
}

#[test]
fn observe_mode_lists_and_permits_everything_while_still_reporting() {
    let mut registry = registry();
    let decision = access(&[("github__search", "hash-search")]);
    let report = registry.retain_allowed(McpEnforcement::Observe(McpAllowSnapshot::from_decision(
        &["github__search".to_string()],
        &decision,
    )));
    assert_eq!(report.retained, 1);
    assert_eq!(report.denied, 2);
    assert_eq!(registry.tool_definitions().len(), 3);
    assert!(
        registry
            .authorise_call(&wire_tool_name("github", "delete_repo"))
            .is_ok()
    );
}

#[test]
fn an_empty_approved_hash_does_not_manufacture_drift() {
    let mut registry = registry();
    let decision = access(&[("github__search", "")]);
    let report = registry.retain_allowed(enforce(&["github__search".to_string()], &decision));
    assert_eq!(report.retained, 1);
    assert_eq!(report.drifted, 0);
}

#[test]
fn the_snapshot_carries_the_console_policy_version_rather_than_a_gateway_one() {
    let decision = access(&[("github__search", "hash-search")]);
    let snapshot = McpAllowSnapshot::from_decision(&["github__search".to_string()], &decision);
    assert_eq!(snapshot.policy_version(), "mcp-grant-v1");
}

#[test]
fn allowed_server_names_only_names_servers_with_a_surviving_tool() {
    let mut registry = McpRegistry::for_test(vec![
        spec("github", "search", "hash-search"),
        spec("jira", "delete_issue", "hash-delete"),
    ]);
    let decision = access(&[("github__search", "hash-search")]);
    registry.retain_allowed(enforce(&["github__search".to_string()], &decision));
    assert_eq!(registry.allowed_server_names(), vec!["github".to_string()]);
}

#[test]
fn tool_definitions_are_hashed_the_way_the_console_hashes_them() {
    let listed = json!({
        "name": "search",
        "inputSchema": {"type": "object", "properties": {}},
    });
    let definition = tool_definition_for_hashing(&listed).expect("definition");
    assert_eq!(definition.name, "search");
    assert!(definition.title.is_none());
    assert!(definition.output_schema.is_none());
    assert_eq!(definition.annotations, Some(json!({})));
    assert!(!definition.requires_user_interaction);

    let with_interaction = json!({
        "name": "search",
        "inputSchema": {"type": "object", "properties": {}},
        "requiresUserInteraction": true,
    });
    let flagged = tool_definition_for_hashing(&with_interaction).expect("definition");
    assert!(flagged.requires_user_interaction);
    assert_ne!(
        mcp_tool_definition_hash(&definition).expect("hash"),
        mcp_tool_definition_hash(&flagged).expect("hash")
    );
}

fn per_user_server(name: &str, mode: &str) -> ResolvedMcpServer {
    let mut headers = HashMap::new();
    headers.insert(
        "Authorization".to_string(),
        "Bearer tenant-shared-secret".to_string(),
    );
    ResolvedMcpServer {
        name: name.to_string(),
        server_type: "remote".to_string(),
        url: Some("https://mcp.invalid.example".to_string()),
        slug: Some(name.to_string()),
        mcp_server_id: Some("s1".to_string()),
        credential_mode: Some(mode.to_string()),
        command: Vec::new(),
        args: Vec::new(),
        env: HashMap::new(),
        headers,
        ..ResolvedMcpServer::default()
    }
}

#[tokio::test]
async fn a_per_user_server_is_never_connected_with_a_shared_credential() {
    for mode in ["per_user_oauth", "ema", "identity_forward", "something_new"] {
        let registry = McpRegistry::from_resolved(vec![per_user_server("jira", mode)])
            .await
            .expect("registry builds without contacting the server");
        assert_eq!(
            registry.servers_pending_user_authorisation(),
            vec![&McpUnavailableServer {
                server_name: "jira".to_string(),
                credential_mode: mode.to_string(),
                reason: McpUnavailableReason::UserAuthorizationRequired,
            }],
            "{mode} must defer to per-principal authorisation"
        );
        assert!(registry.tool_definitions().is_empty());
        let rendered = format!("{registry:?}");
        assert!(!rendered.contains("tenant-shared-secret"));
        assert!(!rendered.contains("Bearer"));
    }
}

#[tokio::test]
async fn a_per_user_server_with_a_resolved_credential_is_connected_rather_than_left_pending() {
    let credentials = McpPrincipalCredentials::from_entries(vec![(
        "jira".to_string(),
        SecretString::from("Bearer per-user-access-token"),
    )]);

    let mut unreachable = per_user_server("jira", "per_user_oauth");
    unreachable.url = Some("http://127.0.0.1:1/unreachable".to_string());
    let registry = McpRegistry::from_resolved_for_principal(vec![unreachable], &credentials).await;
    let registry = registry.expect("one unreachable server is not a fatal inventory");
    assert!(
        registry.servers_pending_user_authorisation().is_empty(),
        "a server the principal is authorised for must be reached rather than parked as \
         awaiting a sign-in it has already completed"
    );
    assert_eq!(
        registry
            .unavailable_servers()
            .into_iter()
            .map(|row| (row.server_name, row.reason))
            .collect::<Vec<_>>(),
        vec![("jira".to_string(), McpUnavailableReason::ServerUnreachable)],
        "an unreachable one is a reachability failure, not a prompt to authorise again"
    );
    assert!(registry.tool_definitions().is_empty());
    let rendered = format!("{registry:?}");
    assert!(!rendered.contains("per-user-access-token"));
    assert!(!rendered.contains("tenant-shared-secret"));

    let upstream = McpTestServer::start_with(McpTestServerConfig {
        tools: vec![McpTestTool::new("issues")],
        auth: McpTestAuth::bearer("per-user-access-token"),
        ..McpTestServerConfig::default()
    })
    .await
    .expect("mock mcp server");
    let mut reachable = per_user_server("jira", "per_user_oauth");
    reachable.url = Some(upstream.url().to_string());
    let connected = McpRegistry::from_resolved_for_principal(vec![reachable], &credentials)
        .await
        .expect("a reachable per-user server connects");

    assert!(
        connected
            .find_tool(&wire_tool_name("jira", "issues"))
            .is_some(),
        "the resolved credential must be spent on a real connection"
    );
    assert!(connected.unavailable_servers().is_empty());
    assert!(connected.servers_pending_user_authorisation().is_empty());
    let presented: Vec<Option<String>> = upstream
        .requests()
        .into_iter()
        .map(|request| request.authorization)
        .collect();
    assert!(
        presented
            .iter()
            .all(|value| value.as_deref() == Some("Bearer per-user-access-token")),
        "every request must carry the principal's own credential"
    );
    assert!(!presented.is_empty(), "the server must have been contacted");
}

#[tokio::test]
async fn a_per_user_server_without_a_credential_is_still_pending_authorisation() {
    let server = per_user_server("jira", "per_user_oauth");
    let registry =
        McpRegistry::from_resolved_for_principal(vec![server], &McpPrincipalCredentials::none())
            .await
            .expect("registry builds without contacting the server");
    assert_eq!(
        registry.servers_pending_user_authorisation(),
        vec![&McpUnavailableServer {
            server_name: "jira".to_string(),
            credential_mode: "per_user_oauth".to_string(),
            reason: McpUnavailableReason::UserAuthorizationRequired,
        }]
    );
}

#[test]
fn the_per_user_credential_replaces_the_tenant_shared_authorization_header() {
    let mut configured = HashMap::new();
    configured.insert(
        "Authorization".to_string(),
        "Bearer tenant-shared-secret".to_string(),
    );
    configured.insert("X-Trace".to_string(), "on".to_string());

    let headers = per_principal_headers(
        &configured,
        &SecretString::from("Bearer per-user-access-token"),
    );

    let rendered = format!("{headers:?}");
    assert!(
        !rendered.contains("tenant-shared-secret"),
        "a per-user server must never carry the tenant-shared credential: {rendered}"
    );
    assert_eq!(
        headers
            .iter()
            .filter(|(key, _)| key.eq_ignore_ascii_case("authorization"))
            .count(),
        1,
        "exactly one authorization header must survive"
    );
    assert_eq!(
        headers.get("authorization").map(String::as_str),
        Some("Bearer per-user-access-token")
    );
    assert_eq!(headers.get("X-Trace").map(String::as_str), Some("on"));

    let carrying = ResolvedMcpServer {
        headers,
        ..per_user_server("jira", "per_user_oauth")
    };
    let debugged = format!("{carrying:?}");
    assert!(
        !debugged.contains("per-user-access-token") && !debugged.contains("Bearer"),
        "a server carrying a per-user credential must still redact it in Debug: {debugged}"
    );
}

#[test]
fn principal_credentials_never_render_a_token_in_debug_output() {
    let credentials = McpPrincipalCredentials::from_entries(vec![(
        "jira".to_string(),
        SecretString::from("Bearer per-user-access-token"),
    )]);
    let rendered = format!("{credentials:?}");
    assert!(!rendered.contains("per-user-access-token"), "{rendered}");
    assert!(rendered.contains("redacted"));
    assert_eq!(credentials.len(), 1);
}

#[tokio::test]
async fn a_tenant_shared_server_keeps_todays_behaviour() {
    let mut shared = per_user_server("github", "tenant_shared");
    shared.url = Some("http://127.0.0.1:1/unreachable".to_string());
    let registry = McpRegistry::from_resolved(vec![shared]).await;
    match registry {
        Ok(registry) => assert!(registry.servers_pending_user_authorisation().is_empty()),
        Err(error) => {
            assert!(!format!("{error}").contains("tenant-shared-secret"));
        }
    }
}

#[tokio::test]
async fn a_per_user_server_records_the_raw_catalogue_the_principal_saw() {
    let upstream = McpTestServer::start_with(McpTestServerConfig {
        tools: vec![McpTestTool::new("issues")],
        auth: McpTestAuth::bearer("per-user-access-token"),
        ..McpTestServerConfig::default()
    })
    .await
    .expect("mock mcp server");
    let credentials = McpPrincipalCredentials::from_entries(vec![(
        "jira".to_string(),
        SecretString::from("Bearer per-user-access-token"),
    )]);
    let mut server = per_user_server("jira", "per_user_oauth");
    server.url = Some(upstream.url().to_string());

    let registry = McpRegistry::from_resolved_for_principal(vec![server], &credentials)
        .await
        .expect("a reachable per-user server connects");

    let catalogues = registry.observed_catalogues();
    assert_eq!(catalogues.len(), 1, "one per-user server, one catalogue");
    let observed = &catalogues[0];
    assert_eq!(observed.server_name, "jira");
    assert_eq!(observed.mcp_server_id, "s1");
    assert_eq!(observed.credential_mode, "per_user_oauth");
    assert!(!observed.protocol_version.is_empty());
    assert_eq!(observed.tools.len(), 1);
    assert_eq!(
        observed.tools[0].get("name").and_then(Value::as_str),
        Some("issues"),
        "the raw wire entry must reach the console undigested"
    );
    assert!(
        observed.tools[0].get("inputSchema").is_some(),
        "the console hashes the raw schema, so it must be carried"
    );
    assert!(
        observed
            .server_info
            .as_ref()
            .and_then(|info| info.get("name"))
            .and_then(Value::as_str)
            .is_some(),
        "the announced server identity is evidence too"
    );
}

#[tokio::test]
async fn a_console_credential_server_records_no_observed_catalogue() {
    for mode in ["none", "tenant_shared"] {
        let upstream = McpTestServer::start_with(McpTestServerConfig {
            tools: vec![McpTestTool::new("search")],
            ..McpTestServerConfig::default()
        })
        .await
        .expect("mock mcp server");
        let registry =
            McpRegistry::from_resolved(vec![remote_server("github", upstream.url(), mode)])
                .await
                .expect("a reachable server connects");
        assert!(
            registry.observed_catalogues().is_empty(),
            "{mode} is discovered by the console itself, so the gateway submits nothing"
        );
        assert!(
            registry
                .find_tool(&wire_tool_name("github", "search"))
                .is_some(),
            "the listing itself must still have happened"
        );
    }
}

#[tokio::test]
async fn a_per_user_server_that_listed_nothing_records_no_catalogue() {
    let upstream = McpTestServer::start_with(McpTestServerConfig {
        tools: Vec::new(),
        auth: McpTestAuth::bearer("per-user-access-token"),
        ..McpTestServerConfig::default()
    })
    .await
    .expect("mock mcp server");
    let credentials = McpPrincipalCredentials::from_entries(vec![(
        "jira".to_string(),
        SecretString::from("Bearer per-user-access-token"),
    )]);
    let mut server = per_user_server("jira", "per_user_oauth");
    server.url = Some(upstream.url().to_string());

    let registry = McpRegistry::from_resolved_for_principal(vec![server], &credentials)
        .await
        .expect("an empty listing is still a connection");

    assert!(
        registry.observed_catalogues().is_empty(),
        "a principal who can see nothing is evidence about that principal, not about the server"
    );
}

#[tokio::test]
async fn a_per_user_server_the_console_does_not_know_records_no_catalogue() {
    let upstream = McpTestServer::start_with(McpTestServerConfig {
        tools: vec![McpTestTool::new("issues")],
        auth: McpTestAuth::bearer("per-user-access-token"),
        ..McpTestServerConfig::default()
    })
    .await
    .expect("mock mcp server");
    let credentials = McpPrincipalCredentials::from_entries(vec![(
        "jira".to_string(),
        SecretString::from("Bearer per-user-access-token"),
    )]);
    let mut server = per_user_server("jira", "per_user_oauth");
    server.url = Some(upstream.url().to_string());
    server.mcp_server_id = None;

    let registry = McpRegistry::from_resolved_for_principal(vec![server], &credentials)
        .await
        .expect("a reachable per-user server connects");

    assert!(
        registry.observed_catalogues().is_empty(),
        "without the console's own server id there is nothing to submit against"
    );
}

#[tokio::test]
async fn an_unreachable_per_user_server_records_no_catalogue() {
    let credentials = McpPrincipalCredentials::from_entries(vec![(
        "jira".to_string(),
        SecretString::from("Bearer per-user-access-token"),
    )]);
    let mut server = per_user_server("jira", "per_user_oauth");
    server.url = Some("http://127.0.0.1:1/unreachable".to_string());

    let registry = McpRegistry::from_resolved_for_principal(vec![server], &credentials)
        .await
        .expect("one unreachable server is not a fatal inventory");

    assert!(registry.observed_catalogues().is_empty());
}

#[tokio::test]
async fn the_observed_catalogue_carries_no_credential_material() {
    let upstream = McpTestServer::start_with(McpTestServerConfig {
        tools: vec![McpTestTool::new("issues")],
        auth: McpTestAuth::bearer("per-user-access-token"),
        ..McpTestServerConfig::default()
    })
    .await
    .expect("mock mcp server");
    let credentials = McpPrincipalCredentials::from_entries(vec![(
        "jira".to_string(),
        SecretString::from("Bearer per-user-access-token"),
    )]);
    let mut server = per_user_server("jira", "per_user_oauth");
    server.url = Some(upstream.url().to_string());

    let registry = McpRegistry::from_resolved_for_principal(vec![server], &credentials)
        .await
        .expect("a reachable per-user server connects");

    let rendered = format!("{:?}", registry.observed_catalogues());
    assert!(!rendered.contains("per-user-access-token"), "{rendered}");
    assert!(!rendered.contains("tenant-shared-secret"), "{rendered}");
    assert!(!rendered.contains("Bearer"), "{rendered}");
}

#[tokio::test]
async fn governance_narrowing_does_not_edit_the_evidence() {
    let upstream = McpTestServer::start_with(McpTestServerConfig {
        tools: vec![McpTestTool::new("issues"), McpTestTool::new("delete_repo")],
        auth: McpTestAuth::bearer("per-user-access-token"),
        ..McpTestServerConfig::default()
    })
    .await
    .expect("mock mcp server");
    let credentials = McpPrincipalCredentials::from_entries(vec![(
        "jira".to_string(),
        SecretString::from("Bearer per-user-access-token"),
    )]);
    let mut server = per_user_server("jira", "per_user_oauth");
    server.url = Some(upstream.url().to_string());

    let mut registry = McpRegistry::from_resolved_for_principal(vec![server], &credentials)
        .await
        .expect("a reachable per-user server connects");
    let decision = access(&[]);
    registry.retain_allowed(enforced(&decision, &[]));

    assert!(
        registry.allowed_tool_specs().is_empty(),
        "an empty allow-set denies every tool"
    );
    assert_eq!(
        registry
            .observed_catalogues()
            .first()
            .map(|c| c.tools.len()),
        Some(2),
        "the submission is what the server said, not what policy allows"
    );
}

pub(super) fn remote_server(name: &str, url: &str, mode: &str) -> ResolvedMcpServer {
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

pub(super) fn enforced(decision: &ResolvedMcpAccess, allowed: &[&str]) -> McpEnforcement {
    let owned: Vec<String> = allowed.iter().map(|value| (*value).to_string()).collect();
    McpEnforcement::Enforce(McpAllowSnapshot::from_decision(&owned, decision))
}

fn graded(
    entries: &[(&str, &str, ellmgate_gateway_api::mcp::McpToolSeverity)],
) -> ResolvedMcpAccess {
    ResolvedMcpAccess {
        allowed_tools: entries
            .iter()
            .map(|(wire, hash, severity)| ResolvedMcpAccessTool {
                wire_name: (*wire).to_string(),
                definition_hash: (*hash).to_string(),
                severity: *severity,
                ..ResolvedMcpAccessTool::default()
            })
            .collect(),
        ..access(&[])
    }
}

#[test]
fn only_a_tool_with_a_known_non_destructive_risk_offers_a_session_approval() {
    use ellmgate_gateway_api::mcp::McpToolSeverity;
    let mut registry = registry();
    let decision = graded(&[
        ("github__search", "hash-search", McpToolSeverity::Unknown),
        ("github__read_file", "hash-read", McpToolSeverity::Read),
        (
            "github__delete_repo",
            "hash-delete",
            McpToolSeverity::Destructive,
        ),
    ]);
    let allowed: Vec<String> = ["github__search", "github__read_file", "github__delete_repo"]
        .iter()
        .map(|name| (*name).to_string())
        .collect();
    registry.retain_allowed(enforce(&allowed, &decision));
    assert!(registry.offers_session_approval(&wire_tool_name("github", "search")));
    assert!(registry.offers_session_approval(&wire_tool_name("github", "read_file")));
    assert!(!registry.offers_session_approval(&wire_tool_name("github", "delete_repo")));
}

#[test]
fn a_forced_tool_never_offers_a_session_approval() {
    use ellmgate_gateway_api::mcp::McpToolSeverity;
    let mut registry = registry();
    let decision = graded(&[("github__search", "hash-search", McpToolSeverity::Forced)]);
    registry.retain_allowed(enforce(&["github__search".to_string()], &decision));
    assert!(!registry.offers_session_approval(&wire_tool_name("github", "search")));
}

#[test]
fn observe_mode_treats_a_tool_without_a_known_risk_as_destructive_for_approvals() {
    use ellmgate_gateway_api::mcp::McpToolSeverity;
    let mut registry = registry();
    let decision = graded(&[("github__search", "hash-search", McpToolSeverity::Read)]);
    registry.retain_allowed(McpEnforcement::Observe(McpAllowSnapshot::from_decision(
        &["github__search".to_string()],
        &decision,
    )));
    assert!(registry.offers_session_approval(&wire_tool_name("github", "search")));
    assert!(
        !registry.offers_session_approval(&wire_tool_name("github", "delete_repo")),
        "a tool observe mode lets through without a risk policy asks every time"
    );
}

#[test]
fn a_tool_without_a_policy_name_or_any_enforcement_never_offers_a_session_approval() {
    let unmapped = McpToolSpec {
        policy_name: None,
        ..spec("github", "search", "hash-search")
    };
    let mut registry = McpRegistry::for_test(vec![unmapped]);
    assert!(!registry.offers_session_approval(&wire_tool_name("github", "search")));
    let decision = access(&[("github__search", "hash-search")]);
    registry.retain_allowed(McpEnforcement::Observe(McpAllowSnapshot::from_decision(
        &["github__search".to_string()],
        &decision,
    )));
    assert!(!registry.offers_session_approval(&wire_tool_name("github", "search")));
}
