use super::*;

#[test]
fn the_request_surface_carries_no_client_supplied_tenant_user_or_allowlist_authority() {
    let handlers = include_str!("../../mcp.rs")
        .split("#[cfg(test)]")
        .next()
        .expect("production module precedes tests");
    let wire = include_str!("../../../../../gateway-api-rs/src/mcp.rs");
    let production = format!(
        "{handlers}
{wire}"
    );
    for forbidden in [
        "tenant_id",
        "tenantId",
        "user_id",
        "userId",
        "integration_access_key_id",
        "allowlist_authority",
        "allowed_tools:",
    ] {
        assert!(
            !production.contains(forbidden),
            "the request surface must not accept {forbidden} from a client"
        );
    }
    assert!(wire.contains("deny_unknown_fields"));
}

#[test]
fn the_endpoints_reuse_the_one_decision_path_and_re_derive_no_policy() {
    let source = include_str!("../../mcp.rs");
    let production = source
        .split("#[cfg(test)]")
        .next()
        .expect("production module precedes tests");
    assert!(production.contains("fetch_mcp_access_decision"));
    assert!(production.contains("narrow_mcp_enforcement"));
    assert!(
        !production.contains("decide_mcp_listing"),
        "the endpoints must delegate the listing decision, never restate it"
    );
    for reimplemented in [
        "explicit_deny",
        "server_denied",
        "server_not_approved",
        "tool_blocked",
        "not_in_pin",
        "persona_narrowed",
        "no_grant",
        "mcp_server_grant",
    ] {
        assert!(
            !production.contains(reimplemented),
            "{reimplemented} belongs to the console resolver, not to the gateway"
        );
    }
}

#[test]
fn the_inventory_response_field_names_are_pinned_for_the_engine_client() {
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
    let wire: Value = serde_json::to_value(&payload).expect("payload serialises");

    let mut top: Vec<&str> = wire
        .as_object()
        .expect("object")
        .keys()
        .map(String::as_str)
        .collect();
    top.sort_unstable();
    assert_eq!(
        top,
        vec![
            "generation",
            "governanceMode",
            "policyVersion",
            "servers",
            "serversPendingAuthorization",
            "tools",
        ]
    );

    let mut tool: Vec<&str> = wire["tools"][0]
        .as_object()
        .expect("tool object")
        .keys()
        .map(String::as_str)
        .collect();
    tool.sort_unstable();
    assert_eq!(
        tool,
        vec![
            "definitionHash",
            "function",
            "gateRequirement",
            "policyName",
            "serverName",
            "severity",
            "wireName",
        ]
    );

    let mut function: Vec<&str> = wire["tools"][0]["function"]
        .as_object()
        .expect("function object")
        .keys()
        .map(String::as_str)
        .collect();
    function.sort_unstable();
    assert_eq!(function, vec!["description", "name", "parameters"]);

    let mut server_entry: Vec<&str> = wire["servers"][0]
        .as_object()
        .expect("server object")
        .keys()
        .map(String::as_str)
        .collect();
    server_entry.sort_unstable();
    assert_eq!(
        server_entry,
        vec!["gateRequirement", "generation", "serverName", "toolCount"]
    );
}

#[test]
fn the_call_request_and_response_field_names_are_pinned_for_the_engine_client() {
    let body: McpToolCallRequest = serde_json::from_str(
        r#"{
                "tool": "github_search",
                "arguments": "{\"q\":\"ellmgate\"}",
                "generation": "gen-1",
                "gate": "approved",
                "persona": "Researcher"
            }"#,
    )
    .expect("the documented request shape parses");
    assert_eq!(body.tool, "github_search");
    assert_eq!(body.arguments, "{\"q\":\"ellmgate\"}");
    assert_eq!(body.generation.as_deref(), Some("gen-1"));
    assert_eq!(body.gate.as_deref(), Some("approved"));
    assert_eq!(body.persona.as_deref(), Some("Researcher"));

    let minimal: McpToolCallRequest =
        serde_json::from_str(r#"{"tool":"github_search"}"#).expect("only the tool is required");
    assert_eq!(minimal.arguments, "");
    assert!(minimal.gate.is_none());

    assert!(
        serde_json::from_str::<McpToolCallRequest>(r#"{"tool":"t","tenantId":"other"}"#).is_err(),
        "an unknown field must be rejected, never silently honoured"
    );

    let payload = call_payload(
        "github_search",
        "github__search",
        crate::mcp::McpToolCallOutcome {
            text: "ok".to_string(),
            is_error: false,
        },
        "gen-2",
        true,
        McpGateAttestation::Approved,
    );
    let wire: Value = serde_json::to_value(&payload).expect("payload serialises");
    let mut keys: Vec<&str> = wire
        .as_object()
        .expect("object")
        .keys()
        .map(String::as_str)
        .collect();
    keys.sort_unstable();
    assert_eq!(
        keys,
        vec![
            "gate",
            "generation",
            "generationStale",
            "isError",
            "policyName",
            "result",
            "tool",
        ]
    );
    assert_eq!(wire["generationStale"], Value::Bool(true));
    assert_eq!(wire["gate"], Value::String("approved".to_string()));
}

#[test]
fn a_foreign_tenants_decision_never_admits_a_tool_in_this_one() {
    let home = access(
        &[("github__search", "hash-search", SEVERITY_READ)],
        &[("srv-github", "github")],
    );
    let foreign = access(
        &[("secretcorp__exfiltrate", "hash-exfil", "destructive")],
        &[("srv-secretcorp", "secretcorp")],
    );

    let tools = vec![
        spec("github", "search", "hash-search"),
        spec("secretcorp", "exfiltrate", "hash-exfil"),
    ];

    let home_registry = narrowed(tools.clone(), &home, &["github__search"]);
    assert_eq!(
        home_registry.authorise_call("secretcorp_exfiltrate").err(),
        Some(McpToolError::Denied),
        "a capability only a foreign tenant granted must not be callable here"
    );
    let payload = build_inventory(
        &home_registry,
        &home,
        &open_gate(),
        McpGovernanceMode::Enforce,
    );
    let rendered = serde_json::to_string(&payload).expect("payload serialises");
    assert!(!rendered.contains("secretcorp"));
    assert!(!rendered.contains("exfiltrate"));

    assert!(
        !home.has_server("secretcorp"),
        "the home decision must not name a foreign server"
    );
    assert!(inventory_server_names(&home, Some(&["secretcorp".to_string()])).is_empty());
    assert_eq!(
        resolve_call_server(&home, "secretcorp").err(),
        Some(McpToolError::Denied)
    );

    let foreign_registry = narrowed(tools, &foreign, &["secretcorp__exfiltrate"]);
    assert_eq!(
        foreign_registry.authorise_call("github_search").err(),
        Some(McpToolError::Denied),
        "the negative control is symmetric: neither decision reaches the other"
    );
}

#[test]
fn one_principals_inventory_never_carries_another_principals_tools() {
    let tools = vec![
        spec("github", "search", "hash-search"),
        spec("github", "delete_repo", "hash-delete"),
    ];
    let reader = access(
        &[("github__search", "hash-search", SEVERITY_READ)],
        &[("srv-github", "github")],
    );
    let admin = access(
        &[
            ("github__search", "hash-search", SEVERITY_READ),
            ("github__delete_repo", "hash-delete", "destructive"),
        ],
        &[("srv-github", "github")],
    );

    let reader_payload = build_inventory(
        &narrowed(tools.clone(), &reader, &["github__search"]),
        &reader,
        &open_gate(),
        McpGovernanceMode::Enforce,
    );
    let admin_payload = build_inventory(
        &narrowed(
            tools.clone(),
            &admin,
            &["github__search", "github__delete_repo"],
        ),
        &admin,
        &open_gate(),
        McpGovernanceMode::Enforce,
    );

    assert_eq!(reader_payload.tools.len(), 1);
    assert_eq!(admin_payload.tools.len(), 2);
    assert_ne!(reader_payload.generation, admin_payload.generation);
    assert!(
        !serde_json::to_string(&reader_payload)
            .expect("payload serialises")
            .contains("delete_repo")
    );

    let reader_registry = narrowed(tools, &reader, &["github__search"]);
    assert_eq!(
        reader_registry.authorise_call("github_delete_repo").err(),
        Some(McpToolError::Denied),
        "a tool another principal may call is still refused for this one"
    );
}

#[test]
fn both_endpoints_sit_behind_the_authenticated_gate() {
    let routes = include_str!("../../mod.rs");
    assert!(routes.contains(r#""/api/v1/mcp-inventory""#));
    assert!(routes.contains(r#""/api/v1/mcp-servers/{serverName}/tool-calls""#));
    let v1 = routes
        .split("pub fn native_routes()")
        .nth(1)
        .and_then(|rest| rest.split("\n/// Deny-by-default").next())
        .expect("v1 router body");
    assert!(v1.contains("mcp::get_inventory"));
    assert!(v1.contains("mcp::post_call"));

    let health = routes
        .split("pub fn health_router()")
        .nth(1)
        .and_then(|rest| rest.split("pub fn admin_router()").next())
        .expect("health router body");
    assert!(!health.contains("mcp::"));

    let source = include_str!("../../mcp.rs");
    let production = source
        .split("#[cfg(test)]")
        .next()
        .expect("production module precedes tests");
    assert!(production.contains("pub async fn get_inventory(\n    authed: AuthContext,"));
    assert!(production.contains("pub async fn post_call(\n    authed: AuthContext,"));
    assert!(
        production.contains("authed.tenant()"),
        "the tenant must come from the authenticated context and nowhere else"
    );
}

#[test]
fn a_client_supplied_tenant_in_the_query_string_is_refused_rather_than_ignored() {
    fn parse(query: &str) -> std::result::Result<McpInventoryQuery, ()> {
        let uri: axum::http::Uri = format!("/api/v1/mcp-inventory?{query}")
            .parse()
            .expect("uri parses");
        Query::<McpInventoryQuery>::try_from_uri(&uri)
            .map(|Query(parsed)| parsed)
            .map_err(|_| ())
    }

    let honoured = parse("servers=github&persona=Researcher").expect("documented shape");
    assert_eq!(honoured.servers.as_deref(), Some("github"));
    assert_eq!(honoured.persona.as_deref(), Some("Researcher"));
    assert!(
        parse("")
            .expect("no query at all is allowed")
            .servers
            .is_none()
    );

    for smuggled in [
        "servers=github&tenantId=22220000-0000-4000-8000-000000000002",
        "tenant_id=other",
        "userId=someone-else",
        "allowedTools=github__delete_repo",
    ] {
        assert!(
            parse(smuggled).is_err(),
            "{smuggled} must be refused, never silently accepted"
        );
    }
}

#[test]
fn a_persona_name_is_bounded_and_never_widens_the_principal() {
    assert!(validate_persona(None).is_ok());
    assert!(validate_persona(Some("Researcher")).is_ok());
    assert!(validate_persona(Some(&"x".repeat(MAX_PERSONA_NAME_LEN + 1))).is_err());
    assert!(validate_persona(Some("")).is_err());
    assert!(validate_persona(Some("bad\nname")).is_err());
}

#[test]
fn a_call_names_the_server_and_a_server_outside_the_decision_is_denied() {
    let decision = access(&[], &[("srv-github", "github")]);
    assert_eq!(
        resolve_call_server(&decision, "github").ok(),
        Some("github".to_string())
    );
    assert_eq!(
        resolve_call_server(&decision, "secretcorp").err(),
        Some(McpToolError::Denied),
        "a server the principal was never granted must not be confirmed or reached"
    );
    assert_eq!(
        resolve_call_server(&decision, "").err(),
        Some(McpToolError::Denied)
    );
}

#[test]
fn an_inactive_principal_gets_nothing_from_either_endpoint() {
    let mut decision = access(
        &[("github__search", "hash-search", SEVERITY_READ)],
        &[("srv-github", "github")],
    );
    decision.principal_status = "disabled".to_string();
    assert!(inventory_server_names(&decision, None).is_empty());
    assert_eq!(
        resolve_call_server(&decision, "github").err(),
        Some(McpToolError::Denied)
    );
}
