use super::*;
use crate::mcp::MCP_REASON_USER_AUTHORIZATION_REQUIRED as MCP_PENDING_REASON_USER_AUTHORIZATION;
use crate::mcp::{McpAllowSnapshot, McpEnforcement, McpRegistry, McpToolError, McpToolSpec};
use crate::routes::chat::mcp_allowlists::McpGovernanceMode;
use gateway_core::mcp::{
    McpGateAttestation, McpGatePolicy, McpGateRequirement, ResolvedMcpAccess,
    ResolvedMcpAccessServer, ResolvedMcpAccessTool, ResolvedMcpServer, mcp_policy_wire_name,
};
use serde_json::{Value, json};
use std::collections::HashMap;

const SEVERITY_READ: &str = "read";

fn spec(server: &str, tool: &str, hash: &str) -> McpToolSpec {
    McpToolSpec {
        wire_name: format!("{server}_{tool}"),
        policy_name: Some(mcp_policy_wire_name(server, tool)),
        server_name: server.to_string(),
        tool_name: tool.to_string(),
        description: Some(format!("{tool} description")),
        parameters: json!({"type": "object", "properties": {}}),
        definition_hash: hash.to_string(),
        header_bindings: Vec::new(),
    }
}

fn access(entries: &[(&str, &str, &str)], servers: &[(&str, &str)]) -> ResolvedMcpAccess {
    ResolvedMcpAccess {
        policy_version: "mcp-grant-v1".to_string(),
        policy_source: "mcp_grant".to_string(),
        principal_status: "active".to_string(),
        servers: servers
            .iter()
            .map(|(id, name)| ResolvedMcpAccessServer {
                mcp_server_id: (*id).to_string(),
                slug: (*name).to_string(),
                name: (*name).to_string(),
                credential_mode: "tenant_shared".to_string(),
                allowed_tools: Vec::new(),
                definition_hashes: HashMap::new(),
                unavailable_reason: None,
            })
            .collect(),
        allowed_tools: entries
            .iter()
            .map(|(wire, hash, severity)| ResolvedMcpAccessTool {
                wire_name: (*wire).to_string(),
                definition_hash: (*hash).to_string(),
                severity: serde_json::from_value(serde_json::Value::String(
                    (*severity).to_string(),
                ))
                .expect("a known severity"),
                ..ResolvedMcpAccessTool::default()
            })
            .collect(),
    }
}

fn server(name: &str, url: &str, mode: &str) -> ResolvedMcpServer {
    let mut headers = HashMap::new();
    headers.insert(
        "Authorization".to_string(),
        "Bearer tenant-shared-secret".to_string(),
    );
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
        headers,
        ..ResolvedMcpServer::default()
    }
}

fn narrowed(
    tools: Vec<McpToolSpec>,
    decision: &ResolvedMcpAccess,
    allowed: &[&str],
) -> McpRegistry {
    let owned: Vec<String> = allowed.iter().map(|value| (*value).to_string()).collect();
    let mut registry = McpRegistry::for_test(tools);
    registry.retain_allowed(McpEnforcement::Enforce(McpAllowSnapshot::from_decision(
        &owned, decision,
    )));
    registry
}

fn open_gate() -> McpGatePolicy {
    McpGatePolicy::new(None, None)
}

#[test]
fn the_inventory_lists_only_the_principals_allowed_tools() {
    let decision = access(
        &[("github__search", "hash-search", SEVERITY_READ)],
        &[("srv-github", "github")],
    );
    let registry = narrowed(
        vec![
            spec("github", "search", "hash-search"),
            spec("github", "delete_repo", "hash-delete"),
        ],
        &decision,
        &["github__search"],
    );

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
            .map(|tool| tool.policy_name.clone())
            .collect::<Vec<_>>(),
        vec!["github__search".to_string()]
    );
    let rendered = serde_json::to_string(&payload).expect("payload serialises");
    assert!(!rendered.contains("delete_repo"));
    assert!(!rendered.contains("hash-delete"));
}

#[test]
fn the_inventory_carries_the_wire_name_policy_name_hash_severity_and_function_definition() {
    let decision = access(
        &[("github__search", "hash-search", SEVERITY_READ)],
        &[("srv-github", "github")],
    );
    let registry = narrowed(
        vec![spec("github", "search", "hash-search")],
        &decision,
        &["github__search"],
    );

    let payload = build_inventory(
        &registry,
        &decision,
        &open_gate(),
        McpGovernanceMode::Enforce,
    );
    let tool = payload.tools.first().expect("one tool");

    assert_eq!(tool.wire_name, "github_search");
    assert_eq!(tool.policy_name, "github__search");
    assert_eq!(tool.server_name, "github");
    assert_eq!(tool.definition_hash, "hash-search");
    assert_eq!(tool.severity.as_str(), SEVERITY_READ);
    assert_eq!(tool.function.name, "github_search");
    assert_eq!(
        tool.function.description.as_deref(),
        Some("search description")
    );
    assert_eq!(
        Value::Object(tool.function.parameters.clone()),
        json!({"type":"object","properties":{}})
    );
    assert_eq!(payload.policy_version, "mcp-grant-v1");
    assert_eq!(
        payload.governance_mode,
        ellmgate_gateway_api::mcp::McpGovernanceMode::Enforce
    );
}

#[test]
fn the_inventory_names_servers_needing_user_authorisation_rather_than_omitting_them() {
    let decision = access(&[], &[("srv-jira", "jira")]);
    let mut registry = McpRegistry::for_test_with_servers(
        Vec::new(),
        Vec::new(),
        vec![McpUnavailableServer {
            server_name: "jira".to_string(),
            credential_mode: "per_user_oauth".to_string(),
            reason: McpUnavailableReason::UserAuthorizationRequired,
        }],
    );
    registry.retain_allowed(McpEnforcement::Enforce(McpAllowSnapshot::from_decision(
        &[],
        &decision,
    )));

    let payload = build_inventory(
        &registry,
        &decision,
        &open_gate(),
        McpGovernanceMode::Enforce,
    );

    assert!(payload.tools.is_empty());
    assert_eq!(payload.servers_pending_authorization.len(), 1);
    let pending = &payload.servers_pending_authorization[0];
    assert_eq!(pending.server_name, "jira");
    assert_eq!(pending.credential_mode.as_str(), "per_user_oauth");
    assert_eq!(
        pending.reason.as_str(),
        MCP_PENDING_REASON_USER_AUTHORIZATION
    );
    let rendered = serde_json::to_string(&payload).expect("payload serialises");
    assert!(!rendered.contains("tenant-shared-secret"));
}

#[test]
fn the_user_authorisation_token_the_wire_has_always_carried_is_the_one_the_reason_emits() {
    assert_eq!(
        McpUnavailableReason::UserAuthorizationRequired.as_wire(),
        MCP_PENDING_REASON_USER_AUTHORIZATION
    );
}

#[test]
fn a_server_excluded_by_governance_is_listed_with_its_reason_rather_than_omitted() {
    let decision = access(
        &[("github__search", "hash-search", SEVERITY_READ)],
        &[("srv-github", "github")],
    );
    let mut registry = McpRegistry::for_test_with_servers(
        vec![server(
            "github",
            "https://mcp.invalid.example",
            "tenant_shared",
        )],
        vec![spec("github", "search", "drifted-hash")],
        Vec::new(),
    );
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

    assert!(payload.tools.is_empty());
    assert!(payload.servers.is_empty());
    assert_eq!(payload.servers_pending_authorization.len(), 1);
    let row = &payload.servers_pending_authorization[0];
    assert_eq!(row.server_name, "github");
    assert_eq!(row.reason.as_str(), "excluded_by_governance");
    let rendered = serde_json::to_string(&payload).expect("payload serialises");
    assert!(
        !rendered.contains("mcp.invalid.example"),
        "the reason must not carry the server url"
    );
    assert!(
        !rendered.contains("drifted-hash"),
        "the reason must not carry the tool identity policy withheld"
    );
    assert!(!rendered.contains("tenant-shared-secret"));
}

#[test]
fn a_chat_turn_that_loses_an_mcp_server_tells_the_model_rather_than_staying_silent() {
    let prepare = include_str!("../../chat/prepare.rs");
    let turn = prepare
        .split("if !activated_mcp_names.is_empty()")
        .nth(1)
        .and_then(|rest| rest.split("declarative_plugin_names").next())
        .expect("the mcp arm of the chat turn");
    let notice = turn
        .find("registry.unavailable_notice()")
        .expect("the turn must ask what the principal cannot use");
    let available = turn
        .find("MCP integrations available for this turn")
        .expect("the turn still names what the principal can use");
    assert!(
        notice < available,
        "the model must learn what is missing on the same turn it learns what is present"
    );
    assert!(
        turn[notice..].contains("MessageRole::System"),
        "the notice belongs in a system message, never in the assistant's own voice"
    );
}

#[test]
fn a_reason_the_gateway_publishes_is_a_closed_vocabulary_of_coarse_tokens() {
    for reason in [
        McpUnavailableReason::UserAuthorizationRequired,
        McpUnavailableReason::CredentialUnavailable,
        McpUnavailableReason::ServerMisconfigured,
        McpUnavailableReason::ServerUnreachable,
        McpUnavailableReason::ExcludedByGovernance,
    ] {
        let token = reason.as_wire();
        assert!(
            token
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte == b'_'),
            "{token} must be a stable machine token, never free text"
        );
    }
}

#[test]
fn signing_in_moves_a_server_out_of_the_unavailable_list_and_changes_the_generation() {
    let decision = access(
        &[("jira__search", "hash-search", SEVERITY_READ)],
        &[("srv-jira", "jira")],
    );
    let allowed = ["jira__search".to_string()];

    let before = McpRegistry::for_test_with_servers(
        Vec::new(),
        Vec::new(),
        vec![McpUnavailableServer {
            server_name: "jira".to_string(),
            credential_mode: "per_user_oauth".to_string(),
            reason: McpUnavailableReason::UserAuthorizationRequired,
        }],
    );
    let mut before = before;
    before.retain_allowed(McpEnforcement::Enforce(McpAllowSnapshot::from_decision(
        &allowed, &decision,
    )));

    let mut after = McpRegistry::for_test_with_servers(
        vec![server(
            "jira",
            "https://mcp.invalid.example",
            "per_user_oauth",
        )],
        vec![spec("jira", "search", "hash-search")],
        Vec::new(),
    );
    after.retain_allowed(McpEnforcement::Enforce(McpAllowSnapshot::from_decision(
        &allowed, &decision,
    )));

    let unauthorised =
        build_inventory(&before, &decision, &open_gate(), McpGovernanceMode::Enforce);
    let authorised = build_inventory(&after, &decision, &open_gate(), McpGovernanceMode::Enforce);

    assert_eq!(unauthorised.servers_pending_authorization.len(), 1);
    assert!(unauthorised.servers.is_empty());
    assert!(
        authorised.servers_pending_authorization.is_empty(),
        "a client that refetches after signing in must stop being told to sign in"
    );
    assert_eq!(
        authorised
            .servers
            .iter()
            .map(|entry| entry.server_name.clone())
            .collect::<Vec<String>>(),
        vec!["jira".to_string()]
    );
    assert_ne!(
        unauthorised.generation, authorised.generation,
        "the generation is what tells a polling client the plane moved"
    );
}

#[test]
fn a_credential_the_vault_will_not_hand_over_is_reported_without_saying_why() {
    let servers = vec![server(
        "jira",
        "https://mcp.invalid.example",
        "per_user_oauth",
    )];
    let outcome = PrincipalCredentialOutcome {
        denied: vec!["jira".to_string()],
        unavailable: Vec::new(),
    };

    let rows = unusable_credential_rows(&servers, &outcome);

    assert_eq!(
        rows,
        vec![McpUnavailableServer {
            server_name: "jira".to_string(),
            credential_mode: "per_user_oauth".to_string(),
            reason: McpUnavailableReason::CredentialUnavailable,
        }],
        "a refusal and a vault fault must be indistinguishable on the wire"
    );

    let faulted = PrincipalCredentialOutcome {
        denied: Vec::new(),
        unavailable: vec!["jira".to_string()],
    };
    assert_eq!(rows, unusable_credential_rows(&servers, &faulted));
}

#[test]
fn a_drifted_tool_is_absent_from_the_inventory() {
    let decision = access(
        &[("github__search", "hash-from-console", SEVERITY_READ)],
        &[("srv-github", "github")],
    );
    let registry = narrowed(
        vec![spec("github", "search", "hash-live-and-different")],
        &decision,
        &["github__search"],
    );
    let payload = build_inventory(
        &registry,
        &decision,
        &open_gate(),
        McpGovernanceMode::Enforce,
    );
    assert!(payload.tools.is_empty());
}

#[test]
fn the_generation_moves_when_the_approved_definition_or_the_allow_set_moves() {
    let decision = access(
        &[("github__search", "hash-search", SEVERITY_READ)],
        &[("srv-github", "github")],
    );
    let base = build_inventory(
        &narrowed(
            vec![spec("github", "search", "hash-search")],
            &decision,
            &["github__search"],
        ),
        &decision,
        &open_gate(),
        McpGovernanceMode::Enforce,
    );

    let moved_hash = access(
        &[("github__search", "hash-search-v2", SEVERITY_READ)],
        &[("srv-github", "github")],
    );
    let after_hash = build_inventory(
        &narrowed(
            vec![spec("github", "search", "hash-search-v2")],
            &moved_hash,
            &["github__search"],
        ),
        &moved_hash,
        &open_gate(),
        McpGovernanceMode::Enforce,
    );
    assert_ne!(base.generation, after_hash.generation);

    let widened = access(
        &[
            ("github__search", "hash-search", SEVERITY_READ),
            ("github__read_file", "hash-read", SEVERITY_READ),
        ],
        &[("srv-github", "github")],
    );
    let after_allow = build_inventory(
        &narrowed(
            vec![
                spec("github", "search", "hash-search"),
                spec("github", "read_file", "hash-read"),
            ],
            &widened,
            &["github__search", "github__read_file"],
        ),
        &widened,
        &open_gate(),
        McpGovernanceMode::Enforce,
    );
    assert_ne!(base.generation, after_allow.generation);
}

#[test]
fn the_generation_does_not_move_on_listing_order_alone() {
    let decision = access(
        &[
            ("github__search", "hash-search", SEVERITY_READ),
            ("github__read_file", "hash-read", SEVERITY_READ),
        ],
        &[("srv-github", "github")],
    );
    let forward = build_inventory(
        &narrowed(
            vec![
                spec("github", "search", "hash-search"),
                spec("github", "read_file", "hash-read"),
            ],
            &decision,
            &["github__search", "github__read_file"],
        ),
        &decision,
        &open_gate(),
        McpGovernanceMode::Enforce,
    );
    let reversed = build_inventory(
        &narrowed(
            vec![
                spec("github", "read_file", "hash-read"),
                spec("github", "search", "hash-search"),
            ],
            &decision,
            &["github__search", "github__read_file"],
        ),
        &decision,
        &open_gate(),
        McpGovernanceMode::Enforce,
    );
    assert_eq!(forward.generation, reversed.generation);
}

#[test]
fn the_generation_moves_when_the_gate_requirement_moves() {
    let decision = access(
        &[("github__search", "hash-search", SEVERITY_READ)],
        &[("srv-github", "github")],
    );
    let registry = narrowed(
        vec![spec("github", "search", "hash-search")],
        &decision,
        &["github__search"],
    );
    let open = build_inventory(
        &registry,
        &decision,
        &open_gate(),
        McpGovernanceMode::Enforce,
    );
    let gated = build_inventory(
        &registry,
        &decision,
        &McpGatePolicy::new(None, Some("github")),
        McpGovernanceMode::Enforce,
    );
    assert_ne!(open.generation, gated.generation);
    assert_eq!(gated.tools[0].gate_requirement.as_str(), "human_gate");
    assert_eq!(open.tools[0].gate_requirement.as_str(), "none");
}

#[test]
fn requested_servers_narrow_the_inventory_and_can_never_widen_it() {
    let decision = access(&[], &[("srv-github", "github"), ("srv-jira", "jira")]);
    assert_eq!(
        inventory_server_names(&decision, None),
        vec!["github".to_string(), "jira".to_string()]
    );
    assert_eq!(
        inventory_server_names(&decision, Some(&["jira".to_string()])),
        vec!["jira".to_string()]
    );
    assert_eq!(
        inventory_server_names(
            &decision,
            Some(&["secretcorp".to_string(), "jira".to_string()])
        ),
        vec!["jira".to_string()],
        "a server outside the decision is dropped rather than confirmed"
    );
    assert!(inventory_server_names(&decision, Some(&["secretcorp".to_string()])).is_empty());
}

#[test]
fn more_servers_than_the_ceiling_are_refused_rather_than_silently_truncated() {
    let many: String = (0..MAX_MCP_INVENTORY_SERVERS + 1)
        .map(|index| format!("server{index}"))
        .collect::<Vec<_>>()
        .join(",");
    assert!(parse_requested_servers(Some(&many)).is_err());
    assert!(parse_requested_servers(Some("github,jira")).is_ok());
    assert!(
        parse_requested_servers(None)
            .expect("absent is allowed")
            .is_none()
    );
    assert!(parse_requested_servers(Some("../etc/passwd")).is_err());
    assert!(parse_requested_servers(Some("")).is_err());
}

#[test]
fn a_tool_absent_from_the_inventory_is_refused_at_call_time_even_when_named_directly() {
    let decision = access(
        &[("github__search", "hash-search", SEVERITY_READ)],
        &[("srv-github", "github")],
    );
    let registry = narrowed(
        vec![
            spec("github", "search", "hash-search"),
            spec("github", "delete_repo", "hash-delete"),
        ],
        &decision,
        &["github__search"],
    );

    assert!(registry.authorise_call("github_search").is_ok());
    assert_eq!(
        registry.authorise_call("github_delete_repo").err(),
        Some(McpToolError::Denied)
    );
    assert_eq!(
        registry.authorise_call("github_never_offered").err(),
        Some(McpToolError::Denied)
    );
}

#[test]
fn a_drifted_definition_is_refused_at_call_time() {
    let decision = access(
        &[("github__search", "hash-from-console", SEVERITY_READ)],
        &[("srv-github", "github")],
    );
    let registry = narrowed(
        vec![spec("github", "search", "hash-live-and-different")],
        &decision,
        &["github__search"],
    );
    assert_eq!(
        registry.authorise_call("github_search").err(),
        Some(McpToolError::DriftBlocked)
    );
}

#[test]
fn the_governance_failures_are_distinct_transport_statuses_and_none_is_a_200() {
    use axum::http::StatusCode;
    use axum::response::IntoResponse;

    let cases = [
        (
            McpToolError::AuthRequired,
            StatusCode::FORBIDDEN,
            "mcp_authorization_required",
        ),
        (
            McpToolError::Denied,
            StatusCode::FORBIDDEN,
            "mcp_tool_denied",
        ),
        (
            McpToolError::DriftBlocked,
            StatusCode::FORBIDDEN,
            "mcp_definition_drift",
        ),
        (
            McpToolError::GateRequired,
            StatusCode::FORBIDDEN,
            "mcp_gate_required",
        ),
    ];

    let mut seen: Vec<(StatusCode, &str)> = Vec::new();
    for (error, status, code) in cases {
        let mapped = mcp_call_failure(&error);
        let response = mapped.into_response();
        assert_eq!(response.status(), status);
        assert_ne!(response.status(), StatusCode::OK);
        assert_eq!(
            response
                .headers()
                .get("x-ellmgate-error-code")
                .and_then(|value| value.to_str().ok()),
            Some(code)
        );
        assert!(
            !seen.iter().any(|entry| entry == &(status, code)),
            "{code} must be distinguishable from every other governance failure"
        );
        seen.push((status, code));
    }
    assert_eq!(seen.len(), 4);
}

#[test]
fn an_infrastructure_failure_is_never_a_200_either() {
    use axum::http::StatusCode;
    use axum::response::IntoResponse;

    for error in [
        McpToolError::Unavailable,
        McpToolError::Failed("upstream exploded with secret-detail".to_string()),
    ] {
        let response = mcp_call_failure(&error).into_response();
        assert_ne!(response.status(), StatusCode::OK);
        assert_eq!(response.status(), StatusCode::BAD_GATEWAY);
    }
}

#[test]
fn a_transport_failure_never_echoes_upstream_detail_to_the_caller() {
    let mapped = mcp_call_failure(&McpToolError::Failed(
        "https://internal.invalid/secret?token=abc".to_string(),
    ));
    let rendered = format!("{mapped:?}");
    assert!(!rendered.contains("internal.invalid"));
    assert!(!rendered.contains("token=abc"));
}

#[test]
fn a_tool_that_reports_its_own_failure_is_still_a_tool_result() {
    let payload = call_payload(
        "github_search",
        "github__search",
        crate::mcp::McpToolCallOutcome {
            text: "issue not found".to_string(),
            is_error: true,
        },
        "generation-token",
        false,
        McpGateAttestation::NotRequired,
    );
    assert!(payload.is_error);
    assert_eq!(payload.result, "issue not found");
    assert_eq!(payload.gate, "not_required");
}

mod call_path;
mod contract;
mod live_server;
mod per_user_credentials;
mod persona;
mod surface;

#[test]
fn a_tool_observe_mode_lists_without_a_risk_policy_reaches_the_engine_as_destructive() {
    let decision = access(
        &[("github__search", "hash-search", SEVERITY_READ)],
        &[("srv-github", "github")],
    );
    let mut registry = McpRegistry::for_test(vec![
        spec("github", "search", "hash-search"),
        spec("github", "delete_repo", "hash-delete"),
    ]);
    registry.retain_allowed(McpEnforcement::Observe(McpAllowSnapshot::from_decision(
        &["github__search".to_string()],
        &decision,
    )));

    let payload = build_inventory(
        &registry,
        &decision,
        &open_gate(),
        McpGovernanceMode::Observe,
    );
    let severity_of = |policy: &str| {
        payload
            .tools
            .iter()
            .find(|tool| tool.policy_name == policy)
            .map(|tool| tool.severity.as_str())
    };
    assert_eq!(severity_of("github__search"), Some(SEVERITY_READ));
    assert_eq!(severity_of("github__delete_repo"), Some("destructive"));
}
