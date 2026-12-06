use std::sync::Mutex;

use gateway_core::admin::ServiceTier;
use uuid::Uuid;

use super::*;
use crate::admin::UserModel;
use crate::ids::{TenantId, UserId};
use crate::test_support::fake_admin::FakeAdmin;

fn selected() -> ModelInfo {
    ModelInfo {
        provider_id: "openai".into(),
        model_id: "gpt-primary".into(),
    }
}

fn authed() -> AuthContext {
    AuthContext::for_test(TenantId::new(Uuid::new_v4()), UserId::new(Uuid::new_v4()))
}

fn admin_serving(options: Option<ModelOptions>) -> Arc<dyn AdminClient> {
    Arc::new(FakeAdmin {
        model_options: options,
        ..FakeAdmin::default()
    })
}

fn client_values() -> Sampling {
    Sampling {
        max_tokens: Some(500),
        temperature: Some(1.9),
        ..Sampling::default()
    }
}

#[derive(Default)]
struct RecordingTuning {
    shaped: Mutex<Vec<(ModelOptions, String)>>,
}

impl ModelOptionsExtension for RecordingTuning {
    fn shape_turn(
        &self,
        options: &ModelOptions,
        provider_id: &str,
        sampling: Sampling,
    ) -> Result<Sampling> {
        if let Ok(mut shaped) = self.shaped.lock() {
            shaped.push((options.clone(), provider_id.to_string()));
        }
        Ok(Sampling {
            max_tokens: options.max_output_tokens,
            ..sampling
        })
    }

    fn tuned_providers(
        &self,
        _registry: &Arc<ProviderRegistry>,
        _selected: &ModelInfo,
        _options: &ModelOptions,
    ) -> Arc<ProviderRegistry> {
        Arc::new(ProviderRegistry::new())
    }
}

#[tokio::test]
async fn without_the_enterprise_hook_the_turn_keeps_the_client_values_and_the_shared_providers() {
    let registry = Arc::new(ProviderRegistry::new());
    let turn = for_turn(
        TurnScope {
            admin: &admin_serving(None),
            authed: &authed(),
            providers: &registry,
            selected: &selected(),
            tuning: None,
        },
        client_values(),
    )
    .await
    .unwrap_or_else(|error| panic!("the Community turn needs no console read: {error:?}"));
    assert_eq!(turn.sampling, client_values());
    assert!(Arc::ptr_eq(&registry, &turn.providers));
}

#[tokio::test]
async fn the_hook_receives_the_options_the_console_serves_for_the_selected_model() {
    let tuning = RecordingTuning::default();
    let registry = Arc::new(ProviderRegistry::new());
    let served = ModelOptions {
        max_output_tokens: Some(32),
        service_tier: Some(ServiceTier::Flex),
        ..ModelOptions::default()
    };
    let turn = for_turn(
        TurnScope {
            admin: &admin_serving(Some(served.clone())),
            authed: &authed(),
            providers: &registry,
            selected: &selected(),
            tuning: Some(&tuning),
        },
        client_values(),
    )
    .await
    .unwrap_or_else(|error| panic!("{error:?}"));
    assert_eq!(turn.sampling.max_tokens, Some(32));
    assert!(!Arc::ptr_eq(&registry, &turn.providers));
    let shaped = tuning
        .shaped
        .lock()
        .map(|shaped| shaped.clone())
        .unwrap_or_default();
    assert_eq!(shaped, vec![(served, String::from("openai"))]);
}

#[tokio::test]
async fn the_hook_refuses_the_turn_when_the_console_cannot_serve_the_options() {
    let registry = Arc::new(ProviderRegistry::new());
    let outcome = for_turn(
        TurnScope {
            admin: &admin_serving(None),
            authed: &authed(),
            providers: &registry,
            selected: &selected(),
            tuning: Some(&RecordingTuning::default()),
        },
        Sampling::default(),
    )
    .await;
    assert!(matches!(
        outcome,
        Err(crate::error::GatewayError::AdminConsoleUnavailable)
    ));
}

#[test]
fn the_community_edition_carries_no_model_options_logic() {
    assert!(crate::extensions::community().model_options.is_none());
    let source = include_str!("model_options.rs");
    let production = source.split("#[cfg(test)]").next().unwrap_or(source);
    for logic in [
        "bound_request",
        "extras_for",
        "temperature_max",
        "stop_sequences",
        "impl ChatProvider",
    ] {
        assert!(
            !production.contains(logic),
            "{logic} belongs to the Enterprise gateway"
        );
    }
}

#[test]
fn the_console_list_names_the_options_of_the_selected_model() {
    let listed: Vec<UserModel> = serde_json::from_value(serde_json::json!([
        {"providerId": "openai", "modelId": "gpt-other"},
        {"providerId": "openai", "modelId": "gpt-primary", "modelOptions": {"maxOutputTokens": 32}}
    ]))
    .unwrap_or_else(|error| panic!("{error}"));
    assert_eq!(
        ModelOptions::for_selected(&listed, &selected()).max_output_tokens,
        Some(32)
    );
}

const EXCHANGES: &str =
    include_str!("../../platform-core/test/fixtures/internal-api/console-gateway.exchanges.json");

#[test]
fn the_recorded_console_exchange_reads_with_every_option() {
    let document: serde_json::Value =
        serde_json::from_str(EXCHANGES).unwrap_or_else(|error| panic!("{error}"));
    let listed: Vec<UserModel> = serde_json::from_value(
        document["exchanges"]["gateway.users.models"]["response"]["data"].clone(),
    )
    .unwrap_or_else(|error| panic!("{error}"));
    let options = ModelOptions::for_selected(
        &listed,
        &ModelInfo {
            provider_id: "openai".into(),
            model_id: "gpt-5".into(),
        },
    );
    assert_eq!(options.max_output_tokens, Some(1024));
    assert_eq!(options.service_tier, Some(ServiceTier::Flex));
    assert!(options.google_safety_settings.is_some());
    assert!(options.cohere_safety_mode.is_some());
}
