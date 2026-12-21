use std::sync::Arc;
use std::time::Instant;

use serde_json::{Value, json};
use uuid::Uuid;

use super::*;
use crate::admin::{AdminClient, ConsoleChatProvider, ModelInfo, PersonaInfo};
use crate::auth::AuthedUser;
use crate::auth_context::AuthContext;
use crate::error::GatewayError;
use crate::ids::{TenantId, UserId};
use crate::providers::ProviderRegistry;
use crate::routes::chat::CallerMeta;
use crate::routes::chat::model_availability::{RefusalContext, RequestedModel};
use crate::routes::chat::request_log::RequestLogSurface;
use crate::test_support::fake_admin::FakeAdmin;

fn model(provider_id: &str, model_id: &str) -> ModelInfo {
    ModelInfo {
        provider_id: provider_id.into(),
        model_id: model_id.into(),
    }
}

fn persona(strategy: &str, persona_model: Value, rules: Value) -> PersonaInfo {
    serde_json::from_value(json!({
        "id": "11111111-1111-4111-8111-111111111111",
        "name": "conformance",
        "description": null,
        "mode": "primary",
        "color": null,
        "systemPrompt": "",
        "enabled": true,
        "hidden": false,
        "model": persona_model,
        "modelStrategy": strategy,
        "routingRules": rules,
        "permission": {},
    }))
    .unwrap_or_else(|error| panic!("{error}"))
}

fn provider_default(provider_id: &str, model_id: &str) -> ConsoleChatProvider {
    serde_json::from_value(json!({
        "id": provider_id,
        "name": provider_id,
        "models": {},
        "defaultModelId": model_id,
        "authType": null,
    }))
    .unwrap_or_else(|error| panic!("{error}"))
}

fn webui() -> AuthContext {
    AuthContext::for_test(
        TenantId::new(Uuid::from_u128(1)),
        UserId::new(Uuid::from_u128(2)),
    )
    .with_client_type(Some("webui"))
}

fn integration(client_type: Option<&str>) -> AuthContext {
    let tenant = Uuid::from_u128(1);
    let user = Uuid::from_u128(2);
    AuthContext::integration(
        AuthedUser::from_integration(
            TenantId::new(tenant),
            UserId::new(user),
            "conformance key".into(),
        ),
        crate::admin::ValidatedIntegrationKey {
            key_id: Uuid::from_u128(3),
            tenant_id: tenant.to_string(),
            acting_user_id: user.to_string(),
            agent_registration_id: None,
            role_ids: Arc::from([]),
            label: "conformance key".into(),
            allowed_model_ids: Arc::from(["openai:large".to_string()]),
            rate_limit_rpm: None,
            ip_allowlist: Arc::from([]),
            mcp_server_names: Arc::from([]),
            allow_client_declared_tools: false,
            client_execution_rules: Default::default(),
            plant_canary_tokens: true,
        },
    )
    .with_client_type(client_type)
}

struct Turn {
    admin: Arc<dyn AdminClient>,
    authed: AuthContext,
    providers: ProviderRegistry,
    caller: CallerMeta,
}

impl Turn {
    fn new(admin: FakeAdmin, authed: AuthContext) -> Self {
        Self {
            admin: Arc::new(admin),
            authed,
            providers: ProviderRegistry::new(),
            caller: CallerMeta {
                include_assistant_message_id: false,
                ip: None,
                user_agent: None,
                trace: None,
            },
        }
    }

    async fn choose(
        &self,
        persona: Option<&PersonaInfo>,
        client_model: &str,
        text: &str,
    ) -> crate::error::Result<ModelInfo> {
        let context = RefusalContext {
            admin: &self.admin,
            authed: &self.authed,
            providers: &self.providers,
            caller: &self.caller,
            request_id: Uuid::now_v7(),
            session_id: Some(Uuid::from_u128(9)),
            surface: RequestLogSurface::NativeChat,
            started: Instant::now(),
            wire_user_hash: None,
        };
        let plan = plan_for_turn(&self.authed, persona);
        entitled_turn_model_with(
            &context,
            &RequestedModel {
                model: client_model,
                provider_id: None,
            },
            &plan,
            text,
            false,
        )
        .await
    }
}

fn admin_allowing(allowed: Vec<ModelInfo>, defaults: Vec<ConsoleChatProvider>) -> FakeAdmin {
    FakeAdmin {
        allowed_models: Some(allowed),
        chat_providers: defaults,
        ..FakeAdmin::default()
    }
}

#[tokio::test]
async fn a_fixed_persona_overrides_the_client_model_on_webui() {
    let turn = Turn::new(
        admin_allowing(
            vec![model("openai", "small"), model("openai", "large")],
            vec![],
        ),
        webui(),
    );
    let fixed = persona(
        "fixed",
        json!({ "providerId": "openai", "modelId": "large" }),
        json!([]),
    );
    let chosen = turn.choose(Some(&fixed), "small", "hello").await;
    assert_eq!(chosen.ok(), Some(model("openai", "large")));
}

#[tokio::test]
async fn a_fixed_persona_model_the_caller_may_not_use_is_refused_and_never_replaced() {
    let turn = Turn::new(
        admin_allowing(vec![model("openai", "small")], vec![]),
        webui(),
    );
    let fixed = persona(
        "fixed",
        json!({ "providerId": "openai", "modelId": "large" }),
        json!([]),
    );
    let chosen = turn.choose(Some(&fixed), "small", "hello").await;
    assert!(
        matches!(chosen, Err(GatewayError::ModelNotAvailable)),
        "{chosen:?}"
    );
}

#[tokio::test]
async fn a_user_choice_persona_serves_the_client_model() {
    let turn = Turn::new(
        admin_allowing(
            vec![model("openai", "small"), model("openai", "large")],
            vec![],
        ),
        webui(),
    );
    let choice = persona(
        "user_choice",
        json!({ "providerId": "openai", "modelId": "large" }),
        json!([]),
    );
    let chosen = turn.choose(Some(&choice), "small", "hello").await;
    assert_eq!(chosen.ok(), Some(model("openai", "small")));
}

#[tokio::test]
async fn a_user_choice_persona_still_refuses_a_client_model_outside_the_allowed_set() {
    let turn = Turn::new(
        admin_allowing(vec![model("openai", "small")], vec![]),
        webui(),
    );
    let choice = persona("user_choice", Value::Null, json!([]));
    let chosen = turn.choose(Some(&choice), "large", "hello").await;
    assert!(matches!(chosen, Err(GatewayError::ModelNotAvailable)));
}

fn routed_persona() -> PersonaInfo {
    persona(
        "routed",
        json!({ "providerId": "openai", "modelId": "medium" }),
        json!([{
            "conditions": [{ "type": "keyword_match", "operator": "matches", "value": "deploy" }],
            "model": { "providerId": "openai", "modelId": "large" },
            "priority": 0,
        }]),
    )
}

#[tokio::test]
async fn a_routed_persona_serves_the_matching_rule_model_whatever_the_client_names() {
    let turn = Turn::new(
        admin_allowing(
            vec![
                model("openai", "small"),
                model("openai", "medium"),
                model("openai", "large"),
            ],
            vec![],
        ),
        webui(),
    );
    let chosen = turn
        .choose(Some(&routed_persona()), "small", "please deploy it")
        .await;
    assert_eq!(chosen.ok(), Some(model("openai", "large")));
    let unmatched = turn
        .choose(Some(&routed_persona()), "small", "hello there")
        .await;
    assert_eq!(unmatched.ok(), Some(model("openai", "medium")));
}

#[tokio::test]
async fn a_routed_persona_falls_back_to_the_organisation_default_when_its_models_are_not_allowed() {
    let turn = Turn::new(
        admin_allowing(
            vec![model("anthropic", "claude"), model("openai", "small")],
            vec![provider_default("openai", "small")],
        ),
        webui(),
    );
    let chosen = turn
        .choose(Some(&routed_persona()), "claude", "deploy")
        .await;
    assert_eq!(chosen.ok(), Some(model("openai", "small")));
}

#[tokio::test]
async fn a_routed_persona_with_nothing_allowed_is_refused_as_model_not_available() {
    let turn = Turn::new(
        admin_allowing(vec![], vec![provider_default("openai", "large")]),
        webui(),
    );
    let chosen = turn
        .choose(Some(&routed_persona()), "large", "deploy")
        .await;
    assert!(
        matches!(chosen, Err(GatewayError::ModelNotAvailable)),
        "{chosen:?}"
    );
}

#[tokio::test]
async fn an_engine_client_keeps_its_own_model_because_the_engine_applied_the_persona() {
    let turn = Turn::new(
        admin_allowing(
            vec![model("openai", "small"), model("openai", "large")],
            vec![],
        ),
        webui().with_client_type(Some("tui")),
    );
    let fixed = persona(
        "fixed",
        json!({ "providerId": "openai", "modelId": "large" }),
        json!([]),
    );
    let chosen = turn.choose(Some(&fixed), "small", "hello").await;
    assert_eq!(chosen.ok(), Some(model("openai", "small")));
}

#[tokio::test]
async fn an_integration_key_gets_the_persona_model_even_when_it_declares_an_engine_client() {
    for client_type in [None, Some("tui")] {
        let turn = Turn::new(
            admin_allowing(vec![model("openai", "large")], vec![]),
            integration(client_type),
        );
        let fixed = persona(
            "fixed",
            json!({ "providerId": "openai", "modelId": "large" }),
            json!([]),
        );
        let chosen = turn.choose(Some(&fixed), "small", "hello").await;
        assert_eq!(
            chosen.ok(),
            Some(model("openai", "large")),
            "{client_type:?}"
        );
    }
}

#[tokio::test]
async fn an_integration_key_never_gets_a_persona_model_outside_its_allowed_models() {
    let turn = Turn::new(
        admin_allowing(vec![model("openai", "large")], vec![]),
        integration(None),
    );
    let fixed = persona(
        "fixed",
        json!({ "providerId": "openai", "modelId": "small" }),
        json!([]),
    );
    let chosen = turn.choose(Some(&fixed), "large", "hello").await;
    assert!(matches!(chosen, Err(GatewayError::ModelNotAvailable)));
}

#[tokio::test]
async fn a_disabled_or_hidden_persona_does_not_choose_the_model() {
    for (enabled, hidden) in [(false, false), (true, true)] {
        let turn = Turn::new(
            admin_allowing(
                vec![model("openai", "small"), model("openai", "large")],
                vec![],
            ),
            webui(),
        );
        let fixed = PersonaInfo {
            enabled,
            hidden,
            ..persona(
                "fixed",
                json!({ "providerId": "openai", "modelId": "large" }),
                json!([]),
            )
        };
        let chosen = turn.choose(Some(&fixed), "small", "hello").await;
        assert_eq!(chosen.ok(), Some(model("openai", "small")));
    }
}

#[tokio::test]
async fn no_persona_serves_the_client_model() {
    let turn = Turn::new(
        admin_allowing(vec![model("openai", "small")], vec![]),
        webui(),
    );
    let chosen = turn.choose(None, "small", "hello").await;
    assert_eq!(chosen.ok(), Some(model("openai", "small")));
}
