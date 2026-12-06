#[cfg(test)]
mod tests {
    use super::super::ce_guardrails;
    use super::super::chat_source_tests::CHAT_ROUTE_SOURCE as CHAT_SOURCE;
    use super::super::exact_cache;
    use super::super::mcp_allowlists;
    use std::time::Instant;

    #[test]
    fn route_order_mcp_and_ce_precedes_nonstream_failover_exact_cache_unwired() {
        let chat_mod = CHAT_SOURCE;
        let openai_nonstream = chat_mod
            .split("if wire_mode == WireMode::OpenAi && !wire_opts.stream {")
            .nth(1)
            .expect("openai nonstream enforce block");
        let mcp_pos = openai_nonstream
            .find("enforce_mcp_tool_allowlist(")
            .expect("mcp enforce");
        let ce_pos = openai_nonstream
            .find("enforce_ce_guardrail_chat_nonstream")
            .expect("ce enforce");
        assert!(mcp_pos < ce_pos);
        assert!(!openai_nonstream.contains("decide_exact_cache("));
        assert!(!openai_nonstream.contains("exact_cache::decide_exact_cache"));

        let mcp_abs = chat_mod
            .find("enforce_mcp_tool_allowlist(")
            .expect("mcp call");
        let ce_abs = chat_mod
            .find("enforce_ce_guardrail_chat_nonstream(&stream_params)")
            .expect("ce call");
        let failover_abs = chat_mod
            .find("failover::decide_openai_nonstream_failover(")
            .expect("failover decide");
        assert!(mcp_abs < ce_abs);
        assert!(ce_abs < failover_abs);
        assert!(!chat_mod.contains("decide_exact_cache("));
        assert!(!chat_mod.contains("enforce_budget_request_count_chat_nonstream"));
        assert!(!chat_mod.contains("deny_budget_request_count_decision"));
        assert!(!chat_mod.contains("GATEWAY_BUDGETS_ENABLED"));
    }

    #[test]
    fn route_order_denials_return_before_failover_and_map_to_safe_classes() {
        let chat_mod = CHAT_SOURCE;
        let mcp_fn = chat_mod
            .split("async fn enforce_mcp_tool_allowlist")
            .nth(1)
            .expect("mcp fn")
            .split("fn enforce_ce_guardrail_chat_nonstream")
            .next()
            .expect("mcp body");
        assert!(mcp_fn.contains("deny_mcp_allowlist_decision") || mcp_fn.contains("Deny(deny)"));
        assert!(!mcp_fn.contains("decide_openai_nonstream_failover"));

        let ce_fn = chat_mod
            .split("fn enforce_ce_guardrail_chat_nonstream")
            .nth(1)
            .expect("ce fn")
            .split("fn deny_ce_guardrail_decision")
            .next()
            .expect("ce body");
        assert!(ce_fn.contains("decide_ce_guardrail"));
        assert!(!ce_fn.contains("decide_openai_nonstream_failover"));

        let mcp_deny = mcp_allowlists::safe_deny_for_class(
            mcp_allowlists::McpAllowlistDenyClass::UnknownCapability,
            None,
        );
        assert_eq!(mcp_deny.request_log_outcome, "client_error");
        assert!(!mcp_deny.safe_code.contains("prompt"));

        let secret_fragment = ["prefix sk-REDACTEDVALUE suffix"];
        let ce_decision = ce_guardrails::decide_ce_guardrail(&ce_guardrails::CeGuardrailInput {
            enabled: true,
            surface: ce_guardrails::CE_GUARDRAIL_SURFACE_CHAT_NONSTREAM,
            stream: false,
            trusted_tenant_id: Some("11111111-1111-4111-8111-111111111111"),
            client_supplied_tenant_id: None,
            client_supplied_user_id: None,
            client_supplied_model_authority: None,
            has_unsupported_high_risk_feature: false,
            haystack_fragments: &secret_fragment,
        });
        match ce_decision {
            ce_guardrails::CeGuardrailDecision::Deny(deny) => {
                assert_eq!(deny.safe_code, "ce_guardrail_secret_like_pattern");
                assert!(!deny.safe_message.contains("sk-REDACTEDVALUE"));
            }
            other => panic!("expected CE deny, got {other:?}"),
        }
    }

    #[test]
    fn runtime_budget_reserves_before_dispatch_and_settles_streams_and_embeddings() {
        let responses = include_str!("../responses.rs");
        let embeddings = include_str!("../embeddings.rs");
        let chat_mod = CHAT_SOURCE;
        let streaming = super::super::streaming::STREAMING_SOURCE;

        assert!(responses.contains("enforce_mcp_tool_allowlist"));
        assert!(responses.contains("MCP_ALLOWLIST_SURFACE_RESPONSES"));
        assert!(chat_mod.contains("MCP_ALLOWLIST_SURFACE_CHAT_STREAM"));
        assert!(chat_mod.contains("MCP_ALLOWLIST_SURFACE_CHAT_NONSTREAM"));

        assert!(chat_mod.contains("start_buffered_stream(stream_params).await"));
        assert!(chat_mod.contains("start_stream(stream_params, Some(permit))"));
        assert!(!responses.contains("enforce_budget_request_count_chat_nonstream"));
        assert!(!responses.contains("enforce_ce_guardrail_chat_nonstream"));
        assert!(!embeddings.contains("enforce_budget_request_count_chat_nonstream"));
        assert!(!embeddings.contains("enforce_mcp_tool_allowlist"));
        assert!(!embeddings.contains("enforce_ce_guardrail_chat_nonstream"));
        assert!(!responses.contains("decide_exact_cache("));
        assert!(!embeddings.contains("decide_exact_cache("));

        let streaming_dispatches = [
            streaming
                .split("pub(crate) async fn start_stream(")
                .nth(1)
                .expect("streaming start function")
                .split("pub(crate) async fn start_buffered_stream(")
                .next()
                .expect("streaming start body"),
            streaming
                .split("pub(crate) async fn start_buffered_stream(")
                .nth(1)
                .expect("buffered start function")
                .split("async fn stream_and_persist(")
                .next()
                .expect("buffered start body"),
        ];
        for dispatch in streaming_dispatches {
            let reserve = dispatch
                .find("crate::integration_budget::reserve(")
                .expect("budget reservation");
            let provider = dispatch
                .find("stream_open::open_metered(")
                .expect("provider dispatch");
            assert!(reserve < provider);
        }
        let metered = include_str!("stream_open.rs")
            .split("pub(super) async fn open_metered(")
            .nth(1)
            .expect("metered open");
        let provisional = metered
            .find("crate::provisional_meter::open(")
            .expect("provisional usage before the provider call");
        let provider = metered
            .find("open_chat_stream_tracked(")
            .expect("provider call");
        assert!(provisional < provider);
        assert!(metered.contains("crate::provisional_usage::resolve_unopened("));

        let settlement = streaming
            .split("async fn stream_and_persist(")
            .nth(1)
            .expect("stream settlement function");
        assert!(settlement.contains("stream_accounting::commit_usage("));
        assert!(include_str!("stream_accounting.rs").contains("finish_provisional("));

        let embedding_reserve = embeddings
            .find("crate::integration_budget::reserve(")
            .expect("embedding reservation");
        let embedding_dispatch = embeddings
            .find("provider.embeddings(&cred, embed_req).await")
            .expect("embedding provider dispatch");
        assert!(embedding_reserve < embedding_dispatch);
        let embedding_provisional = embeddings
            .find("crate::provisional_meter::open(")
            .expect("embedding provisional usage");
        assert!(embedding_reserve < embedding_provisional);
        assert!(embedding_provisional < embedding_dispatch);
        assert!(embeddings.contains("gateway_core::provisional_usage::finish_provisional("));
        assert!(embeddings.contains("idempotency_key: Some(provisional.key.clone()),"));
        assert!(embeddings.contains("crate::provisional_meter::resolve_unopened("));
    }

    #[test]
    fn reservation_is_the_only_budget_enforcement_path() {
        let manifest = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        assert!(
            !manifest
                .join("src/routes/chat/budget_request_count.rs")
                .exists()
        );
        let core_admin = include_str!("../../../crates/core/src/admin/client.rs");
        let http_admin = crate::admin::HTTP_ADMIN_SOURCE;
        let chat_mod = CHAT_SOURCE;
        for source in [core_admin, http_admin, chat_mod] {
            assert!(!source.contains("evaluate_budget_request_count"));
            assert!(!source.contains("BudgetRequestCountDecision"));
            assert!(!source.contains("budget-request-count-decision"));
            assert!(!source.contains("mod budget_request_count"));
            assert!(!source.contains("GATEWAY_BUDGETS_ENABLED"));
        }
        assert!(core_admin.contains("async fn reserve_integration_budget("));
        assert!(core_admin.contains("async fn settle_integration_budget("));
        assert!(http_admin.contains("/budget-reservations"));
        assert!(http_admin.contains("/budget-settlements"));
    }

    #[test]
    fn listing_and_execution_are_both_wired_to_the_single_resolver() {
        let prepare = [
            include_str!("prepare.rs"),
            include_str!("prepare_mcp_access.rs"),
        ]
        .concat();
        let agent_tools = include_str!("../../agent_tools.rs");
        let mcp = include_str!("../../mcp.rs");

        assert!(prepare.contains("fetch_mcp_access"));
        assert!(prepare.contains("decide_mcp_listing"));
        assert!(prepare.contains("retain_allowed"));
        assert!(prepare.contains("registry.apply_persona_permissions(permission)"));
        assert!(prepare.contains("GatewayError::AdminConsoleUnavailable"));

        assert!(agent_tools.contains("registry.call_tool"));
        assert!(mcp.contains("fn authorise_call"));
        let call_tool = mcp
            .split("pub async fn call_tool(")
            .nth(1)
            .expect("registry call_tool");
        assert!(call_tool.contains("self.authorise_call(wire_name)?"));

        let listing = mcp
            .split("fn allowed_tools(")
            .nth(1)
            .expect("listing filter");
        assert!(listing.contains("McpAllowVerdict::Allowed"));
        assert!(mcp.contains("McpAllowVerdict"));
    }

    #[test]
    fn the_gateway_never_re_derives_the_console_policy_decision() {
        let mcp = include_str!("../../mcp.rs");
        let prepare = [
            include_str!("prepare.rs"),
            include_str!("prepare_mcp_access.rs"),
        ]
        .concat();
        assert!(!mcp.contains("mcpServerGrant"));
        assert!(!mcp.contains("mcp_server_grant"));
        assert!(!mcp.contains("effect == \"allow\""));
        assert!(!prepare.contains("principal_specificity"));
        assert!(prepare.contains("from_decision"));
    }

    #[test]
    fn mcp_auth_failure_is_a_transport_level_403_not_a_tool_result() {
        use ellmgate_gateway::error::GatewayError;
        use ellmgate_gateway::mcp::McpToolError;

        let auth = McpToolError::AuthRequired;
        assert!(auth.is_transport_level());
        let mapped = auth
            .to_gateway_error()
            .expect("auth maps to transport error");
        assert_eq!(mapped.status(), axum::http::StatusCode::FORBIDDEN);
        assert!(matches!(mapped, GatewayError::McpAuthorizationRequired));
        assert_eq!(
            mapped.ellmgate_error_code(),
            Some("mcp_authorization_required")
        );

        let denied = McpToolError::Denied
            .to_gateway_error()
            .expect("denied maps to transport error");
        assert_eq!(denied.status(), axum::http::StatusCode::FORBIDDEN);
        assert_eq!(denied.ellmgate_error_code(), Some("mcp_tool_denied"));

        let drifted = McpToolError::DriftBlocked
            .to_gateway_error()
            .expect("drift maps to transport error");
        assert_eq!(drifted.status(), axum::http::StatusCode::FORBIDDEN);
        assert_eq!(drifted.ellmgate_error_code(), Some("mcp_definition_drift"));

        assert!(McpToolError::Unavailable.to_gateway_error().is_none());
        assert!(
            McpToolError::Failed("upstream".into())
                .to_gateway_error()
                .is_none()
        );

        let streaming = super::super::streaming::STREAMING_SOURCE;
        assert!(streaming.contains("mcp_transport_failure"));
        assert!(streaming.contains("return Err(transport);"));
        let loop_body = streaming
            .split("async fn run_agentic_loop")
            .nth(1)
            .expect("agentic loop");
        let batch_pos = loop_body
            .find("execute_agentic_tool_batch")
            .expect("batch call");
        let raise_pos = loop_body
            .find("return Err(transport);")
            .expect("transport raise");
        let history_pos = loop_body
            .find("role: MessageRole::Tool")
            .expect("tool result push");
        assert!(batch_pos < raise_pos);
        assert!(
            raise_pos < history_pos,
            "a transport failure must abort before it becomes a tool result"
        );
    }

    #[test]
    fn the_ingest_boundary_uses_the_correctly_rounded_number_parser() {
        let mcp = [
            include_str!("../../mcp.rs"),
            include_str!("../../mcp/json_rpc.rs"),
            include_str!("../../mcp/transport.rs"),
        ]
        .concat();
        assert!(mcp.contains("parse_mcp_ingest_json"));
        assert!(!mcp.contains("serde_json::from_str(text)"));
        assert!(!mcp.contains("serde_json::from_str(data)"));
        assert!(!mcp.contains("arbitrary_precision"));
        let cargo = include_str!("../../../Cargo.toml");
        assert!(!cargo.contains("arbitrary_precision"));
        assert!(mcp.contains("mcp_tool_definition_hash"));
        assert!(mcp.contains("MCP_PROTOCOL_VERSION: &str = MCP_PROTOCOL_VERSION_2025_11_25"));
        let protocol = include_str!("../../mcp_protocol.rs");
        assert!(protocol.contains("MCP_PROTOCOL_VERSION_2025_11_25: &str = \"2025-11-25\""));
        assert!(protocol.contains("MCP_PROTOCOL_VERSION_2026_07_28: &str = \"2026-07-28\""));
        assert!(!protocol.contains("\"2024-11-05\""));
        assert_eq!(
            crate::mcp_protocol::SUPPORTED_MCP_PROTOCOL_VERSIONS,
            ["2026-07-28", "2025-11-25"]
        );
    }

    #[test]
    fn ce_guardrail_flag_defaults_off() {
        assert!(!ce_guardrails::ce_guardrail_runtime_enabled_from(None));
        assert!(!ce_guardrails::ce_guardrail_runtime_enabled_from(Some("0")));
    }

    #[test]
    fn mcp_governance_has_no_off_posture_and_defaults_to_enforce() {
        let now = chrono::Utc::now();
        assert_eq!(
            mcp_allowlists::resolve_mcp_governance_mode(None, None, now),
            Ok(mcp_allowlists::McpGovernanceMode::Enforce)
        );
        assert_eq!(
            mcp_allowlists::resolve_mcp_governance_mode(Some("off"), None, now),
            Err(mcp_allowlists::McpGovernanceStartupError::UnknownMode)
        );
        assert_eq!(
            mcp_allowlists::resolve_mcp_governance_mode(Some("observe"), None, now),
            Err(mcp_allowlists::McpGovernanceStartupError::ObserveWindowMissing)
        );
        let chat_mod = CHAT_SOURCE;
        let prepare = include_str!("prepare.rs");
        assert!(!chat_mod.contains("GATEWAY_MCP_ALLOWLISTS_ENABLED"));
        assert!(!prepare.contains("GATEWAY_MCP_ALLOWLISTS_ENABLED"));
        assert!(include_str!("../../server.rs").contains("ensure_mcp_governance_startup"));
    }

    #[test]
    fn exact_cache_flag_defaults_off() {
        assert!(!exact_cache::exact_cache_runtime_enabled_from(None));
        assert!(!exact_cache::exact_cache_runtime_enabled_from(Some("no")));
    }

    #[test]
    fn deny_paths_use_safe_codes_without_payload_echo() {
        let ce_decision = ce_guardrails::decide_ce_guardrail(&ce_guardrails::CeGuardrailInput {
            enabled: true,
            surface: ce_guardrails::CE_GUARDRAIL_SURFACE_CHAT_NONSTREAM,
            stream: false,
            trusted_tenant_id: Some("tenant-proof"),
            client_supplied_tenant_id: None,
            client_supplied_user_id: None,
            client_supplied_model_authority: None,
            has_unsupported_high_risk_feature: false,
            haystack_fragments: &["sk-proj-FAKEPROOFTOKENONLY000000000000000000"],
        });
        match ce_decision {
            ce_guardrails::CeGuardrailDecision::Deny(deny) => {
                assert!(!deny.safe_message.contains("sk-proj-FAKEPROOF"));
                assert!(!deny.safe_message.contains("FAKEPROOFTOKENONLY"));
                assert_eq!(deny.request_log_outcome, "client_error");
            }
            other => panic!("expected deny, got {other:?}"),
        }
    }

    #[test]
    fn allow_path_helpers_return_allow_or_disabled_without_provider_side_effects() {
        let disabled = ce_guardrails::decide_ce_guardrail(&ce_guardrails::CeGuardrailInput {
            enabled: false,
            surface: ce_guardrails::CE_GUARDRAIL_SURFACE_CHAT_NONSTREAM,
            stream: false,
            trusted_tenant_id: Some("tenant-proof"),
            client_supplied_tenant_id: None,
            client_supplied_user_id: None,
            client_supplied_model_authority: None,
            has_unsupported_high_risk_feature: false,
            haystack_fragments: &["hello world"],
        });
        assert_eq!(disabled, ce_guardrails::CeGuardrailDecision::Disabled);

        let allow = ce_guardrails::decide_ce_guardrail(&ce_guardrails::CeGuardrailInput {
            enabled: true,
            surface: ce_guardrails::CE_GUARDRAIL_SURFACE_CHAT_NONSTREAM,
            stream: false,
            trusted_tenant_id: Some("tenant-proof"),
            client_supplied_tenant_id: None,
            client_supplied_user_id: None,
            client_supplied_model_authority: None,
            has_unsupported_high_risk_feature: false,
            haystack_fragments: &["hello world"],
        });
        assert_eq!(allow, ce_guardrails::CeGuardrailDecision::Allow);
    }

    #[test]
    fn exact_cache_helper_only_storage_gate_blocks_runtime_decision() {
        let source = include_str!("exact_cache.rs");
        assert!(source.contains("decide_exact_cache_with_storage_gate"));
        assert!(source.contains("EXACT_CACHE_STORAGE_BLOCKER"));
        assert!(exact_cache::EXACT_CACHE_STORAGE_BLOCKER.contains("raw response bodies"));
        let chat_mod = CHAT_SOURCE;
        assert!(chat_mod.contains("mod exact_cache;"));
        assert!(!chat_mod.contains("decide_exact_cache("));
    }

    #[test]
    fn the_community_build_path_installs_no_content_scanner() {
        let content_dlp = include_str!("../../content_dlp.rs");
        assert!(content_dlp.contains("build_content_scanner"));
        assert!(crate::extensions::community().content_scanner.is_none());
    }

    #[test]
    fn local_helper_overhead_benchmark_fake_haystack_only() {
        const ITERATIONS: u32 = 2_000;
        let benign = ["hello world proof harness"];
        let secret_like = ["sk-proj-FAKEPROOFTOKENONLY000000000000000000"];
        let input_allow = ce_guardrails::CeGuardrailInput {
            enabled: true,
            surface: ce_guardrails::CE_GUARDRAIL_SURFACE_CHAT_NONSTREAM,
            stream: false,
            trusted_tenant_id: Some("tenant-proof"),
            client_supplied_tenant_id: None,
            client_supplied_user_id: None,
            client_supplied_model_authority: None,
            has_unsupported_high_risk_feature: false,
            haystack_fragments: &benign,
        };
        let input_deny = ce_guardrails::CeGuardrailInput {
            enabled: true,
            surface: ce_guardrails::CE_GUARDRAIL_SURFACE_CHAT_NONSTREAM,
            stream: false,
            trusted_tenant_id: Some("tenant-proof"),
            client_supplied_tenant_id: None,
            client_supplied_user_id: None,
            client_supplied_model_authority: None,
            has_unsupported_high_risk_feature: false,
            haystack_fragments: &secret_like,
        };

        let started_allow = Instant::now();
        for _ in 0..ITERATIONS {
            let decision = ce_guardrails::decide_ce_guardrail(&input_allow);
            assert_eq!(decision, ce_guardrails::CeGuardrailDecision::Allow);
        }
        let allow_elapsed = started_allow.elapsed();

        let started_deny = Instant::now();
        for _ in 0..ITERATIONS {
            assert!(matches!(
                ce_guardrails::decide_ce_guardrail(&input_deny),
                ce_guardrails::CeGuardrailDecision::Deny(_)
            ));
        }
        let deny_elapsed = started_deny.elapsed();

        assert!(allow_elapsed.as_nanos() > 0);
        assert!(deny_elapsed.as_nanos() > 0);
        assert!(
            allow_elapsed.as_secs() < 5,
            "local helper allow path unexpectedly slow: {allow_elapsed:?}"
        );
        assert!(
            deny_elapsed.as_secs() < 5,
            "local helper deny path unexpectedly slow: {deny_elapsed:?}"
        );
    }

    #[test]
    fn local_guardrail_helper_loop_stays_fast() {
        const ITERATIONS: u32 = 500;
        let started = Instant::now();
        let benign = ["local guardrail check"];
        let secret_like = ["sk-proj-FAKESOAKTOKENONLY0000000000000000000"];
        let allow_input = ce_guardrails::CeGuardrailInput {
            enabled: true,
            surface: ce_guardrails::CE_GUARDRAIL_SURFACE_CHAT_NONSTREAM,
            stream: false,
            trusted_tenant_id: Some("tenant-soak"),
            client_supplied_tenant_id: None,
            client_supplied_user_id: None,
            client_supplied_model_authority: None,
            has_unsupported_high_risk_feature: false,
            haystack_fragments: &benign,
        };
        let deny_input = ce_guardrails::CeGuardrailInput {
            enabled: true,
            surface: ce_guardrails::CE_GUARDRAIL_SURFACE_CHAT_NONSTREAM,
            stream: false,
            trusted_tenant_id: Some("tenant-soak"),
            client_supplied_tenant_id: None,
            client_supplied_user_id: None,
            client_supplied_model_authority: None,
            has_unsupported_high_risk_feature: false,
            haystack_fragments: &secret_like,
        };

        for _ in 0..ITERATIONS {
            assert_eq!(
                ce_guardrails::decide_ce_guardrail(&allow_input),
                ce_guardrails::CeGuardrailDecision::Allow
            );
            assert!(matches!(
                ce_guardrails::decide_ce_guardrail(&deny_input),
                ce_guardrails::CeGuardrailDecision::Deny(_)
            ));
            assert!(
                mcp_allowlists::resolve_mcp_governance_mode(None, None, chrono::Utc::now())
                    == Ok(mcp_allowlists::McpGovernanceMode::Enforce)
            );
            assert!(!ce_guardrails::ce_guardrail_runtime_enabled_from(None));
            assert!(!exact_cache::exact_cache_runtime_enabled_from(None));
        }

        let elapsed = started.elapsed();
        assert!(elapsed.as_nanos() > 0);
        assert!(
            elapsed.as_secs() < 5,
            "local guardrail loop unexpectedly slow: {elapsed:?}"
        );
    }

    #[test]
    fn proof_harness_source_stays_test_only_without_runtime_side_effects() {
        let this_file = include_str!("proof_harness.rs");
        assert!(this_file.contains("#[cfg(test)]"));
        let forbidden = [
            ["use ", "reqwest"].concat(),
            ["api.", "openai.com"].concat(),
            ["use ", "sqlx"].concat(),
            ["use ", "redis"].concat(),
            ["fn ", "main("].concat(),
        ];
        for needle in forbidden {
            assert!(
                !this_file.contains(&needle),
                "proof harness must stay test-only; found {needle}"
            );
        }
    }
}
