const MAIN: &str = include_str!("server.rs");
const PROVIDER_REGISTRY: &str = include_str!("providers/registry.rs");

const REQUIRED_STARTUP_STEPS: &[&str] = &[
    "ensure_mcp_governance_startup",
    "assert_rls_enforceable",
    "reconcile_relocated_core_migrations",
    "sqlx::migrate!(\"./migrations\")",
    "assert_rls_forced",
    "redis_support::client",
    "RateLimiter::new",
    "JwtVerifier::new",
    "admin::build",
    "providers::registry::build_registry",
    "attachment_hygiene::build_scanner",
    "McpCredentialVault::new",
    "BrokeredMcpTokenRefresher::new",
    "McpOauthBroker {",
];

fn offset_of(step: &str) -> usize {
    MAIN.find(step)
        .unwrap_or_else(|| panic!("server.rs no longer performs the startup step `{step}`"))
}

#[test]
fn the_gateway_binary_still_performs_every_startup_step() {
    for step in REQUIRED_STARTUP_STEPS {
        assert!(
            MAIN.contains(step),
            "server.rs no longer performs the startup step `{step}`"
        );
    }
}

#[test]
fn row_level_security_is_asserted_before_and_after_migrating() {
    assert!(offset_of("assert_rls_enforceable") < offset_of("sqlx::migrate!(\"./migrations\")"));
    assert!(offset_of("assert_rls_forced") > offset_of("sqlx::migrate!(\"./migrations\")"));
}

#[test]
fn relocated_core_migrations_are_reconciled_before_the_core_migrator_runs() {
    assert!(
        offset_of("reconcile_relocated_core_migrations")
            < offset_of("sqlx::migrate!(\"./migrations\")")
    );
}

#[test]
fn the_credential_vault_is_given_a_refresher_that_can_actually_refresh() {
    assert!(MAIN.contains("BrokeredMcpTokenRefresher::new"));
    assert!(!MAIN.contains("UnconfiguredMcpTokenRefresher"));
}

#[test]
fn the_provider_registry_the_binary_builds_registers_every_adapter() {
    assert!(PROVIDER_REGISTRY.contains("ProviderRegistry::new"));
    for adapter in [
        "OpenAiProvider::for_endpoint",
        "AnthropicProvider::new",
        "GoogleGeminiProvider::new",
        "AzureOpenAiProvider::new",
        "CohereProvider::new",
        "VertexProvider::new",
        "BedrockProvider::new",
    ] {
        assert!(
            PROVIDER_REGISTRY.contains(adapter),
            "the provider registry no longer registers `{adapter}`"
        );
    }
}

#[test]
fn startup_propagates_http_client_build_failures_instead_of_panicking() {
    for context in [
        "building the provider HTTP clients",
        "building the identity provider HTTP client",
        "building the attachment scanner HTTP client",
    ] {
        assert!(
            MAIN.contains(context),
            "server.rs no longer reports `{context}` as a startup error"
        );
    }
    let production = MAIN.split("#[cfg(test)]").next().unwrap_or(MAIN);
    assert!(!production.contains(".expect("));
    assert!(!production.contains(".unwrap()"));
}
