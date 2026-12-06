use serde_json::json;

use super::*;
use crate::providers::{ChatMessage, ChatRequest, MessageRole, ProviderExtras};
use gateway_core::request_options::StopSequences;

fn advanced_options_turn(model: &str) -> ChatRequest {
    ChatRequest {
        model: model.into(),
        messages: vec![ChatMessage::text(MessageRole::User, "Say noted.".into())],
        max_tokens: Some(23),
        temperature: Some(0.25),
        top_p: Some(0.5),
        stop: Some(StopSequences::Many(vec!["ZQX-END".into()])),
        ..ChatRequest::default()
    }
}

fn top_k() -> ProviderExtras {
    ProviderExtras {
        top_k: Some(7),
        ..ProviderExtras::default()
    }
}

#[test]
fn haiku_5_5_gets_adaptive_thinking_and_no_sampling_parameters() -> Result<(), ProviderError> {
    let body = build_body_tuned(&advanced_options_turn("claude-haiku-5-5"), &top_k())?;
    assert_eq!(
        body,
        json!({
            "model": "claude-haiku-5-5",
            "messages": [{
                "role": "user",
                "content": [{
                    "type": "text",
                    "text": "Say noted.",
                    "cache_control": {"type": "ephemeral"}
                }]
            }],
            "max_tokens": 23,
            "stream": true,
            "thinking": {"type": "adaptive", "display": "summarized"},
            "stop_sequences": ["ZQX-END"]
        })
    );
    Ok(())
}

#[test]
fn current_generation_families_never_carry_sampling_parameters() -> Result<(), ProviderError> {
    for model in [
        "claude-haiku-5-5",
        "claude-sonnet-5",
        "claude-sonnet-5-5",
        "claude-opus-5",
        "claude-opus-5-5",
        "claude-fable-5-2",
        "claude-mythos-5-1",
        "claude-opus-4-7",
        "claude-opus-4-8",
        "anthropic.claude-opus-5-5",
        "us.anthropic.claude-haiku-5-5-v1:0",
    ] {
        let body = build_body_tuned(&advanced_options_turn(model), &top_k())?;
        for rejected in ["temperature", "top_p", "top_k"] {
            assert!(
                body.get(rejected).is_none(),
                "{model} must not carry {rejected}"
            );
        }
        assert_eq!(body["stop_sequences"], json!(["ZQX-END"]), "{model}");
    }
    Ok(())
}

#[test]
fn later_generations_think_adaptively() {
    for model in [
        "claude-haiku-5-5",
        "claude-sonnet-5",
        "claude-sonnet-5-5",
        "claude-opus-5",
        "claude-opus-5-5",
        "claude-opus-6",
        "claude-fable-5",
        "claude-fable-5-2",
        "claude-mythos-5-2",
        "anthropic.claude-sonnet-5-5",
    ] {
        assert_eq!(thinking_mode(model), ThinkingMode::Adaptive, "{model}");
    }
}

#[test]
fn a_model_without_thinking_keeps_its_sampling_parameters() -> Result<(), ProviderError> {
    let body = build_body_tuned(
        &advanced_options_turn("claude-3-5-haiku-20241022"),
        &top_k(),
    )?;
    assert!(body.get("thinking").is_none());
    assert_eq!(body["temperature"], 0.25);
    assert_eq!(body["top_p"], 0.5);
    assert_eq!(body["top_k"], 7);
    Ok(())
}

#[test]
fn a_claude_4_model_never_gets_both_temperature_and_top_p() -> Result<(), ProviderError> {
    for model in [
        "claude-haiku-4-5",
        "claude-sonnet-4-5-20250929",
        "claude-opus-4-1",
    ] {
        let body = build_body_tuned(&advanced_options_turn(model), &top_k())?;
        assert!(body.get("thinking").is_none(), "{model}");
        assert_eq!(body["temperature"], 0.25, "{model}");
        assert!(body.get("top_p").is_none(), "{model}");
        assert_eq!(body["top_k"], 7, "{model}");
    }
    let top_p_only = ChatRequest {
        temperature: None,
        ..advanced_options_turn("claude-haiku-4-5")
    };
    let body = build_body_tuned(&top_p_only, &ProviderExtras::default())?;
    assert_eq!(body["top_p"], 0.5);
    assert!(body.get("temperature").is_none());
    Ok(())
}
