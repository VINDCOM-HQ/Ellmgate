use std::sync::Arc;

use uuid::Uuid;

use super::*;
use crate::admin::ValidatedIntegrationKey;
use crate::auth::AuthedUser;
use crate::auth_context::ServicePrincipalKind;
use crate::ids::{TenantId, UserId};
use crate::web::test_admin::CountingAdmin;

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

fn service() -> AuthContext {
    AuthContext::service(
        TenantId::new(Uuid::new_v4()),
        UserId::new(Uuid::new_v4()),
        ServicePrincipalKind::Evaluations,
    )
}

fn person() -> AuthContext {
    AuthContext::for_test(TenantId::new(Uuid::new_v4()), UserId::new(Uuid::new_v4()))
}

fn audits(admin: &CountingAdmin) -> Vec<(&'static str, String, String)> {
    admin
        .tool_approval_audits
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .iter()
        .map(|event| {
            (
                event.action,
                event.tool_name.clone().unwrap_or_default(),
                event.server_name.clone().unwrap_or_default(),
            )
        })
        .collect()
}

#[tokio::test]
async fn an_integration_key_and_a_service_caller_are_refused_and_audited() {
    for caller in [integration_key(), service()] {
        let counting = Arc::new(CountingAdmin::serving(None));
        let admin: Arc<dyn AdminClient> = counting.clone();
        let refused = refuse_unattended_caller(&admin, &caller, "weather_forecast", "weather")
            .await
            .expect_err("refused");
        assert!(matches!(
            refused,
            GatewayError::Forbidden(ForbiddenReason::ToolNotAllowed)
        ));
        assert_eq!(refused.status(), axum::http::StatusCode::FORBIDDEN);
        assert_eq!(
            audits(&counting),
            vec![(
                "gateway.tool_approval.unavailable",
                String::from("weather_forecast"),
                String::from("weather")
            )]
        );
    }
}

#[tokio::test]
async fn a_signed_in_person_goes_on_to_the_tool_policy() {
    let counting = Arc::new(CountingAdmin::serving(None));
    let admin: Arc<dyn AdminClient> = counting.clone();
    assert!(
        refuse_unattended_caller(&admin, &person(), "weather_forecast", "weather")
            .await
            .is_ok()
    );
    assert!(audits(&counting).is_empty());
}

#[test]
fn the_route_refuses_unattended_callers_before_the_policy_and_the_executor() {
    let source = include_str!("declarative_plugins.rs");
    let route = source
        .split("pub async fn execute_declarative_tool(")
        .nth(1)
        .and_then(|body| {
            body.split("pub(crate) async fn refuse_unattended_caller(")
                .next()
        })
        .expect("route body");
    let refused = route
        .find("refuse_unattended_caller(")
        .expect("caller check");
    let policy = route.find("authorise_direct_call(").expect("policy");
    let executor = route.find("ReqwestExecutor::new()").expect("executor");
    assert!(refused < policy);
    assert!(policy < executor);
}
