use serde_json::json;

use super::*;
use crate::Client;
use crate::client::TurnRequest;
use crate::test_http::within;
use crate::testing::catalog;

fn suggestion(provider: &str, model: &str) -> ModelSuggestion {
    ModelSuggestion {
        provider_id: provider.to_string(),
        model_id: model.to_string(),
    }
}

fn engine_error(status: u16, body: serde_json::Value) -> EngineError {
    crate::client::engine_error(status, None, body.to_string().as_bytes())
}

fn turn_error(value: serde_json::Value) -> TurnError {
    serde_json::from_value(value).expect("turn error")
}

#[test]
fn the_recorded_409_carries_its_suggestions() {
    let error = engine_error(
        409,
        json!({"error":{"code":"model_not_available","message":"That model is not available","status":409,
            "details":{"suggestions":[{"providerId":"anthropic","modelId":"claude-sonnet"}]}}}),
    );
    assert_eq!(
        refusal_from_error(&error),
        Some(TurnRefusal::ModelNotAvailable {
            suggestions: vec![suggestion("anthropic", "claude-sonnet")]
        })
    );
}

#[test]
fn a_refusal_needs_its_own_status() {
    let pending = engine_error(
        503,
        json!({"error":{"code":"config_pending","message":"m","status":503}}),
    );
    assert_eq!(
        refusal_from_error(&pending),
        Some(TurnRefusal::ConfigPending)
    );
    let wrong = engine_error(
        400,
        json!({"error":{"code":"model_not_available","message":"m","status":400}}),
    );
    assert_eq!(refusal_from_error(&wrong), None);
}

#[test]
fn an_offline_expired_configuration_is_its_own_refusal() {
    let expired = engine_error(
        503,
        json!({"error":{"code":"config_offline_expired","message":"m","status":503}}),
    );
    assert_eq!(
        refusal_from_error(&expired),
        Some(TurnRefusal::ConfigOfflineExpired)
    );
    assert_eq!(
        TurnRefusal::ConfigOfflineExpired.code(),
        CONFIG_OFFLINE_EXPIRED_CODE
    );
}

#[test]
fn a_device_key_refusal_keeps_its_reason() {
    let error = engine_error(
        503,
        json!({"error":{"code":"device_key_unavailable","message":"m","status":503,
            "details":{"reason":"helper_signature_rejected"}}}),
    );
    assert_eq!(
        refusal_from_error(&error),
        Some(TurnRefusal::DeviceKeyUnavailable {
            reason: DeviceKeyReason::SignatureRejected
        })
    );
    let typed = turn_error(
        json!({"code":"device_key_unavailable","message":"m","details":{"reason":"helper_not_found"}}),
    );
    assert_eq!(
        classify_turn_error(&typed),
        Some(TurnRefusal::DeviceKeyUnavailable {
            reason: DeviceKeyReason::NotFound
        })
    );
    for reason in [json!("something_new"), json!(42), json!(null)] {
        let wire =
            json!({"code":"device_key_unavailable","message":"m","details":{"reason":reason}});
        assert!(serde_json::from_value::<TurnError>(wire).is_err());
    }
}

#[test]
fn a_suggestion_outside_the_contract_is_refused_on_the_wire() {
    let wire = json!({"code":"model_not_available","message":"x","details":{"suggestions":[{ "providerId": 3 }]}});
    assert!(serde_json::from_value::<TurnError>(wire).is_err());
}

#[test]
fn a_failed_turn_event_exposes_its_refusal() {
    assert_eq!(
        classify_turn_error(&turn_error(
            json!({"code":"model_not_available","message":"x"})
        )),
        Some(TurnRefusal::ModelNotAvailable {
            suggestions: Vec::new()
        })
    );
    assert_eq!(
        classify_turn_error(&turn_error(json!({"code":"quota_exceeded","message":"x"}))),
        None
    );
}

#[test]
fn suggestions_are_capped_then_validated() {
    let many: Vec<serde_json::Value> = (0..15)
        .map(|index| json!({ "providerId": "gateway", "modelId": format!("m{index}") }))
        .collect();
    let mut raw = vec![
        json!({ "providerId": "", "modelId": "x" }),
        json!({ "providerId": "gateway", "modelId": " " }),
        json!({ "providerId": "\u{202e}x", "modelId": "y" }),
    ];
    raw.extend(many);
    let refusal = classify_turn_error(&turn_error(
        json!({"code":"model_not_available","message":"x","details":{"suggestions":raw}}),
    ));
    let Some(TurnRefusal::ModelNotAvailable { suggestions }) = refusal else {
        panic!("expected a model refusal");
    };
    assert_eq!(suggestions.len(), MAX_REFUSAL_SUGGESTIONS - 3);
    assert_eq!(suggestions[0], suggestion("gateway", "m0"));
}

#[test]
fn model_ids_with_control_or_direction_characters_are_never_displayed() {
    assert_eq!(
        bounded_id(Some(&json!(" sonnet "))).as_deref(),
        Some("sonnet")
    );
    let long = "x".repeat(MAX_ID_CHARS + 1);
    for hostile in [
        "son\u{1b}[2Jnet",
        "son\nnet",
        "son\u{202e}net",
        "son\u{2066}net",
        "son\u{7f}net",
        long.as_str(),
    ] {
        assert_eq!(bounded_id(Some(&json!(hostile))), None, "{hostile:?}");
    }
}

fn two_providers() -> Vec<ProviderInfo> {
    catalog(
        &[("gateway", &["sonnet", "haiku"]), ("other", &["b", "a"])],
        &[("gateway", "sonnet"), ("other", "missing")],
    )
}

#[test]
fn a_selection_still_offered_is_kept() {
    assert_eq!(
        two_providers().revalidate_selection(Some(("gateway", "haiku")), None),
        SelectionCheck::Kept
    );
    assert_eq!(
        two_providers().revalidate_selection(None, None),
        SelectionCheck::Kept
    );
}

#[test]
fn a_removed_selection_falls_back_to_the_deployment_default() {
    assert_eq!(
        two_providers().revalidate_selection(Some(("gateway", "opus")), Some("other/b")),
        SelectionCheck::Replaced {
            removed: (String::from("gateway"), String::from("opus")),
            replacement: Some((String::from("other"), String::from("b"))),
        }
    );
    assert_eq!(
        two_providers().revalidate_selection(Some(("gateway", "opus")), Some("retired/x")),
        SelectionCheck::Replaced {
            removed: (String::from("gateway"), String::from("opus")),
            replacement: Some((String::from("gateway"), String::from("sonnet"))),
        }
    );
}

#[test]
fn a_provider_whose_default_is_missing_offers_its_first_model() {
    let list = catalog(&[("other", &["b", "a"])], &[("other", "missing")]);
    assert_eq!(
        list.deployment_default(None),
        Some((String::from("other"), String::from("a")))
    );
}

#[test]
fn an_empty_catalogue_never_wipes_the_selection() {
    assert_eq!(
        catalog(&[], &[]).revalidate_selection(Some(("gateway", "sonnet")), None),
        SelectionCheck::Kept
    );
}

fn refused(error: &anyhow::Error) -> Option<&TurnRefusal> {
    error
        .downcast_ref::<TurnRefused>()
        .map(|refused| &refused.0)
}

fn turn<'a>(mentions: &'a [String]) -> TurnRequest<'a> {
    TurnRequest {
        text: "hi",
        model: Some(("openai", "gpt-x")),
        agent: None,
        variant: None,
        mentions,
    }
}

#[tokio::test]
async fn start_turn_surfaces_the_recorded_model_refusal() {
    let (base, task) = crate::test_http::one_shot(
        409,
        "x-ellmgate-error-code: model_not_available\r\n",
        r#"{"error":{"code":"model_not_available","message":"That model is not available","status":409,"details":{"suggestions":[{"providerId":"anthropic","modelId":"claude-sonnet"}]}}}"#,
    )
    .await;
    let error = within(Client::new(base).start_turn("sn_1", &turn(&[])))
        .await
        .expect_err("refused");
    assert_eq!(
        refused(&error),
        Some(&TurnRefusal::ModelNotAvailable {
            suggestions: vec![suggestion("anthropic", "claude-sonnet")]
        })
    );
    let request = within(task).await.expect("request");
    assert!(request.starts_with("POST /api/v1/sessions/sn_1/turns "));
}

#[tokio::test]
async fn run_command_surfaces_the_recorded_config_pending_refusal() {
    let (base, _task) = crate::test_http::one_shot(
        503,
        "",
        r#"{"error":{"code":"config_pending","message":"Waiting for configuration from your administrator","status":503}}"#,
    )
    .await;
    let error = within(Client::new(base).run_command("sn_1", "review", "", &[]))
        .await
        .expect_err("refused");
    assert_eq!(refused(&error), Some(&TurnRefusal::ConfigPending));
}

#[tokio::test]
async fn an_ordinary_failure_is_not_a_refusal() {
    let (base, _task) = crate::test_http::one_shot(500, "", "{}").await;
    let error = within(Client::new(base).start_turn("sn_1", &turn(&[])))
        .await
        .expect_err("failed");
    assert!(refused(&error).is_none());
}
