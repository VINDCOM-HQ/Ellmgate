use std::collections::BTreeMap;

use ellmgate_engine_api::catalog::{
    InterleavedReasoning, Modalities, ModelApi, ModelCapabilities, ModelCost, ModelInfo,
    ModelLimits, ModelStatus, ProviderInfo, ProviderSource,
};

fn modalities() -> Modalities {
    Modalities {
        text: true,
        audio: false,
        image: false,
        video: false,
        pdf: false,
    }
}

pub fn model(provider_id: &str, model_id: &str) -> ModelInfo {
    ModelInfo {
        id: model_id.to_string(),
        provider_id: provider_id.to_string(),
        api: ModelApi {
            id: model_id.to_string(),
            url: String::from("https://gateway.example.internal/v1"),
            package: String::from("@ai-sdk/openai-compatible"),
        },
        name: model_id.to_string(),
        family: None,
        capabilities: ModelCapabilities {
            temperature: true,
            reasoning: false,
            attachments: false,
            tool_calls: true,
            input: modalities(),
            output: modalities(),
            interleaved_reasoning: InterleavedReasoning::Enabled(false),
        },
        cost: ModelCost {
            input: 0.0,
            output: 0.0,
            cache_read: 0.0,
            cache_write: 0.0,
            above_200k_tokens: None,
        },
        limits: ModelLimits {
            context_tokens: 0,
            input_tokens: None,
            output_tokens: 0,
        },
        status: ModelStatus::Active,
        headers: BTreeMap::new(),
        release_date: String::from("2026-01-01"),
        variants: Vec::new(),
    }
}

pub fn provider(id: &str, name: &str, models: Vec<ModelInfo>) -> ProviderInfo {
    ProviderInfo {
        id: id.to_string(),
        name: name.to_string(),
        source: ProviderSource::Configuration,
        env_vars: Vec::new(),
        models,
        default_model_id: None,
    }
}

pub fn catalog(providers: &[(&str, &[&str])], defaults: &[(&str, &str)]) -> Vec<ProviderInfo> {
    providers
        .iter()
        .map(|(id, models)| ProviderInfo {
            default_model_id: defaults
                .iter()
                .find(|(provider, _)| provider == id)
                .map(|(_, model)| model.to_string()),
            ..provider(
                id,
                id,
                models.iter().map(|model_id| model(id, model_id)).collect(),
            )
        })
        .collect()
}

pub fn catalog_named(providers: &[(&str, &str, &[&str])]) -> Vec<ProviderInfo> {
    providers
        .iter()
        .map(|(id, name, models)| {
            provider(
                id,
                name,
                models.iter().map(|model_id| model(id, model_id)).collect(),
            )
        })
        .collect()
}
