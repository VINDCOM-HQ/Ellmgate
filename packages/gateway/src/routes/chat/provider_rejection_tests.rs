use axum::http::StatusCode;
use ellmgate_gateway_api::turn_failure::TurnFailureCode;
use gateway_core::error_family::ErrorFamily;
use gateway_core::service_refusal::PROVIDER_REQUEST_REJECTED_MESSAGE;

use super::map_provider_err;
use super::streaming::{gateway_failure_code, provider_failure_code};
use crate::error::GatewayError;
use crate::providers::ProviderError;
use crate::providers::upstream_error::{ErrorDialect, UpstreamError, UpstreamRejection};

const RAW_PROVIDER_BODY: &str = r#"{"error":{"message":"Model accounts/fireworks/models/glm-5p3 does not support image input. Key fw_3ZsecretKEY at https://api.fireworks.ai/inference/v1/chat/completions","type":"invalid_request_error","code":"invalid_request_error"}}"#;

const LEAK_MARKERS: [&str; 4] = [
    "fw_3ZsecretKEY",
    "https://api.fireworks.ai",
    "accounts/fireworks",
    "does not support image input",
];

fn upstream_refusal(status: StatusCode) -> ProviderError {
    UpstreamRejection::new(
        status,
        None,
        UpstreamError::parse(ErrorDialect::OpenAi, RAW_PROVIDER_BODY.as_bytes()),
    )
    .into_provider_error("openai")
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

#[test]
fn an_upstream_client_refusal_becomes_a_closed_provider_rejection() {
    for status in [
        StatusCode::BAD_REQUEST,
        StatusCode::PAYLOAD_TOO_LARGE,
        StatusCode::UNSUPPORTED_MEDIA_TYPE,
        StatusCode::UNPROCESSABLE_ENTITY,
    ] {
        let provider_error = upstream_refusal(status);
        assert!(matches!(provider_error, ProviderError::Rejected));
        let mapped = map_provider_err(&provider_error);
        assert_eq!(mapped.status(), StatusCode::BAD_REQUEST);
        assert_eq!(
            mapped.ellmgate_error_code(),
            Some("provider_request_rejected")
        );
        assert_eq!(
            mapped.openai_error_code(),
            Some("provider_request_rejected")
        );
        assert_eq!(mapped.client_message(), PROVIDER_REQUEST_REJECTED_MESSAGE);
    }
}

#[test]
fn a_rejection_reaches_turn_frames_with_the_actionable_message() {
    let provider_error = upstream_refusal(StatusCode::BAD_REQUEST);
    let code = provider_failure_code(&provider_error);
    assert_eq!(code, TurnFailureCode::ProviderRejected);
    assert_eq!(code.message(), PROVIDER_REQUEST_REJECTED_MESSAGE);
    assert_eq!(
        gateway_failure_code(&map_provider_err(&provider_error)),
        TurnFailureCode::ProviderRejected
    );
}

#[tokio::test]
async fn the_house_reply_carries_no_provider_detail() {
    let response = map_provider_err(&upstream_refusal(StatusCode::BAD_REQUEST))
        .into_response_for(ErrorFamily::House);
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    assert_eq!(
        response
            .headers()
            .get("x-ellmgate-error-code")
            .and_then(|value| value.to_str().ok()),
        Some("provider_request_rejected")
    );
    let body = body_text(response).await;
    assert!(body.contains("The model provider rejected this request."));
    assert_no_leak(&body);
}

#[tokio::test]
async fn the_openai_reply_carries_no_provider_detail() {
    let response = map_provider_err(&upstream_refusal(StatusCode::BAD_REQUEST))
        .into_response_for(ErrorFamily::OpenAi);
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    let body = body_text(response).await;
    assert!(body.contains("provider_request_rejected"));
    assert_no_leak(&body);
}

#[test]
fn a_rejection_never_fails_over() {
    let mapped: GatewayError = map_provider_err(&upstream_refusal(StatusCode::BAD_REQUEST));
    assert_eq!(
        super::failover::classify_gateway_error_for_failover(&mapped),
        "provider_bad_request"
    );
}

#[test]
fn other_upstream_statuses_keep_their_mapping() {
    assert!(matches!(
        upstream_refusal(StatusCode::NOT_FOUND),
        ProviderError::Upstream(_)
    ));
    assert!(matches!(
        upstream_refusal(StatusCode::UNAUTHORIZED),
        ProviderError::Unauthorized
    ));
    assert!(matches!(
        upstream_refusal(StatusCode::BAD_GATEWAY),
        ProviderError::Unavailable
    ));
}
