use super::*;
use crate::test_support::fake_admin::FakeAdmin;

fn tui_caller() -> AuthContext {
    AuthContext::for_test(
        crate::ids::TenantId::new(Uuid::from_u128(0x7e4a)),
        UserId::new(Uuid::from_u128(0x5e1f)),
    )
    .with_client_type(Some("tui"))
}

#[tokio::test]
async fn an_mcp_request_naming_no_persona_is_decided_under_the_default_persona() {
    let admin = FakeAdmin::default();
    principal_decision(&admin, &tui_caller(), None, McpGovernanceMode::Observe)
        .await
        .expect("observe mode answers without the console");
    assert_eq!(
        admin.default_persona_apps(),
        vec![crate::admin::PersonaApp::Tui]
    );
    assert_eq!(admin.mcp_access_personas(), vec!["build".to_string()]);
}

#[tokio::test]
async fn an_mcp_request_naming_a_persona_is_decided_under_that_persona() {
    let admin = FakeAdmin::default();
    principal_decision(
        &admin,
        &tui_caller(),
        Some("researcher"),
        McpGovernanceMode::Observe,
    )
    .await
    .expect("observe mode answers without the console");
    assert!(admin.default_persona_apps().is_empty());
    assert_eq!(admin.mcp_access_personas(), vec!["researcher".to_string()]);
}

#[tokio::test]
async fn an_mcp_request_is_refused_when_the_default_persona_cannot_be_resolved() {
    let admin = FakeAdmin {
        default_persona: Some(crate::admin::PersonaInfo {
            permission: Default::default(),
            description: None,
            mode: None,
            color: None,
            hidden: true,
            ..crate::test_support::fake_admin::stock_default_persona()
        }),
        ..FakeAdmin::default()
    };
    let refused = principal_decision(&admin, &tui_caller(), None, McpGovernanceMode::Observe).await;
    assert!(matches!(
        refused,
        Err(GatewayError::Forbidden(ForbiddenReason::Persona))
    ));
    assert!(admin.mcp_access_personas().is_empty());
}

fn access_for(principal_status: &str) -> ResolvedMcpAccess {
    ResolvedMcpAccess {
        policy_version: String::from("mcp-grant-v1"),
        policy_source: String::from("mcp_grant"),
        principal_status: principal_status.to_string(),
        servers: Vec::new(),
        allowed_tools: Vec::new(),
    }
}

#[tokio::test]
async fn an_active_principal_with_no_mcp_servers_gets_an_empty_inventory() {
    let admin = FakeAdmin {
        mcp_access: Some(access_for("active")),
        ..FakeAdmin::default()
    };
    let access = principal_decision(&admin, &tui_caller(), None, McpGovernanceMode::Enforce)
        .await
        .expect("an active principal is answered even when nothing is configured");
    let names = inventory_server_names(&access, None);
    assert!(names.is_empty());
    let payload = build_inventory(
        &McpRegistry::empty(),
        &access,
        &McpGatePolicy::new(None, None),
        McpGovernanceMode::Enforce,
    );
    assert!(payload.servers.is_empty());
    assert!(payload.tools.is_empty());
    assert!(payload.servers_pending_authorization.is_empty());
}

#[tokio::test]
async fn an_unknown_or_disabled_principal_is_refused_even_with_no_mcp_servers() {
    for status in ["unknown", "disabled", ""] {
        let admin = FakeAdmin {
            mcp_access: Some(access_for(status)),
            ..FakeAdmin::default()
        };
        let refused =
            principal_decision(&admin, &tui_caller(), None, McpGovernanceMode::Enforce).await;
        assert!(
            matches!(
                refused,
                Err(GatewayError::Forbidden(ForbiddenReason::McpToolDenied))
            ),
            "{status}: {refused:?}"
        );
    }
}

#[tokio::test]
async fn a_deployment_with_no_usable_default_persona_refuses_with_the_persona_reason() {
    let admin = FakeAdmin {
        no_default_persona: true,
        mcp_access: Some(access_for("active")),
        ..FakeAdmin::default()
    };
    let refused = principal_decision(&admin, &tui_caller(), None, McpGovernanceMode::Enforce).await;
    assert!(matches!(
        refused,
        Err(GatewayError::Forbidden(ForbiddenReason::Persona))
    ));
    assert!(
        admin.mcp_access_personas().is_empty(),
        "the console is not asked for access when no persona can be resolved"
    );
}

mod persona_rules_on_the_call_route {
    use super::super::persona_call::{
        APPROVAL_REQUIRED_OUTCOME, PERSONA_DENIED_OUTCOME, caller_asks_itself, persona_call_refusal,
    };
    use crate::admin::{PermissionRule, PersonaPermissions};
    use crate::auth_context::AuthContext;
    use crate::error::{ForbiddenReason, GatewayError};
    use crate::ids::{TenantId, UserId};
    use crate::persona_tool_rules::PersonaToolRules;
    use uuid::Uuid;

    fn rules(action: &str) -> PersonaToolRules {
        let permission: PersonaPermissions = [(
            "lookup_find".to_string(),
            PermissionRule::Action(action.to_string()),
        )]
        .into_iter()
        .collect();
        PersonaToolRules::from_permissions(&permission)
    }

    fn person() -> AuthContext {
        AuthContext::for_test(
            TenantId::new(Uuid::from_u128(0x7e4a)),
            UserId::new(Uuid::from_u128(0x5e1f)),
        )
    }

    #[test]
    fn a_caller_that_cannot_ask_is_refused_an_ask_tool_with_approval_required() {
        for action in ["ask", "ask_allow_session"] {
            let Some((GatewayError::Refused(refusal), outcome)) =
                persona_call_refusal(&rules(action), "lookup_find", "{}", false)
            else {
                panic!("{action} must refuse a caller that cannot ask");
            };
            assert_eq!(refusal.code(), "approval_required");
            assert_eq!(refusal.status().as_u16(), 403);
            assert_eq!(outcome, APPROVAL_REQUIRED_OUTCOME);
        }
    }

    #[test]
    fn an_engine_or_bot_host_that_asked_its_person_may_run_an_ask_tool() {
        assert!(persona_call_refusal(&rules("ask"), "lookup_find", "{}", true).is_none());
    }

    #[test]
    fn a_deny_rule_refuses_every_caller_on_the_call_route() {
        for asks_itself in [false, true] {
            let Some((GatewayError::Forbidden(ForbiddenReason::McpToolDenied), outcome)) =
                persona_call_refusal(&rules("deny"), "lookup_find", "{}", asks_itself)
            else {
                panic!("deny must refuse");
            };
            assert_eq!(outcome, PERSONA_DENIED_OUTCOME);
        }
        assert!(persona_call_refusal(&rules("deny"), "lookup_list", "{}", false).is_none());
        assert!(persona_call_refusal(&rules("allow"), "lookup_find", "{}", false).is_none());
    }

    #[test]
    fn only_a_proven_engine_client_or_a_bot_host_asks_its_own_person() {
        assert!(!caller_asks_itself(&person()));
        assert!(!caller_asks_itself(
            &person().with_client_type(Some("webui"))
        ));
        assert!(caller_asks_itself(&person().with_client_type(Some("tui"))));
    }
}
