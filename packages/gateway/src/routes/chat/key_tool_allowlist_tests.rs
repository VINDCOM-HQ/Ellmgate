use std::sync::Arc;

use uuid::Uuid;

use super::{KeyAllowanceScope, KeyToolAllowance, key_tool_allowance, offered_tools};
use crate::admin::{AdminClient, ModelInfo, ValidatedIntegrationKey};
use crate::auth::AuthedUser;
use crate::auth_context::AuthContext;
use crate::error::GatewayError;
use crate::ids::{TenantId, UserId};
use crate::providers::{ToolDefinition, ToolFunction};
use crate::routes::chat::mcp_allowlists::McpGovernanceMode;
use crate::routes::chat::request_log::RequestLogSurface;
use crate::test_support::fake_admin::FakeAdmin;
use crate::web::test_admin::CountingAdmin;

fn tool(name: &str) -> ToolDefinition {
    ToolDefinition {
        r#type: "function".into(),
        function: ToolFunction {
            name: name.into(),
            description: Some(format!("{name} tool")),
            parameters: serde_json::json!({ "type": "object" }),
        },
    }
}

fn persona_tools() -> Vec<ToolDefinition> {
    vec![
        tool("websearch"),
        tool("webfetch"),
        tool("task"),
        tool("github__search_issues"),
    ]
}

fn names(tools: &[ToolDefinition]) -> Vec<String> {
    tools
        .iter()
        .map(|tool| tool.function.name.clone())
        .collect()
}

fn integration_key() -> AuthContext {
    let tenant = TenantId::new(Uuid::new_v4());
    let principal = UserId::new(Uuid::new_v4());
    AuthContext::integration(
        AuthedUser::from_integration(tenant, principal, "n8n".to_string()),
        ValidatedIntegrationKey {
            key_id: Uuid::new_v4(),
            tenant_id: tenant.to_string(),
            acting_user_id: principal.to_string(),
            agent_registration_id: None,
            role_ids: Arc::from([Uuid::new_v4()]),
            label: "n8n".to_string(),
            allowed_model_ids: Arc::from([]),
            rate_limit_rpm: None,
            ip_allowlist: Arc::from([]),
            mcp_server_names: Arc::from([]),
            allow_client_declared_tools: false,
            client_execution_rules: Default::default(),
            plant_canary_tokens: true,
        },
    )
}

fn signed_in_user() -> AuthContext {
    AuthContext::for_test(TenantId::new(Uuid::new_v4()), UserId::new(Uuid::new_v4()))
}

fn model() -> ModelInfo {
    ModelInfo {
        provider_id: "openai".into(),
        model_id: "gpt-primary".into(),
    }
}

async fn allowance_for(
    admin: Arc<dyn AdminClient>,
    authed: &AuthContext,
    governance: McpGovernanceMode,
) -> crate::error::Result<Option<KeyToolAllowance>> {
    key_tool_allowance(KeyAllowanceScope {
        admin: &admin,
        authed,
        governance,
        selected: &model(),
        request_id: Uuid::now_v7(),
        surface: RequestLogSurface::ChatNonstream,
    })
    .await
}

#[test]
fn injected_persona_tools_are_narrowed_to_the_key_allowlist() {
    let allowance = KeyToolAllowance::from_entries(&["WebFetch", "github__search_issues"]);
    assert_eq!(
        names(&offered_tools(persona_tools(), Some(&allowance))),
        vec!["webfetch".to_string(), "github__search_issues".to_string()]
    );
}

#[test]
fn an_empty_key_allowlist_offers_no_gateway_tool_and_refuses_nothing_else() {
    let empty = KeyToolAllowance::from_entries::<&str>(&[]);
    assert!(offered_tools(persona_tools(), Some(&empty)).is_empty());
    for name in ["websearch", "webfetch", "task", "bash"] {
        assert!(!empty.permits(name), "{name}");
    }
}

#[test]
fn a_caller_without_a_key_allowance_keeps_what_the_console_offered() {
    assert_eq!(
        names(&offered_tools(persona_tools(), None)),
        names(&persona_tools())
    );
}

#[test]
fn the_allowance_matches_normalised_names_and_never_a_malformed_one() {
    let allowance = KeyToolAllowance::from_entries(&[" Search.Docs ", "../etc", "", "search.docs"]);
    assert!(allowance.permits("search.docs"));
    assert!(allowance.permits("SEARCH.DOCS"));
    assert!(!allowance.permits("../etc"));
    assert!(!allowance.permits(""));
    assert!(!allowance.permits("search"));
    assert_eq!(allowance, KeyToolAllowance::from_entries(&["search.docs"]));
}

#[tokio::test]
async fn a_signed_in_user_gets_no_key_allowance_so_their_console_grants_apply_unchanged() {
    let admin: Arc<dyn AdminClient> = Arc::new(FakeAdmin::default());
    let allowance = allowance_for(admin, &signed_in_user(), McpGovernanceMode::Enforce)
        .await
        .expect("no key, no lookup");
    assert!(allowance.is_none());
}

#[tokio::test]
async fn an_integration_key_with_an_empty_allowlist_gets_an_allowance_that_permits_nothing() {
    let admin: Arc<dyn AdminClient> = Arc::new(CountingAdmin::serving(None));
    let allowance = allowance_for(admin, &integration_key(), McpGovernanceMode::Enforce)
        .await
        .expect("allowlist read")
        .expect("a key is always narrowed");
    assert!(!allowance.permits("websearch"));
}

#[tokio::test]
async fn observe_mode_narrows_nothing() {
    let admin: Arc<dyn AdminClient> = Arc::new(CountingAdmin::serving(None));
    let allowance = allowance_for(admin, &integration_key(), McpGovernanceMode::Observe)
        .await
        .expect("observe");
    assert!(allowance.is_none());
}

#[tokio::test]
async fn an_unreadable_allowlist_fails_closed_as_a_console_outage() {
    let admin: Arc<dyn AdminClient> = Arc::new(FakeAdmin::default());
    let refused = allowance_for(admin, &integration_key(), McpGovernanceMode::Enforce)
        .await
        .expect_err("fails closed");
    assert!(matches!(refused, GatewayError::AdminConsoleUnavailable));
}

#[test]
fn prepare_narrows_the_gateway_tools_before_it_describes_or_offers_them() {
    let prepare = include_str!("prepare.rs").replace("\r\n", "\n");
    let restrict = prepare
        .find("registry.restrict_to(allowance)")
        .expect("prepare narrows the registry");
    let hint = prepare
        .find("if registry.has_managed_tools() {")
        .expect("managed tool hint");
    let offered = prepare
        .find("agent_tool_registry = Some(Arc::new(registry));")
        .expect("registry offered");
    assert!(restrict < hint && hint < offered);
    assert!(prepare.contains("key_tool_allowlist::key_tool_allowance("));
}
