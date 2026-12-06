use super::*;

#[test]
fn every_served_option_reads_from_the_console_shape() {
    let options: ModelOptions = serde_json::from_value(serde_json::json!({
        "maxOutputTokens": 512,
        "temperatureMin": 0.1,
        "temperatureMax": 0.8,
        "temperatureDefault": 0.3,
        "topP": 0.9,
        "topK": 40,
        "stopSequences": ["END"],
        "frequencyPenalty": 0.5,
        "presencePenalty": -0.5,
        "seed": 4242,
        "responseFormatPolicy": "json",
        "serviceTier": "flex",
        "googleSafetySettings": [
            {"category": "HARM_CATEGORY_HARASSMENT", "threshold": "BLOCK_ONLY_HIGH"}
        ],
        "mistralSafePrompt": true,
        "cohereSafetyMode": "STRICT"
    }))
    .expect("served options");
    assert_eq!(options.max_output_tokens, Some(512));
    assert_eq!(options.temperature_default, Some(0.3));
    assert_eq!(options.top_k, Some(40));
    assert_eq!(options.stop_sequences, Some(vec!["END".to_string()]));
    assert_eq!(options.seed, Some(4242));
    assert_eq!(
        options.response_format_policy,
        Some(ResponseFormatPolicy::Json)
    );
    assert_eq!(options.service_tier, Some(ServiceTier::Flex));
    assert_eq!(
        options.google_safety_settings,
        Some(vec![GoogleSafetySetting {
            category: GoogleHarmCategory::HarmCategoryHarassment,
            threshold: GoogleHarmThreshold::BlockOnlyHigh,
        }])
    );
    assert_eq!(options.mistral_safe_prompt, Some(true));
    assert_eq!(options.cohere_safety_mode, Some(CohereSafetyMode::Strict));
    assert!(!options.is_empty());
}

#[test]
fn an_empty_object_is_no_options() {
    let options: ModelOptions = serde_json::from_str("{}").expect("empty options");
    assert!(options.is_empty());
    assert_eq!(options, ModelOptions::default());
}

#[test]
fn an_unknown_option_is_refused_rather_than_ignored() {
    let refused = serde_json::from_value::<ModelOptions>(serde_json::json!({
        "maxOutputTokens": 10,
        "bedrockGeoPrefix": "us"
    }));
    assert!(refused.is_err());
}

#[test]
fn an_unknown_enum_value_is_refused() {
    for body in [
        serde_json::json!({"serviceTier": "priority"}),
        serde_json::json!({"responseFormatPolicy": "yaml"}),
        serde_json::json!({"cohereSafetyMode": "LAX"}),
        serde_json::json!({"googleSafetySettings": [{"category": "HARM_CATEGORY_OTHER", "threshold": "OFF"}]}),
    ] {
        assert!(serde_json::from_value::<ModelOptions>(body).is_err());
    }
}

#[test]
fn safety_settings_write_the_provider_spelling() {
    let setting = GoogleSafetySetting {
        category: GoogleHarmCategory::HarmCategoryDangerousContent,
        threshold: GoogleHarmThreshold::HarmBlockThresholdUnspecified,
    };
    assert_eq!(
        serde_json::to_value(setting).expect("setting"),
        serde_json::json!({
            "category": "HARM_CATEGORY_DANGEROUS_CONTENT",
            "threshold": "HARM_BLOCK_THRESHOLD_UNSPECIFIED"
        })
    );
    assert_eq!(ServiceTier::Default.as_str(), "default");
    assert_eq!(CohereSafetyMode::Contextual.as_str(), "CONTEXTUAL");
}

#[test]
fn a_listed_model_carries_its_options() {
    let listed: UserModel = serde_json::from_value(serde_json::json!({
        "providerId": "openai",
        "modelId": "gpt-5",
        "modelOptions": {"maxOutputTokens": 64}
    }))
    .expect("listed model");
    let selected = listed.clone().into_model_info();
    assert_eq!(
        ModelOptions::for_selected(&[listed], &selected).max_output_tokens,
        Some(64)
    );
}

#[test]
fn a_model_missing_from_the_list_has_no_options() {
    let listed: UserModel = serde_json::from_value(serde_json::json!({
        "providerId": "openai",
        "modelId": "gpt-5",
        "modelOptions": {"maxOutputTokens": 64}
    }))
    .expect("listed model");
    let other = ModelInfo {
        provider_id: "anthropic".into(),
        model_id: "gpt-5".into(),
    };
    assert!(ModelOptions::for_selected(&[listed], &other).is_empty());
}
