use std::sync::Arc;

use uuid::Uuid;

use super::{ApprovalSetup, caller_can_ask, turn_approvals};
use crate::admin::{AdminClient, PermissionRule, PersonaPermissions, ValidatedIntegrationKey};
use crate::auth::AuthedUser;
use crate::auth_context::{AuthContext, ServicePrincipalKind};
use crate::ids::{TenantId, UserId};
use crate::routes::compat::WireMode;
use crate::test_support::fake_admin::FakeAdmin;
use crate::tool_approval::store::memory::MemoryApprovalStore;

fn person() -> AuthContext {
    AuthContext::for_test(TenantId::new(Uuid::new_v4()), UserId::new(Uuid::new_v4()))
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

fn bot() -> AuthContext {
    let delegation = crate::test_support::delegation::delegation(&["remember"], &["docs"])
        .unwrap_or_else(|| panic!("delegation fixture"));
    AuthContext::oidc(
        crate::test_support::delegation::delegated_user(
            TenantId::new(Uuid::nil()),
            UserId::new(Uuid::nil()),
            Some(delegation),
        )
        .unwrap_or_else(|| panic!("delegated user fixture")),
    )
}

#[test]
fn only_a_person_on_the_native_turn_stream_can_be_asked() {
    assert!(caller_can_ask(&person(), WireMode::Native));
    assert!(caller_can_ask(
        &person().with_client_type(Some("webui")),
        WireMode::Native
    ));
}

#[test]
fn callers_without_a_prompt_cannot_be_asked() {
    let tenant = TenantId::new(Uuid::new_v4());
    let user = UserId::new(Uuid::new_v4());
    for (label, authed, wire) in [
        ("integration key", integration_key(), WireMode::Native),
        (
            "integration key openai",
            integration_key(),
            WireMode::OpenAi,
        ),
        ("bot delegation", bot(), WireMode::Native),
        (
            "evaluation service",
            AuthContext::service(tenant, user, ServicePrincipalKind::Evaluations),
            WireMode::Native,
        ),
        (
            "console assistant",
            AuthContext::console_assertion(AuthedUser::for_test(tenant, user)),
            WireMode::OpenAi,
        ),
        ("person on openai wire", person(), WireMode::OpenAi),
        ("person on responses wire", person(), WireMode::Responses),
        (
            "engine client",
            person().with_client_type(Some("tui")),
            WireMode::Native,
        ),
    ] {
        assert!(!caller_can_ask(&authed, wire), "{label}");
    }
}

fn permission(action: &str) -> PersonaPermissions {
    [(
        "lookup_find".to_string(),
        PermissionRule::Action(action.to_string()),
    )]
    .into_iter()
    .collect()
}

#[test]
fn a_turn_that_can_ask_gets_an_approval_gate_and_others_only_the_audit() {
    let admin: Arc<dyn AdminClient> = Arc::new(FakeAdmin::default());
    let ask = permission("ask");
    let interactive = turn_approvals(ApprovalSetup {
        admin: &admin,
        store: Arc::new(MemoryApprovalStore::default()),
        authed: &person(),
        wire_mode: WireMode::Native,
        session_id: Uuid::new_v4(),
        request_id: Uuid::new_v4(),
        policy_fingerprint: crate::persona_tool_rules::PersonaToolRules::from_permissions(&ask)
            .fingerprint(),
    });
    assert!(interactive.approvals.is_some());
    let closed = turn_approvals(ApprovalSetup {
        admin: &admin,
        store: Arc::new(MemoryApprovalStore::default()),
        authed: &integration_key(),
        wire_mode: WireMode::OpenAi,
        session_id: Uuid::new_v4(),
        request_id: Uuid::new_v4(),
        policy_fingerprint: crate::persona_tool_rules::PersonaToolRules::from_permissions(&ask)
            .fingerprint(),
    });
    assert!(closed.approvals.is_none());
}
