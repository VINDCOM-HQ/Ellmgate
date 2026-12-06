use gateway_core::admin::{
    CohereSafetyMode, GoogleHarmCategory, GoogleHarmThreshold, GoogleSafetySetting, ServiceTier,
};
use gateway_core::request_options::{ResponseFormat, StopSequences};
use serde_json::json;

use crate::providers::{ChatMessage, ChatRequest, MessageRole, ProviderExtras};

fn request(model: &str) -> ChatRequest {
    ChatRequest {
        model: model.into(),
        messages: vec![ChatMessage::text(MessageRole::User, "hi".into())],
        max_tokens: Some(64),
        temperature: Some(0.3),
        top_p: Some(0.8),
        stop: Some(StopSequences::Many(vec!["END".into(), "STOP".into()])),
        seed: Some(4242),
        presence_penalty: Some(0.1),
        frequency_penalty: Some(0.2),
        ..ChatRequest::default()
    }
}

fn every_extra() -> ProviderExtras {
    ProviderExtras {
        top_k: Some(40),
        service_tier: Some(ServiceTier::Flex),
        safety_settings: Some(vec![GoogleSafetySetting {
            category: GoogleHarmCategory::HarmCategoryHarassment,
            threshold: GoogleHarmThreshold::BlockOnlyHigh,
        }]),
        safe_prompt: Some(true),
        safety_mode: Some(CohereSafetyMode::Strict),
    }
}

#[test]
fn openai_chat_completions_carry_the_service_tier_and_safe_prompt_only_when_given() {
    let tuned = super::openai::build_body_tuned(&request("gpt-4o"), "gpt-4o", &every_extra());
    assert_eq!(tuned["service_tier"], "flex");
    assert_eq!(tuned["safe_prompt"], true);
    assert!(tuned.get("top_k").is_none());
    assert!(tuned.get("safety_settings").is_none());
    let plain =
        super::openai::build_body_tuned(&request("gpt-4o"), "gpt-4o", &ProviderExtras::default());
    assert!(plain.get("service_tier").is_none());
    assert!(plain.get("safe_prompt").is_none());
    assert_eq!(plain["stop"], json!(["END", "STOP"]));
    assert_eq!(plain["seed"], 4242);
}

#[test]
fn openai_responses_carry_the_service_tier_and_the_json_format() {
    let json_mode = ChatRequest {
        response_format: Some(ResponseFormat::JsonObject {}),
        ..request("gpt-5")
    };
    let tuned = super::responses::build_responses_body_tuned(&json_mode, "gpt-5", &every_extra());
    assert_eq!(tuned["service_tier"], "flex");
    assert_eq!(tuned["text"], json!({"format": {"type": "json_object"}}));
    assert_eq!(tuned["max_output_tokens"], 64);
    let plain = super::responses::build_responses_body_tuned(
        &request("gpt-5"),
        "gpt-5",
        &ProviderExtras::default(),
    );
    assert!(plain.get("service_tier").is_none());
    assert!(plain.get("text").is_none());
}

#[test]
fn openai_responses_flatten_a_json_schema_format() {
    let schema = ChatRequest {
        response_format: Some(ResponseFormat::JsonSchema {
            json_schema: gateway_core::request_options::JsonSchemaFormat {
                name: "answer".into(),
                description: None,
                schema: Some(serde_json::Map::from_iter([(
                    "type".to_string(),
                    json!("object"),
                )])),
                strict: Some(true),
            },
        }),
        ..request("gpt-5")
    };
    let body =
        super::responses::build_responses_body_tuned(&schema, "gpt-5", &ProviderExtras::default());
    assert_eq!(
        body["text"],
        json!({"format": {"type": "json_schema", "name": "answer", "schema": {"type": "object"}, "strict": true}})
    );
}

#[test]
fn anthropic_takes_top_k_and_stop_sequences() {
    let body =
        super::anthropic::build_body_tuned(&request("claude-3-5-haiku-latest"), &every_extra())
            .expect("body");
    assert_eq!(body["top_k"], 40);
    assert_eq!(body["stop_sequences"], json!(["END", "STOP"]));
    assert!(body.get("service_tier").is_none());
    assert!(body.get("seed").is_none());
    let plain = super::anthropic::build_body_tuned(
        &request("claude-3-5-haiku-latest"),
        &ProviderExtras::default(),
    )
    .expect("body");
    assert!(plain.get("top_k").is_none());
}

#[test]
fn gemini_maps_sampling_safety_and_json_mode() {
    let json_mode = ChatRequest {
        response_format: Some(ResponseFormat::JsonObject {}),
        ..request("gemini-2.0-flash")
    };
    let body = super::google::build_gemini_body_tuned(&json_mode, &every_extra()).expect("body");
    let config = &body["generationConfig"];
    assert_eq!(config["topK"], 40);
    assert_eq!(config["stopSequences"], json!(["END", "STOP"]));
    assert_eq!(config["seed"], 4242);
    assert_eq!(config["responseMimeType"], "application/json");
    assert!(config["topP"].as_f64().is_some());
    assert!(config.get("presencePenalty").is_none());
    assert_eq!(
        body["safetySettings"],
        json!([{"category": "HARM_CATEGORY_HARASSMENT", "threshold": "BLOCK_ONLY_HIGH"}])
    );
    let plain = super::google::build_gemini_body_tuned(
        &request("gemini-2.0-flash"),
        &ProviderExtras::default(),
    )
    .expect("body");
    assert!(plain.get("safetySettings").is_none());
    assert!(plain["generationConfig"].get("responseMimeType").is_none());
}

#[test]
fn cohere_maps_sampling_and_its_safety_mode() {
    let body = serde_json::to_value(super::cohere_body::chat_body_tuned(
        &request("command-r"),
        &every_extra(),
    ))
    .expect("body");
    assert_eq!(body["k"], 40);
    assert_eq!(body["safety_mode"], "STRICT");
    assert_eq!(body["stop_sequences"], json!(["END", "STOP"]));
    assert_eq!(body["seed"], 4242);
    assert!(body["p"].as_f64().is_some());
    assert!(body["presence_penalty"].as_f64().is_some());
    assert!(body["frequency_penalty"].as_f64().is_some());
    let plain = serde_json::to_value(super::cohere_body::chat_body_tuned(
        &request("command-r"),
        &ProviderExtras::default(),
    ))
    .expect("body");
    assert!(plain.get("k").is_none());
    assert!(plain.get("safety_mode").is_none());
}

#[test]
fn bedrock_takes_top_p_and_stop_sequences() {
    let config = super::bedrock::build_inference_config(&request("anthropic.claude"))
        .expect("inference config");
    assert_eq!(config.max_tokens(), Some(64));
    assert!(config.top_p().is_some());
    assert_eq!(
        config.stop_sequences(),
        ["END".to_string(), "STOP".to_string()]
    );
}
