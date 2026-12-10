mod support;

use ellmgate_engine_config::security_section::DataAction;
use ellmgate_engine_config::{
    AdminContentAccess, AdvisorCheck, BootstrapBodyV2, ClientApp, LicenseBlockedReason, LogLevel,
    LoggingComponent, ManagedConfigV2, PermissionAction, SandboxMode, SessionAssuranceLevel,
    UsageLimitType, WebSearchMode, parse_bootstrap_body, parse_managed_config,
    validate_bootstrap_body, validate_managed_config,
};
use serde_json::{Value, json};

use support::{invalid_cases, read_json, valid_config};

#[test]
fn shared_fixture_validates() {
    let config = validate_managed_config(&valid_config()).expect("fixture is valid");
    assert_eq!(config.format_version, 2);
    assert_eq!(config.personas.len(), 3);
    assert_eq!(config.tool_permissions.len(), 7);
    assert!(config.extensions.section("exampleExtension").is_some());
}

#[test]
fn every_managed_section_is_typed() {
    let config = validate_managed_config(&valid_config()).expect("fixture is valid");
    let memory = config.memory.expect("memory");
    assert_eq!(memory.compaction_threshold_percent, Some(80));
    assert_eq!(memory.local_session_retention_days, None);
    assert_eq!(
        config.memory_policy.expect("memory policy").digest_tokens,
        1200
    );
    let web = config.web_search.expect("web search");
    assert_eq!(web.mode, WebSearchMode::Blocklist);
    assert!(web.threat_feed_pack.is_none());
    assert_eq!(config.usage_limits[0].limit_type, UsageLimitType::Tokens);
    let rates = config.model_pricing["anthropic/claude-sonnet-fixture"];
    assert!((rates.cache_write_per_million - 3.75).abs() < f64::EPSILON);
    let security = config.security.expect("security");
    assert!(security.allow_operational_log_export);
    assert_eq!(security.custom_patterns[0].action, DataAction::Audit);
    assert_eq!(
        config.sandbox.expect("sandbox").entries[0].spec.mode,
        SandboxMode::Workspace
    );
    assert_eq!(
        config.advisor.expect("advisor").check_categories,
        vec![AdvisorCheck::Hallucinations, AdvisorCheck::SecurityRisks]
    );
    assert_eq!(config.agents_md.expect("agents md").content, "Be concise.");
    assert_eq!(
        config
            .session_exports
            .expect("session exports")
            .admin_content_access,
        AdminContentAccess::Full
    );
    assert_eq!(
        config.network_proxy.expect("proxy").bypass,
        vec!["*.corp.example"]
    );
    assert!(config.approved_models[0].reasoning);
    assert!(!config.approved_models[1].reasoning);
    let logging = config.logging.expect("logging");
    assert_eq!(logging.level_for(LoggingComponent::Engine), LogLevel::Debug);
    assert_eq!(
        logging.level_for(LoggingComponent::Netproxy),
        LogLevel::Warn
    );
    assert_eq!(logging.level_for(LoggingComponent::Tui), LogLevel::Info);
    assert_eq!(logging.debug_until(), Some("2030-01-01T00:00:00.000Z"));
}

#[test]
fn proxy_credentials_never_print_the_password() {
    let credentials = ellmgate_engine_config::ProxyCredentials {
        username: String::from("svc"),
        password: String::from("fake-proxy-password"),
    };
    assert!(!format!("{credentials:?}").contains("fake-proxy-password"));
}

#[test]
fn shared_fixture_round_trips_without_loss() {
    let original = valid_config();
    let config: ManagedConfigV2 = validate_managed_config(&original).expect("valid");
    let written = serde_json::to_value(&config).expect("serialises");
    assert_eq!(written, original);
}

#[test]
fn parse_from_text_matches_value_validation() {
    let text =
        std::fs::read_to_string(support::crate_dir().join("fixtures/managed-config.v2.json"))
            .expect("readable");
    let from_text = parse_managed_config(&text).expect("valid");
    let from_value = validate_managed_config(&valid_config()).expect("valid");
    assert_eq!(from_text, from_value);
}

#[test]
fn malformed_json_is_an_invalid_shape() {
    let issues = parse_managed_config("{").expect_err("rejected");
    assert_eq!(issues[0].code.as_str(), "invalid_shape");
}

#[test]
fn every_invalid_case_reports_its_code_and_path() {
    let base = valid_config();
    for case in invalid_cases() {
        let issues = validate_managed_config(&case.body(&base))
            .expect_err(&format!("{} must be rejected", case.name));
        let matched = issues.iter().any(|issue| {
            issue.code.as_str() == case.code
                && case.path.as_deref().is_none_or(|path| issue.path == path)
        });
        assert!(matched, "{}: got {issues:?}", case.name);
    }
}

#[test]
fn bootstrap_fixture_carries_the_same_config() {
    let body = read_json("fixtures/bootstrap.v2.json");
    let parsed: BootstrapBodyV2 = validate_bootstrap_body(&body).expect("valid bootstrap");
    assert_eq!(
        serde_json::to_value(&parsed.config).expect("serialises"),
        valid_config()
    );
    assert_eq!(parsed.user.roles.len(), 1);
}

#[test]
fn bootstrap_tenant_is_typed() {
    let body = read_json("fixtures/bootstrap.v2.json");
    let parsed: BootstrapBodyV2 = validate_bootstrap_body(&body).expect("valid bootstrap");
    assert_eq!(parsed.tenant.config_ttl_hours, 72);
    assert_eq!(
        parsed.tenant.agent_session_assurance,
        SessionAssuranceLevel::EngineTracked
    );
    assert_eq!(serde_json::to_value(&parsed).expect("serialises"), body);
}

#[test]
fn bootstrap_tenant_refuses_unknown_and_missing_fields() {
    let base = read_json("fixtures/bootstrap.v2.json");
    let mut unknown = base.clone();
    unknown["tenant"]["slug"] = json!("fixture-org");
    let mut retired_alias = base.clone();
    retired_alias["tenant"]["entraDirectoryId"] = json!("fixture-directory");
    let mut missing_key = base.clone();
    if let Some(tenant) = missing_key["tenant"].as_object_mut() {
        tenant.remove("configSigningPublicKey");
    }
    let mut bad_assurance = base;
    bad_assurance["tenant"]["agentSessionAssurance"] = json!("trusted");
    for body in [unknown, retired_alias, missing_key, bad_assurance] {
        let issues = validate_bootstrap_body(&body).expect_err("refused");
        assert_eq!(issues[0].code.as_str(), "invalid_shape");
    }
}

#[test]
fn bootstrap_with_old_format_is_refused_at_config_path() {
    let mut body = read_json("fixtures/bootstrap.v2.json");
    body["config"]["formatVersion"] = json!(1);
    let issues = validate_bootstrap_body(&body).expect_err("refused");
    assert_eq!(issues[0].code.as_str(), "config_format_unsupported");
    assert_eq!(issues[0].path, "/config/formatVersion");
    let text = serde_json::to_string(&body).expect("serialises");
    assert!(parse_bootstrap_body(&text).is_err());
}

#[test]
fn bootstrap_without_config_is_refused() {
    let issues =
        validate_bootstrap_body(&json!({ "tenant": {}, "user": {} })).expect_err("refused");
    assert_eq!(issues[0].code.as_str(), "not_an_object");
    assert_eq!(issues[0].path, "/config");
}

#[test]
fn permission_actions_express_the_three_policy_behaviours() {
    let config = validate_managed_config(&valid_config()).expect("valid");
    let action_of = |permission: &str| {
        config
            .tool_permissions
            .iter()
            .find(|rule| rule.permission == permission)
            .map(|rule| rule.action)
    };
    assert_eq!(action_of("edit"), Some(PermissionAction::AskAllowSession));
    assert_eq!(action_of("bash"), Some(PermissionAction::Ask));
    assert!(PermissionAction::AskAllowSession.accepts_session_reply());
    assert!(PermissionAction::Ask.accepts_session_reply());
    assert!(!PermissionAction::AskEveryTime.accepts_session_reply());
    assert!(PermissionAction::AskEveryTime.prompts_user());
    assert!(PermissionAction::Ask.prompts_user());
    assert!(!PermissionAction::Deny.prompts_user());
    assert!(!PermissionAction::Allow.prompts_user());
}

#[test]
fn default_agent_per_client_falls_back() {
    let config = validate_managed_config(&valid_config()).expect("valid");
    let defaults = &config.default_agents;
    assert_eq!(defaults.for_client(ClientApp::Desktop), Some("reviewer"));
    assert_eq!(defaults.for_client(ClientApp::Tui), Some("build"));
    assert_eq!(defaults.for_client(ClientApp::Webui), Some("build"));
    assert_eq!(defaults.for_client(ClientApp::Bots), Some("helper"));
}

#[test]
fn optional_sections_may_be_absent() {
    let optional = [
        "licenseBlockedReason",
        "gateway",
        "effortPolicy",
        "memory",
        "webSearch",
        "security",
        "sandbox",
        "agentsMd",
        "trustedCaCertificates",
        "logging",
    ];
    let trimmed: Value = Value::Object(
        valid_config()
            .as_object()
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .filter(|(key, _)| !optional.contains(&key.as_str()))
            .collect(),
    );
    assert!(validate_managed_config(&trimmed).is_ok());
}

#[test]
fn licence_block_codes_round_trip_by_their_wire_names() {
    for name in LicenseBlockedReason::ALL {
        let parsed: LicenseBlockedReason =
            serde_json::from_value(Value::String(name.to_string())).expect("known code");
        assert_eq!(
            serde_json::to_value(parsed).expect("serialises"),
            Value::String(name.to_string())
        );
    }
}

#[test]
fn a_blocked_config_carries_its_licence_code() {
    let mut config = valid_config();
    config["licenseBlockedReason"] = json!("license_expired");
    let parsed = validate_managed_config(&config).expect("blocked config is valid");
    assert_eq!(
        parsed.license_blocked_reason,
        Some(LicenseBlockedReason::LicenseExpired)
    );
}

#[test]
fn the_unknown_model_context_default_is_the_one_the_shared_context_policy_fixture_names() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../platform-core/src/schemas/context-policy-fixtures.json"
    ))
    .expect("context policy fixture");
    assert_eq!(
        fixture["unknownModelContextTokens"],
        json!(ellmgate_engine_config::UNKNOWN_MODEL_CONTEXT_TOKENS)
    );
    assert_eq!(
        ellmgate_engine_config::UNKNOWN_MODEL_CONTEXT_TOKENS,
        128_000
    );
}
