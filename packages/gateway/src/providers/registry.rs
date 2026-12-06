use std::sync::Arc;

use super::ProviderRegistry;
use super::anthropic::AnthropicProvider;
use super::azure::AzureOpenAiProvider;
use super::bedrock::BedrockProvider;
use super::cohere::CohereProvider;
use super::google::GoogleGeminiProvider;
use super::openai::OpenAiProvider;
use super::openai_endpoints::OPENAI_FAMILY_ENDPOINTS;
use super::vertex::VertexProvider;

pub fn build_registry() -> Result<ProviderRegistry, reqwest::Error> {
    let mut providers = ProviderRegistry::new();
    for (id, endpoint) in OPENAI_FAMILY_ENDPOINTS {
        providers.insert(id, Arc::new(OpenAiProvider::for_endpoint(endpoint)?));
    }
    providers.insert("anthropic", Arc::new(AnthropicProvider::new()?));
    providers.insert("google", Arc::new(GoogleGeminiProvider::new()?));
    providers.insert("azure", Arc::new(AzureOpenAiProvider::new()?));
    providers.insert("cohere", Arc::new(CohereProvider::new()?));
    providers.insert("google-vertex", Arc::new(VertexProvider::new()?));
    providers.insert("amazon-bedrock", Arc::new(BedrockProvider::new()));
    Ok(providers)
}

#[cfg(test)]
#[path = "registry_tests.rs"]
mod tests;
