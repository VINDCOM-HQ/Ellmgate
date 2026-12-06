use super::*;

const REGISTERED: [&str; 20] = [
    "openai",
    "openai-compatible",
    "ollama",
    "groq",
    "cerebras",
    "deepinfra",
    "mistral",
    "perplexity",
    "togetherai",
    "openrouter",
    "deepseek",
    "vercel",
    "xai",
    "fireworks-ai",
    "anthropic",
    "google",
    "azure",
    "cohere",
    "google-vertex",
    "amazon-bedrock",
];

#[test]
fn the_provider_http_client_is_returned_for_startup_to_propagate() {
    let built: Result<reqwest::Client, reqwest::Error> = crate::providers::common::http_client();
    assert!(built.is_ok());
}

#[test]
fn the_startup_registry_carries_every_provider_id() {
    let registry = build_registry().expect("registry");
    for id in REGISTERED {
        assert!(registry.get(id).is_some(), "{id} is registered");
    }
    assert!(registry.get("not-a-provider").is_none());
}
