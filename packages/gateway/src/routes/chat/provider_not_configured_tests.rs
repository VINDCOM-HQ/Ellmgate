use axum::http::StatusCode;
use ellmgate_gateway_api::turn_failure::TurnFailureCode;
use gateway_core::error_family::ErrorFamily;
use gateway_core::service_refusal::PROVIDER_NOT_CONFIGURED_MESSAGE;

use super::failover::{
    FailoverConfig, FailoverDecisionInput, FallbackPolicyCheck,
    classify_gateway_error_for_failover, classify_primary_failure, evaluate_failover_route_policy,
};
use super::map_provider_err;
use super::streaming::{gateway_failure_code, provider_failure_code};
use crate::error::GatewayError;
use crate::providers::ProviderError;

const REASONS: [&str; 5] = [
    "provider base_url host not permitted",
    "bedrock credential is empty",
    "vertex credential must be service-account JSON",
    "azure requires base_url (e.g. https://RES.openai.azure.com)",
    "provider base_url required",
];

const LEAK_MARKERS: [&str; 6] = [
    "base_url",
    "credential",
    "service-account",
    "bedrock",
    "azure",
    "issues",
];

fn not_configured(reason: &'static str) -> ProviderError {
    ProviderError::NotConfigured(reason)
}

async fn body_text(response: axum::response::Response) -> String {
    let bytes = axum::body::to_bytes(response.into_body(), 64 * 1024)
        .await
        .unwrap_or_default();
    String::from_utf8_lossy(&bytes).into_owned()
}

fn assert_no_leak(text: &str) {
    for marker in LEAK_MARKERS {
        assert!(!text.contains(marker), "{marker} leaked into {text}");
    }
}

fn header<'a>(response: &'a axum::response::Response, name: &str) -> Option<&'a str> {
    response
        .headers()
        .get(name)
        .and_then(|value| value.to_str().ok())
}

fn failover_config() -> FailoverConfig {
    FailoverConfig::from_json_str(
        r#"{
          "enabled": true,
          "tenantId": "11111111-1111-4111-8111-111111111111",
          "surface": "chat_completions_nonstream",
          "match": { "requestedModelId": "gpt-4o" },
          "primary": { "providerId": "openai", "modelId": "gpt-4o" },
          "fallbacks": [{ "providerId": "azure-openai", "modelId": "gpt-4o" }],
          "failoverOn": ["provider_timeout", "provider_unavailable", "provider_5xx", "provider_network"],
          "policyId": "failover-policy-chat-nonstream-v1"
        }"#,
    )
    .expect("valid config")
}

#[test]
fn a_configuration_failure_maps_to_a_generic_503() {
    for reason in REASONS {
        let mapped = map_provider_err(&not_configured(reason));
        assert_eq!(mapped.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(mapped.house_code(), "provider_not_configured");
        assert_eq!(
            mapped.ellmgate_error_code(),
            Some("provider_not_configured")
        );
        assert_eq!(mapped.openai_error_code(), Some("provider_not_configured"));
        assert_eq!(mapped.openai_error_type(), "api_error");
        assert_eq!(mapped.client_message(), PROVIDER_NOT_CONFIGURED_MESSAGE);
        assert_eq!(mapped.openai_error_param(), None);
    }
}

#[test]
fn the_generic_message_names_no_configuration() {
    assert_eq!(
        PROVIDER_NOT_CONFIGURED_MESSAGE,
        "The model provider is not available. Contact your administrator."
    );
}

#[tokio::test]
async fn the_house_reply_carries_no_configuration_detail() {
    for reason in REASONS {
        let response =
            map_provider_err(&not_configured(reason)).into_response_for(ErrorFamily::House);
        assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(
            header(&response, "x-ellmgate-error-code"),
            Some("provider_not_configured")
        );
        assert_eq!(header(&response, "cache-control"), Some("no-store"));
        for value in response.headers().values() {
            assert_no_leak(value.to_str().unwrap_or_default());
        }
        let body = body_text(response).await;
        assert!(body.contains(PROVIDER_NOT_CONFIGURED_MESSAGE), "{body}");
        assert!(body.contains("\"provider_not_configured\""), "{body}");
        assert!(!body.contains(reason), "{body}");
        assert_no_leak(&body);
    }
}

#[tokio::test]
async fn the_openai_reply_carries_no_configuration_detail() {
    for reason in REASONS {
        let response =
            map_provider_err(&not_configured(reason)).into_response_for(ErrorFamily::OpenAi);
        assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(
            header(&response, "x-ellmgate-error-code"),
            Some("provider_not_configured")
        );
        assert_eq!(header(&response, "cache-control"), Some("no-store"));
        let body = body_text(response).await;
        let parsed: serde_json::Value = serde_json::from_str(&body).expect("json body");
        assert_eq!(parsed["error"]["code"], "provider_not_configured");
        assert_eq!(parsed["error"]["type"], "api_error");
        assert_eq!(parsed["error"]["message"], PROVIDER_NOT_CONFIGURED_MESSAGE);
        assert!(!body.contains(reason), "{body}");
        assert_no_leak(&body);
    }
}

#[test]
fn stream_error_frames_carry_only_the_generic_failure() {
    for reason in REASONS {
        let error = not_configured(reason);
        let code = provider_failure_code(&error);
        assert_eq!(code, TurnFailureCode::ProviderNotConfigured);
        assert_eq!(code.message(), PROVIDER_NOT_CONFIGURED_MESSAGE);
        assert_eq!(
            gateway_failure_code(&map_provider_err(&error)),
            TurnFailureCode::ProviderNotConfigured
        );
        let openai_frame =
            serde_json::to_string(&map_provider_err(&error).openai_error_body()).expect("json");
        assert!(openai_frame.contains("provider_not_configured"));
        assert!(!openai_frame.contains(reason), "{openai_frame}");
        assert_no_leak(&openai_frame);
    }
}

#[test]
fn a_misconfigured_primary_fails_over_like_an_unavailable_one() {
    let mapped = map_provider_err(&not_configured("bedrock credential is empty"));
    assert_eq!(
        classify_gateway_error_for_failover(&mapped),
        classify_gateway_error_for_failover(&GatewayError::ProviderUnavailable)
    );
    let failure_class = classify_primary_failure(&Err(mapped));
    assert_eq!(failure_class, "provider_unavailable");

    let config = failover_config();
    let decision = evaluate_failover_route_policy(FailoverDecisionInput {
        config: &config,
        surface: "chat_completions_nonstream",
        requested_provider_id: "openai",
        requested_model_id: "gpt-4o",
        requested_model_family: None,
        primary: &config.primary,
        ordered_fallbacks: &config.fallbacks,
        attempt_number: 1,
        last_failure_class: failure_class,
        failure_code: None,
        failed_route: &config.primary,
        fallback_candidate: config.fallbacks.first(),
        fallback_policy_check: FallbackPolicyCheck::Allowed,
    });
    assert!(decision.allow, "{decision:?}");
    let next = decision.next_attempt.expect("next attempt");
    assert_eq!(next.provider_id, "azure-openai");
}

#[test]
fn without_a_fallback_the_caller_gets_the_503() {
    let mapped = map_provider_err(&not_configured("bedrock credential is empty"));
    let config = failover_config();
    let decision = evaluate_failover_route_policy(FailoverDecisionInput {
        config: &config,
        surface: "chat_completions_nonstream",
        requested_provider_id: "openai",
        requested_model_id: "gpt-4o",
        requested_model_family: None,
        primary: &config.primary,
        ordered_fallbacks: &config.fallbacks,
        attempt_number: 1,
        last_failure_class: classify_gateway_error_for_failover(&mapped),
        failure_code: None,
        failed_route: &config.primary,
        fallback_candidate: None,
        fallback_policy_check: FallbackPolicyCheck::Allowed,
    });
    assert!(!decision.allow);
    assert_eq!(mapped.status(), StatusCode::SERVICE_UNAVAILABLE);
}

#[test]
fn genuine_caller_mistakes_stay_bad_requests() {
    let mapped = map_provider_err(&ProviderError::BadRequest(
        "titan embeddings accept at most 256 inputs per request".into(),
    ));
    assert_eq!(mapped.status(), StatusCode::BAD_REQUEST);
    assert_eq!(mapped.house_code(), "invalid_request");
    assert_eq!(
        classify_gateway_error_for_failover(&mapped),
        "provider_bad_request"
    );
    assert_eq!(
        GatewayError::ModelNotAvailable.status(),
        StatusCode::BAD_REQUEST
    );
}
