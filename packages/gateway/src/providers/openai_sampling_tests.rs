use serde_json::json;

use super::*;
use crate::providers::openai_endpoints::{OPENAI, OPENAI_FAMILY_ENDPOINTS, OutputLimit};
use crate::providers::{
    ChatMessage, ChatRequest, MessageRole, ReasoningEffort, ToolDefinition, ToolFunction,
};
use gateway_core::admin::ServiceTier;
use gateway_core::request_options::StopSequences;

fn endpoint(id: &str) -> OpenAiEndpoint {
    OPENAI_FAMILY_ENDPOINTS
        .iter()
        .find(|(name, _)| *name == id)
        .map(|(_, endpoint)| *endpoint)
        .unwrap_or(OPENAI)
}

fn advanced_options_turn(model: &str) -> ChatRequest {
    ChatRequest {
        model: model.into(),
        messages: vec![ChatMessage::text(MessageRole::User, "Say noted.".into())],
        max_tokens: Some(23),
        temperature: Some(0.25),
        top_p: Some(0.5),
        stop: Some(StopSequences::Many(vec!["ZQX-END".into()])),
        seed: Some(4242),
        presence_penalty: Some(0.25),
        frequency_penalty: Some(0.5),
        ..ChatRequest::default()
    }
}

fn default_tier() -> ProviderExtras {
    ProviderExtras {
        service_tier: Some(ServiceTier::Default),
        ..ProviderExtras::default()
    }
}

fn weather_tool() -> Vec<ToolDefinition> {
    vec![ToolDefinition {
        r#type: "function".into(),
        function: ToolFunction {
            name: "get_time".into(),
            description: None,
            parameters: json!({"type": "object", "properties": {}}),
        },
    }]
}

#[test]
fn only_the_official_openai_endpoint_asks_for_max_completion_tokens() {
    assert_eq!(OPENAI.output_limit, OutputLimit::MaxCompletionTokens);
    for (id, endpoint) in OPENAI_FAMILY_ENDPOINTS {
        if id != "openai" {
            assert_eq!(endpoint.output_limit, OutputLimit::MaxTokens, "{id}");
        }
    }
}

#[test]
fn the_official_api_receives_max_completion_tokens_for_a_classic_model() {
    let body = build_endpoint_body(
        &advanced_options_turn("gpt-4o"),
        "gpt-4o",
        &default_tier(),
        &OPENAI,
    );
    assert_eq!(
        body,
        json!({
            "model": "gpt-4o",
            "messages": [{"role": "user", "content": "Say noted."}],
            "stream": true,
            "stream_options": {"include_usage": true},
            "temperature": 0.25,
            "top_p": 0.5,
            "max_completion_tokens": 23,
            "store": false,
            "stop": ["ZQX-END"],
            "presence_penalty": 0.25,
            "frequency_penalty": 0.5,
            "seed": 4242,
            "service_tier": "default"
        })
    );
}

#[test]
fn a_reasoning_model_on_the_official_api_gets_only_the_parameters_it_accepts() {
    let body = build_endpoint_body(
        &advanced_options_turn("gpt-6-luna"),
        "gpt-6-luna",
        &default_tier(),
        &OPENAI,
    );
    assert_eq!(
        body,
        json!({
            "model": "gpt-6-luna",
            "messages": [{"role": "user", "content": "Say noted."}],
            "stream": true,
            "stream_options": {"include_usage": true},
            "max_completion_tokens": 23,
            "store": false,
            "seed": 4242,
            "service_tier": "default"
        })
    );
}

#[test]
fn reasoning_effort_none_lets_temperature_and_top_p_through() {
    let turn = ChatRequest {
        reasoning_effort: Some(ReasoningEffort::None),
        ..advanced_options_turn("gpt-6-luna")
    };
    let body = build_endpoint_body(&turn, "gpt-6-luna", &ProviderExtras::default(), &OPENAI);
    assert_eq!(body["reasoning_effort"], "none");
    assert_eq!(body["temperature"], 0.25);
    assert_eq!(body["top_p"], 0.5);
    assert!(body.get("presence_penalty").is_none());
    assert!(body.get("frequency_penalty").is_none());
    assert!(body.get("stop").is_none());
    assert!(body.get("max_tokens").is_none());
}

#[test]
fn every_openai_reasoning_family_drops_the_sampling_it_rejects() {
    for model in [
        "gpt-5",
        "gpt-5.2",
        "gpt-6-luna",
        "gpt-6.2-astra",
        "o3",
        "o4-mini",
    ] {
        let body = build_endpoint_body(
            &advanced_options_turn(model),
            model,
            &ProviderExtras::default(),
            &endpoint("openai-compatible"),
        );
        for rejected in [
            "temperature",
            "top_p",
            "presence_penalty",
            "frequency_penalty",
            "stop",
            "max_tokens",
        ] {
            assert!(
                body.get(rejected).is_none(),
                "{model} must not carry {rejected}"
            );
        }
        assert_eq!(body["max_completion_tokens"], 23, "{model}");
        assert_eq!(body["seed"], 4242, "{model}");
    }
}

#[test]
fn an_openai_compatible_server_keeps_max_tokens_and_every_sampling_parameter() {
    for id in ["openai-compatible", "ollama", "mistral", "groq"] {
        let body = build_endpoint_body(
            &advanced_options_turn("conformance-primary"),
            "conformance-primary",
            &ProviderExtras::default(),
            &endpoint(id),
        );
        assert_eq!(body["max_tokens"], 23, "{id}");
        assert!(body.get("max_completion_tokens").is_none(), "{id}");
        assert_eq!(body["temperature"], 0.25, "{id}");
        assert_eq!(body["top_p"], 0.5, "{id}");
        assert_eq!(body["stop"], json!(["ZQX-END"]), "{id}");
        assert_eq!(body["presence_penalty"], 0.25, "{id}");
        assert_eq!(body["frequency_penalty"], 0.5, "{id}");
    }
}

#[test]
fn a_self_hosted_reasoning_model_keeps_its_stop_sequences_and_penalties() {
    let body = build_endpoint_body(
        &advanced_options_turn("qwen3:30b"),
        "qwen3:30b",
        &ProviderExtras::default(),
        &endpoint("ollama"),
    );
    assert_eq!(body["max_completion_tokens"], 23);
    assert!(body.get("temperature").is_none());
    assert_eq!(body["top_p"], 0.5);
    assert_eq!(body["stop"], json!(["ZQX-END"]));
    assert_eq!(body["presence_penalty"], 0.25);
    assert_eq!(body["frequency_penalty"], 0.5);
}

#[test]
fn later_gpt_generations_are_reasoning_models() {
    for id in [
        "gpt-6-luna",
        "gpt-6",
        "gpt-6.1-terra",
        "gpt-6.2-astra",
        "gpt-7-sol",
        "openai/gpt-6-luna",
    ] {
        assert!(is_reasoning_model(id), "{id}");
    }
    for id in [
        "gpt-4o",
        "gpt-4.1-mini",
        "gpt-oss-chat",
        "gpt-5-chat-latest",
    ] {
        assert!(!is_openai_reasoning_model(id), "{id}");
    }
}

#[test]
fn a_later_generation_with_tools_needs_the_responses_api() {
    let with_tools = ChatRequest {
        tools: Some(weather_tool()),
        ..advanced_options_turn("gpt-6-luna")
    };
    assert!(crate::providers::responses::requires_responses_api(
        &with_tools
    ));
    assert!(!crate::providers::responses::requires_responses_api(
        &advanced_options_turn("gpt-6-luna")
    ));
}

#[test]
fn the_official_provider_behind_an_operator_base_url_routes_tool_turns_to_responses() {
    let with_tools = ChatRequest {
        tools: Some(weather_tool()),
        ..advanced_options_turn("gpt-6-luna")
    };
    let relay = "http://127.0.0.1:4100/openai/v1";
    assert!(uses_responses_api(&OPENAI, relay, &with_tools));
    assert!(!uses_responses_api(
        &OPENAI,
        relay,
        &advanced_options_turn("gpt-6-luna")
    ));
    assert!(uses_responses_api(
        &OPENAI,
        "https://api.openai.com/v1",
        &advanced_options_turn("gpt-4o")
    ));
    assert!(!uses_responses_api(
        &endpoint("openai-compatible"),
        relay,
        &with_tools
    ));
}
