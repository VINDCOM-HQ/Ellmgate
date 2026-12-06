use super::*;

fn base_input<'a>(allowlist: &'a [&'a str], requested: &'a [&'a str]) -> McpAllowlistInput<'a> {
    McpAllowlistInput {
        surface: MCP_ALLOWLIST_SURFACE_CHAT_NONSTREAM,
        trusted_tenant_id: Some("tenant-a"),
        trusted_integration_key_id: Some("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"),
        trusted_user_id: None,
        client_supplied_tenant_id: None,
        client_supplied_user_id: None,
        client_supplied_allowlist_authority: None,
        allowlist_entries: allowlist,
        requested_capabilities: requested,
    }
}

fn assert_deny(decision: McpAllowlistDecision, class: McpAllowlistDenyClass, code: &str) {
    match decision {
        McpAllowlistDecision::Deny(deny) => {
            assert_eq!(deny.class, class);
            assert_eq!(deny.safe_code, code);
            if matches!(class, McpAllowlistDenyClass::StoreUnavailable) {
                assert_eq!(deny.request_log_outcome, "gateway_error");
                assert_eq!(deny.request_log_error_class, "internal");
            } else {
                assert_eq!(deny.request_log_outcome, "client_error");
                assert_eq!(deny.request_log_error_class, "validation");
            }
        }
        other => panic!("expected Deny({class:?}), got {other:?}"),
    }
}

#[test]
fn there_is_no_disabled_state_in_the_decision_surface() {
    let source = include_str!("mcp_allowlists.rs");
    let production = source
        .split("#[cfg(test)]")
        .next()
        .expect("production module precedes tests");
    assert!(!production.contains("Disabled"));
    assert!(!production.contains("mcp_allowlist_runtime_enabled_from"));
    assert!(!production.contains("GATEWAY_MCP_ALLOWLISTS_ENABLED"));
}

#[test]
fn allows_normalised_capabilities_on_allowlist() {
    let allowlist = ["Search", "docs.read"];
    let requested = [" search ", "DOCS.READ"];
    match decide_mcp_allowlist(&base_input(&allowlist, &requested)) {
        McpAllowlistDecision::Allow {
            allowed_capabilities,
        } => {
            assert_eq!(
                allowed_capabilities,
                vec!["search".to_string(), "docs.read".to_string()]
            );
        }
        other => panic!("expected Allow, got {other:?}"),
    }
}

#[test]
fn empty_request_allows_even_with_empty_allowlist() {
    let allowlist: [&str; 0] = [];
    let requested: [&str; 0] = [];
    assert_eq!(
        decide_mcp_allowlist(&base_input(&allowlist, &requested)),
        McpAllowlistDecision::Allow {
            allowed_capabilities: Vec::new()
        }
    );
}

#[test]
fn empty_allowlist_denies_requested_capabilities() {
    let allowlist: [&str; 0] = [];
    let requested = ["search"];
    assert_deny(
        decide_mcp_allowlist(&base_input(&allowlist, &requested)),
        McpAllowlistDenyClass::EmptyAllowlist,
        "mcp_allowlist_empty",
    );
}

#[test]
fn unknown_and_malformed_capabilities_are_denied_safely() {
    let allowlist = ["search"];
    let unknown = ["browser"];
    let decision = decide_mcp_allowlist(&base_input(&allowlist, &unknown));
    assert_deny(
        decision.clone(),
        McpAllowlistDenyClass::UnknownCapability,
        "mcp_allowlist_unknown_capability",
    );
    let summary = decision_loggable_summary(&decision);
    assert!(summary.contains("capability_ref=browser"));
    assert!(!summary.contains("args"));
    assert!(!summary.contains("{"));

    let malformed = ["bad capability!", "../escape", ""];
    for raw in malformed {
        let requested = [raw];
        let decision = decide_mcp_allowlist(&base_input(&allowlist, &requested));
        assert_deny(
            decision.clone(),
            McpAllowlistDenyClass::MalformedCapability,
            "mcp_allowlist_malformed_capability",
        );
        let summary = decision_loggable_summary(&decision);
        if !raw.is_empty() {
            assert!(!summary.contains(raw));
        }
        assert!(!format!("{decision:?}").contains("bad capability"));
        assert!(!summary.contains("capability_ref=bad"));
    }
}

#[test]
fn client_authority_and_missing_tenant_are_rejected() {
    let allowlist = ["search"];
    let requested = ["search"];
    let mut missing = base_input(&allowlist, &requested);
    missing.trusted_tenant_id = None;
    assert_deny(
        decide_mcp_allowlist(&missing),
        McpAllowlistDenyClass::MissingTrustedTenant,
        "mcp_allowlist_missing_tenant",
    );

    let mut missing_key = base_input(&allowlist, &requested);
    missing_key.trusted_integration_key_id = None;
    assert_deny(
        decide_mcp_allowlist(&missing_key),
        McpAllowlistDenyClass::MissingIntegrationKey,
        "mcp_allowlist_missing_integration_key",
    );

    let mut client = base_input(&allowlist, &requested);
    client.client_supplied_allowlist_authority = Some("client-allowlist-LEAK");
    let decision = decide_mcp_allowlist(&client);
    assert_deny(
        decision.clone(),
        McpAllowlistDenyClass::ClientAuthorityRejected,
        "mcp_allowlist_client_authority_rejected",
    );
    assert!(!decision_loggable_summary(&decision).contains("LEAK"));
    assert!(!format!("{decision:?}").contains("LEAK"));
}

#[test]
fn extract_tool_capability_names_uses_names_only() {
    let tools = vec![
        crate::providers::ToolDefinition {
            r#type: "function".into(),
            function: crate::providers::ToolFunction {
                name: " Search.Docs ".into(),
                description: Some("secret-desc".into()),
                parameters: serde_json::json!({"type":"object","properties":{"q":{"type":"string"}}}),
            },
        },
        crate::providers::ToolDefinition {
            r#type: "function".into(),
            function: crate::providers::ToolFunction {
                name: "Search.Docs".into(),
                description: None,
                parameters: serde_json::json!({}),
            },
        },
    ];
    let names = extract_tool_capability_names(Some(&tools));
    assert_eq!(names, vec!["Search.Docs".to_string()]);
    let rendered = format!("{names:?}");
    assert!(!rendered.contains("secret-desc"));
    assert!(!rendered.contains("properties"));
    assert_eq!(extract_tool_capability_names(None), Vec::<String>::new());
    assert_eq!(
        extract_tool_capability_names(Some(&[])),
        Vec::<String>::new()
    );
}

#[test]
fn store_unavailable_deny_is_fail_closed_and_safe() {
    let decision = deny_store_unavailable();
    assert_deny(
        decision.clone(),
        McpAllowlistDenyClass::StoreUnavailable,
        "mcp_allowlist_store_unavailable",
    );
    let summary = decision_loggable_summary(&decision);
    assert!(summary.contains("gateway_error"));
    assert!(!summary.contains("igk_"));
    assert!(!summary.contains("args"));
}

#[test]
fn unsupported_surface_and_plugin_kind_are_denied() {
    let allowlist = ["search"];
    let requested = ["search"];
    let mut surface = base_input(&allowlist, &requested);
    surface.surface = "responses_nonstream";
    assert_deny(
        decide_mcp_allowlist(&surface),
        McpAllowlistDenyClass::UnsupportedSurface,
        "mcp_allowlist_unsupported_surface",
    );
}

#[test]
fn governance_defaults_to_enforce_and_cannot_be_switched_off() {
    let now = chrono::Utc::now();
    assert_eq!(
        resolve_mcp_governance_mode(None, None, now),
        Ok(McpGovernanceMode::Enforce)
    );
    assert_eq!(
        resolve_mcp_governance_mode(Some(""), None, now),
        Ok(McpGovernanceMode::Enforce)
    );
    assert_eq!(
        resolve_mcp_governance_mode(Some("Enforce"), None, now),
        Ok(McpGovernanceMode::Enforce)
    );
    for off in ["off", "false", "0", "disabled", "none"] {
        assert_eq!(
            resolve_mcp_governance_mode(Some(off), None, now),
            Err(McpGovernanceStartupError::UnknownMode),
            "{off} must not switch MCP governance off"
        );
    }
}

#[test]
fn observe_requires_an_expiry_and_the_gateway_refuses_to_start_past_it() {
    let now = chrono::DateTime::parse_from_rfc3339("2026-09-07T00:00:00Z")
        .expect("fixed now parses")
        .with_timezone(&chrono::Utc);
    assert_eq!(
        resolve_mcp_governance_mode(Some("observe"), None, now),
        Err(McpGovernanceStartupError::ObserveWindowMissing)
    );
    assert_eq!(
        resolve_mcp_governance_mode(Some("observe"), Some("soon"), now),
        Err(McpGovernanceStartupError::ObserveWindowMalformed)
    );
    assert_eq!(
        resolve_mcp_governance_mode(Some("observe"), Some("2026-09-06T23:59:59Z"), now),
        Err(McpGovernanceStartupError::ObserveWindowExpired)
    );
    assert_eq!(
        resolve_mcp_governance_mode(Some("observe"), Some("2026-09-07T00:00:00Z"), now),
        Err(McpGovernanceStartupError::ObserveWindowExpired)
    );
    assert_eq!(
        resolve_mcp_governance_mode(Some("observe"), Some("2026-09-08T00:00:00+00:00"), now),
        Ok(McpGovernanceMode::Observe)
    );
    assert!(!McpGovernanceMode::Observe.enforces());
    assert!(McpGovernanceMode::Enforce.enforces());
    for error in [
        McpGovernanceStartupError::UnknownMode,
        McpGovernanceStartupError::ObserveWindowMissing,
        McpGovernanceStartupError::ObserveWindowMalformed,
        McpGovernanceStartupError::ObserveWindowExpired,
    ] {
        assert!(!error.operator_message().is_empty());
    }
}

#[test]
fn enforcement_covers_streaming_and_responses_not_only_nonstream() {
    assert!(surface_is_supported(MCP_ALLOWLIST_SURFACE_CHAT_NONSTREAM));
    assert!(surface_is_supported(MCP_ALLOWLIST_SURFACE_CHAT_STREAM));
    assert!(surface_is_supported(MCP_ALLOWLIST_SURFACE_RESPONSES));
    assert!(surface_is_supported(MCP_ALLOWLIST_SURFACE_TOOL_EXECUTION));
    assert!(surface_is_supported(MCP_ALLOWLIST_SURFACE_MCP_INVENTORY));
    assert!(surface_is_supported(MCP_ALLOWLIST_SURFACE_MCP_CALL));
    assert!(!surface_is_supported("embeddings"));

    let allowlist = ["search"];
    let requested = ["search"];
    for surface in MCP_ALLOWLIST_SUPPORTED_SURFACES {
        let mut input = base_input(&allowlist, &requested);
        input.surface = surface;
        assert!(
            matches!(
                decide_mcp_allowlist(&input),
                McpAllowlistDecision::Allow { .. }
            ),
            "surface {surface} must be enforceable"
        );
    }
}

#[test]
fn an_oidc_user_principal_is_accepted_where_no_integration_key_exists() {
    let allowlist = ["search"];
    let requested = ["search"];
    let mut input = base_input(&allowlist, &requested);
    input.trusted_integration_key_id = None;
    input.trusted_user_id = Some("11111111-1111-4111-8111-111111111111");
    assert!(matches!(
        decide_mcp_allowlist(&input),
        McpAllowlistDecision::Allow { .. }
    ));

    let mut neither = base_input(&allowlist, &requested);
    neither.trusted_integration_key_id = None;
    neither.trusted_user_id = None;
    assert_deny(
        decide_mcp_allowlist(&neither),
        McpAllowlistDenyClass::MissingIntegrationKey,
        "mcp_allowlist_missing_integration_key",
    );
}

#[test]
fn filtering_drops_denied_capabilities_instead_of_denying_the_whole_listing() {
    let allowlist = ["github__search", "github__read_file"];
    let requested = ["github__search", "github__delete_repo", "github__read_file"];
    let input = base_input(&allowlist, &requested);
    match filter_mcp_capabilities(&input) {
        McpFilterOutcome::Filtered(filtered) => {
            assert_eq!(
                filtered.allowed,
                vec![
                    "github__search".to_string(),
                    "github__read_file".to_string()
                ]
            );
            assert_eq!(
                filtered.denied,
                vec![(
                    "github__delete_repo".to_string(),
                    McpAllowlistDenyClass::UnknownCapability
                )]
            );
        }
        other => panic!("expected Filtered, got {other:?}"),
    }
}

#[test]
fn filtering_fails_closed_when_the_allowlist_is_empty_or_preconditions_fail() {
    let empty: [&str; 0] = [];
    let requested = ["github__search"];
    let input = base_input(&empty, &requested);
    match filter_mcp_capabilities(&input) {
        McpFilterOutcome::Filtered(filtered) => {
            assert!(filtered.allowed.is_empty());
            assert_eq!(
                filtered.denied,
                vec![(
                    "github__search".to_string(),
                    McpAllowlistDenyClass::EmptyAllowlist
                )]
            );
        }
        other => panic!("expected Filtered, got {other:?}"),
    }

    let allowlist = ["github__search"];
    let mut no_tenant = base_input(&allowlist, &requested);
    no_tenant.trusted_tenant_id = None;
    match filter_mcp_capabilities(&no_tenant) {
        McpFilterOutcome::Deny(deny) => {
            assert_eq!(deny.class, McpAllowlistDenyClass::MissingTrustedTenant);
        }
        other => panic!("expected Deny, got {other:?}"),
    }
}

#[test]
fn filtering_never_echoes_a_malformed_capability_name() {
    let allowlist = ["github__search"];
    let requested = ["github__search", "not a capability!"];
    let input = base_input(&allowlist, &requested);
    let outcome = filter_mcp_capabilities(&input);
    let rendered = format!("{outcome:?}");
    assert!(!rendered.contains("not a capability"));
    match outcome {
        McpFilterOutcome::Filtered(filtered) => {
            assert_eq!(filtered.allowed, vec!["github__search".to_string()]);
            assert_eq!(
                filtered.denied,
                vec![(String::new(), McpAllowlistDenyClass::MalformedCapability)]
            );
        }
        other => panic!("expected Filtered, got {other:?}"),
    }
}

#[test]
fn console_length_wire_names_are_not_rejected_as_malformed() {
    let slug = "a".repeat(64);
    let tool = "b".repeat(96);
    let wire = gateway_core::mcp::mcp_policy_wire_name(&slug, &tool);
    assert!(wire.len() > 128);
    assert!(normalize_mcp_capability_name(&wire).is_ok());
}

#[test]
fn every_deny_class_has_a_safe_code_and_message() {
    for class in [
        McpAllowlistDenyClass::UnsupportedSurface,
        McpAllowlistDenyClass::MissingTrustedTenant,
        McpAllowlistDenyClass::MissingIntegrationKey,
        McpAllowlistDenyClass::ClientAuthorityRejected,
        McpAllowlistDenyClass::MalformedCapability,
        McpAllowlistDenyClass::EmptyAllowlist,
        McpAllowlistDenyClass::UnknownCapability,
        McpAllowlistDenyClass::StoreUnavailable,
        McpAllowlistDenyClass::PrincipalNotActive,
        McpAllowlistDenyClass::DefinitionDrift,
        McpAllowlistDenyClass::UnmappedServer,
    ] {
        let deny = safe_deny_for_class(class, None);
        assert!(deny.safe_code.starts_with("mcp_allowlist_"));
        assert!(!deny.safe_message.is_empty());
    }
}

#[test]
fn normalisation_is_deterministic_and_bounded() {
    assert_eq!(
        normalize_mcp_capability_name(" Docs.Read ").unwrap(),
        "docs.read"
    );
    assert_eq!(
        normalize_mcp_capability_name("server:tool_1").unwrap(),
        "server:tool_1"
    );
    assert!(normalize_mcp_capability_name("").is_err());
    assert!(normalize_mcp_capability_name(&"a".repeat(MCP_ALLOWLIST_CAPABILITY_MAX_LEN)).is_ok());
    assert!(
        normalize_mcp_capability_name(&"a".repeat(MCP_ALLOWLIST_CAPABILITY_MAX_LEN + 1)).is_err()
    );
    assert!(normalize_mcp_capability_name("has space").is_err());
    assert!(normalize_mcp_capability_name("../x").is_err());
}

#[test]
fn no_leak_in_safe_deny_and_loggable_output() {
    for class in [
        McpAllowlistDenyClass::UnknownCapability,
        McpAllowlistDenyClass::MalformedCapability,
        McpAllowlistDenyClass::EmptyAllowlist,
        McpAllowlistDenyClass::ClientAuthorityRejected,
        McpAllowlistDenyClass::MissingIntegrationKey,
        McpAllowlistDenyClass::StoreUnavailable,
    ] {
        let deny = safe_deny_for_class(class, None);
        assert!(!deny.safe_message.contains("args"));
        assert!(!deny.safe_message.contains("result"));
        assert!(!deny.safe_message.contains("prompt"));
        assert!(!deny.safe_message.contains("igk_"));
        assert!(!deny.safe_code.contains("sk-"));
    }
}

#[test]
fn helper_source_keeps_decision_pure_without_storage_side_effects() {
    let source = include_str!("mcp_allowlists.rs");
    let production = source
        .split("#[cfg(test)]")
        .next()
        .expect("production module precedes tests");
    assert!(!production.contains("redis"));
    assert!(!production.contains("sql"));
    assert!(!production.contains("INSERT "));
    assert!(!production.contains("enqueue_"));
    assert!(!production.contains("AdminClient"));
    assert!(!production.contains("provider.dispatch"));
    assert!(!production.contains("call_tool"));
    assert!(production.contains("mcp-allowlist-v1"));
}

#[test]
fn duplicate_requested_capabilities_collapse_on_allow() {
    let allowlist = ["search", "docs.read"];
    let requested = ["search", "SEARCH", "docs.read"];
    match decide_mcp_allowlist(&base_input(&allowlist, &requested)) {
        McpAllowlistDecision::Allow {
            allowed_capabilities,
        } => {
            assert_eq!(
                allowed_capabilities,
                vec!["search".to_string(), "docs.read".to_string()]
            );
        }
        other => panic!("expected Allow, got {other:?}"),
    }
}

#[test]
fn allow_decision_and_safe_messages_never_embed_payload_shapes() {
    let allowlist = ["search"];
    let requested = ["search"];
    let decision = decide_mcp_allowlist(&base_input(&allowlist, &requested));
    let rendered = format!("{decision:?}");
    assert!(!rendered.contains("arguments"));
    assert!(!rendered.contains("tool_result"));
    assert!(!rendered.contains("prompt"));
    assert!(!decision_loggable_summary(&decision).contains("igk_"));
    for class in [
        McpAllowlistDenyClass::EmptyAllowlist,
        McpAllowlistDenyClass::UnknownCapability,
        McpAllowlistDenyClass::StoreUnavailable,
    ] {
        let deny = safe_deny_for_class(class, Some("search".into()));
        assert!(!deny.safe_message.contains("search"));
        assert!(!deny.safe_code.contains("search"));
    }
}

#[test]
fn chat_route_wires_runtime_enforcement_across_surfaces() {
    let chat_mod = super::super::chat_source_tests::CHAT_ROUTE_SOURCE;
    let responses = include_str!("../responses.rs");
    let embeddings = include_str!("../embeddings.rs");
    assert!(chat_mod.contains("enforce_mcp_tool_allowlist("));
    assert!(chat_mod.contains("decide_mcp_allowlist"));
    assert!(chat_mod.contains("fetch_mcp_tool_allowlist"));
    assert!(chat_mod.contains("mcp_governance_mode_from_env"));
    assert!(chat_mod.contains("!wire_opts.stream"));
    assert!(chat_mod.contains("enqueue_pre_dispatch_deny_request_log"));
    assert!(chat_mod.contains("deny.safe_code"));
    let enforce_region = chat_mod
        .split("async fn enforce_mcp_tool_allowlist(")
        .nth(1)
        .and_then(|rest| rest.split("fn deny_mcp_allowlist_decision").next())
        .expect("enforce function region");
    assert!(!enforce_region.contains("tool_args"));
    assert!(!enforce_region.contains("tool_results"));
    assert!(!responses.contains("decide_mcp_allowlist"));
    assert!(!embeddings.contains("decide_mcp_allowlist"));
    assert!(!chat_mod.contains("provider-wide"));
}

#[test]
fn a_client_request_naming_servers_wins_over_the_key_default() {
    let requested = vec![String::from("context7")];
    let defaults = vec![String::from("github")];
    assert_eq!(
        effective_mcp_server_names(&requested, &defaults),
        vec![String::from("context7")]
    );
}

#[test]
fn a_key_default_activates_servers_for_a_client_that_names_none() {
    let defaults = vec![String::from("github"), String::from("context7")];
    assert_eq!(effective_mcp_server_names(&[], &defaults), defaults);
}

#[test]
fn no_request_and_no_key_default_activates_nothing() {
    assert!(effective_mcp_server_names(&[], &[]).is_empty());
}

#[test]
fn client_declared_tools_are_exempt_only_when_the_key_opted_in() {
    assert!(client_declared_tools_are_exempt(false, true));
    assert!(!client_declared_tools_are_exempt(false, false));
}

#[test]
fn gateway_authored_tools_are_never_exempt_even_with_the_opt_in() {
    assert!(!client_declared_tools_are_exempt(true, true));
    assert!(!client_declared_tools_are_exempt(true, false));
}

#[test]
fn a_client_declared_tool_off_the_key_allowlist_is_a_coded_403_not_an_opaque_400() {
    for class in [
        McpAllowlistDenyClass::EmptyAllowlist,
        McpAllowlistDenyClass::UnknownCapability,
    ] {
        let refusal = tool_allowlist_refusal(&safe_deny_for_class(class, Some("search".into())));
        assert_eq!(
            refusal.status(),
            axum::http::StatusCode::FORBIDDEN,
            "{class:?}"
        );
        assert_eq!(
            refusal.ellmgate_error_code(),
            Some(crate::error::TOOL_NOT_ALLOWED_CODE),
            "{class:?}"
        );
        assert_eq!(
            refusal.client_message(),
            crate::error::TOOL_NOT_ALLOWED_MESSAGE
        );
        assert!(!refusal.client_message().contains("allowlist"));
        assert!(!refusal.client_message().contains("search"));
    }
}

#[test]
fn an_unreadable_allowlist_is_still_a_console_outage_and_a_malformed_name_still_invalid() {
    assert!(matches!(
        tool_allowlist_refusal(&safe_deny_for_class(
            McpAllowlistDenyClass::StoreUnavailable,
            None
        )),
        crate::error::GatewayError::AdminConsoleUnavailable
    ));
    assert_eq!(
        tool_allowlist_refusal(&safe_deny_for_class(
            McpAllowlistDenyClass::MalformedCapability,
            None
        ))
        .status(),
        axum::http::StatusCode::BAD_REQUEST
    );
}
