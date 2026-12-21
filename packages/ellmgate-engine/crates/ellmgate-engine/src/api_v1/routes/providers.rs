use std::collections::BTreeMap;
use std::time::Duration;

use ellmgate_engine_api::catalog::{
    InterleavedField, InterleavedReasoning, InterleavedReasoningField, Modalities, ModelApi,
    ModelCapabilities, ModelCost, ModelInfo, ModelLimits, ModelStatus, ProviderInfo,
    ProviderSource,
};
use ellmgate_gateway_api::providers::{ChatProvider, ModelInputModality};
use serde_json::Value;

use crate::api_v1::body::{Body, data_body};
use crate::api_v1::extract::Workspace;
use crate::api_v1::map::fields::{
    float, number, object, opt_bool, opt_number, opt_text, strings, text,
};

fn modalities(value: Option<&Value>) -> Modalities {
    let value = value.unwrap_or(&Value::Null);
    let flag = |key: &str| opt_bool(value, key).unwrap_or(false);
    Modalities {
        text: flag("text"),
        audio: flag("audio"),
        image: flag("image"),
        video: flag("video"),
        pdf: flag("pdf"),
    }
}

fn interleaved(value: Option<&Value>) -> InterleavedReasoning {
    match value {
        Some(Value::Object(field)) => match field.get("field").and_then(Value::as_str) {
            Some("reasoning_details") => InterleavedReasoning::Field(InterleavedReasoningField {
                field: InterleavedField::ReasoningDetails,
            }),
            _ => InterleavedReasoning::Field(InterleavedReasoningField {
                field: InterleavedField::ReasoningContent,
            }),
        },
        Some(Value::Bool(enabled)) => InterleavedReasoning::Enabled(*enabled),
        _ => InterleavedReasoning::Enabled(false),
    }
}

fn capabilities(model: &Value) -> ModelCapabilities {
    let caps = model.get("capabilities").unwrap_or(&Value::Null);
    ModelCapabilities {
        temperature: opt_bool(caps, "temperature").unwrap_or(false),
        reasoning: opt_bool(caps, "reasoning").unwrap_or(false),
        attachments: opt_bool(caps, "attachment").unwrap_or(false),
        tool_calls: opt_bool(caps, "toolcall").unwrap_or(true),
        input: modalities(caps.get("input")),
        output: modalities(caps.get("output")),
        interleaved_reasoning: interleaved(caps.get("interleaved")),
    }
}

fn cost(model: &Value) -> ModelCost {
    let cost = model.get("cost").unwrap_or(&Value::Null);
    let cache = cost.get("cache").unwrap_or(&Value::Null);
    ModelCost {
        input: float(cost, "input"),
        output: float(cost, "output"),
        cache_read: float(cache, "read"),
        cache_write: float(cache, "write"),
        above_200k_tokens: None,
    }
}

fn status(model: &Value) -> ModelStatus {
    match model.get("status").and_then(Value::as_str) {
        Some("alpha") => ModelStatus::Alpha,
        Some("beta") => ModelStatus::Beta,
        Some("deprecated") => ModelStatus::Deprecated,
        _ => ModelStatus::Active,
    }
}

fn headers(model: &Value) -> BTreeMap<String, String> {
    object(model, "headers")
        .into_iter()
        .filter_map(|(key, value)| value.as_str().map(|text| (key, text.to_string())))
        .collect()
}

fn variants(model: &Value) -> Vec<String> {
    let mut names: Vec<String> = model
        .get("variants")
        .and_then(Value::as_object)
        .map(|entries| {
            entries
                .iter()
                .filter(|(_, value)| value.is_object())
                .map(|(key, _)| key.clone())
                .collect()
        })
        .unwrap_or_default();
    names.sort_unstable();
    names
}

fn model_info(model: &Value) -> ModelInfo {
    let api = model.get("api").unwrap_or(&Value::Null);
    let limit = model.get("limit").unwrap_or(&Value::Null);
    ModelInfo {
        id: text(model, "id"),
        provider_id: text(model, "providerId"),
        api: ModelApi {
            id: text(api, "id"),
            url: text(api, "url"),
            package: text(api, "npm"),
        },
        name: text(model, "name"),
        family: opt_text(model, "family").filter(|family| !family.is_empty()),
        capabilities: capabilities(model),
        cost: cost(model),
        limits: ModelLimits {
            context_tokens: number(limit, "context"),
            input_tokens: opt_number(limit, "input"),
            output_tokens: number(limit, "output"),
        },
        status: status(model),
        headers: headers(model),
        release_date: text(model, "release_date"),
        variants: variants(model),
    }
}

fn provider_info(provider: &Value, defaults: &BTreeMap<String, String>) -> ProviderInfo {
    let id = text(provider, "id");
    ProviderInfo {
        default_model_id: defaults.get(&id).filter(|model| !model.is_empty()).cloned(),
        id,
        name: text(provider, "name"),
        source: ProviderSource::Configuration,
        env_vars: strings(provider, "env"),
        models: provider
            .get("models")
            .and_then(Value::as_object)
            .map(|models| models.values().map(model_info).collect())
            .unwrap_or_default(),
    }
}

fn provider_list(workspace: &Workspace) -> Vec<ProviderInfo> {
    let catalog = crate::providers::catalog(workspace.as_str());
    let defaults: BTreeMap<String, String> = catalog.defaults.into_iter().collect();
    catalog
        .providers
        .iter()
        .map(|provider| provider_info(provider, &defaults))
        .collect()
}

fn apply_gateway_inputs(providers: &mut [ProviderInfo], upstream: &[ChatProvider]) {
    use ModelInputModality::{Audio, Image, Pdf, Text, Video};

    for provider in providers {
        let Some(source) = upstream.iter().find(|entry| entry.id == provider.id) else {
            continue;
        };
        for model in &mut provider.models {
            let Some(input) = source
                .models
                .get(&model.id)
                .and_then(|model| model.input_modalities.as_ref())
            else {
                continue;
            };
            model.capabilities.input = Modalities {
                text: input.contains(&Text),
                audio: input.contains(&Audio),
                image: input.contains(&Image),
                video: input.contains(&Video),
                pdf: input.contains(&Pdf),
            };
            model.capabilities.attachments = input.iter().any(|modality| *modality != Text);
        }
    }
}

async fn gateway_inputs() -> Vec<ChatProvider> {
    let timeout = Duration::from_secs(1);
    let request = crate::gateway_read::GatewayRead {
        path: "/api/v1/providers",
        query: &[],
        timeout,
    };
    tokio::time::timeout(
        timeout,
        crate::gateway_read::get_data_with(&crate::gateway::endpoint, request),
    )
    .await
    .ok()
    .and_then(Result::ok)
    .unwrap_or_default()
}

pub(crate) async fn list_providers(workspace: Workspace) -> Body<Vec<ProviderInfo>> {
    let mut providers = provider_list(&workspace);
    if providers.iter().any(|provider| !provider.models.is_empty()) {
        apply_gateway_inputs(&mut providers, &gateway_inputs().await);
    }
    data_body(providers)
}

#[cfg(test)]
#[path = "providers_tests.rs"]
mod tests;
