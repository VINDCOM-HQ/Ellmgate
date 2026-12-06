use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};

use super::*;
use crate::error_family::ErrorFamily;

fn header_of(response: &Response, name: header::HeaderName) -> Option<String> {
    response
        .headers()
        .get(name)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string)
}

fn denial(blocked_until: Option<String>) -> crate::quota::QuotaDenial {
    crate::quota::QuotaDenial {
        name: Some("Team cap".into()),
        kind: crate::quota::QuotaLimitKind::Tokens,
        blocked_until,
    }
}

#[test]
fn quota_exhaustion_is_a_429_with_retry_after_until_the_reset_on_both_wires() {
    let reset = chrono::Utc::now() + chrono::Duration::seconds(120);
    let until = reset.to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    for family in [ErrorFamily::House, ErrorFamily::OpenAi] {
        let response = GatewayError::Forbidden(ForbiddenReason::Quota(denial(Some(until.clone()))))
            .into_response_for(family);
        assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
        let seconds: u64 = header_of(&response, header::RETRY_AFTER)
            .and_then(|value| value.parse().ok())
            .unwrap_or_default();
        assert!((100..=121).contains(&seconds), "{seconds}");
        assert_eq!(
            header_of(
                &response,
                header::HeaderName::from_static("x-ellmgate-error-code")
            )
            .as_deref(),
            Some("quota_exceeded")
        );
    }
}

#[test]
fn quota_without_a_reset_still_answers_retry_after() {
    let response = GatewayError::Forbidden(ForbiddenReason::Quota(denial(None))).into_response();
    assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(
        header_of(&response, header::RETRY_AFTER).as_deref(),
        Some(QUOTA_RETRY_AFTER_UNKNOWN_SECONDS.to_string().as_str())
    );
}

#[tokio::test]
async fn the_openai_quota_body_is_exactly_the_specification_error_object() {
    let response = GatewayError::Forbidden(ForbiddenReason::Quota(denial(Some(
        "2099-01-01T00:00:00Z".into(),
    ))))
    .into_response_for(ErrorFamily::OpenAi);
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap_or_default();
    let body: serde_json::Value = serde_json::from_slice(&bytes).unwrap_or_default();
    let keys: Vec<&String> = body["error"]
        .as_object()
        .map(|error| error.keys().collect())
        .unwrap_or_default();
    assert_eq!(keys, vec!["code", "message", "param", "type"]);
    assert!(body["error"].get("limit").is_none());
}

#[test]
fn every_429_and_503_carries_retry_after() {
    for error in [
        GatewayError::RateLimited,
        GatewayError::BudgetExceeded,
        GatewayError::ProviderRateLimited(None),
        GatewayError::ServiceUnavailable,
        GatewayError::IdentityResolutionUnavailable,
        GatewayError::AdminConsoleUnavailable,
    ] {
        let status = error.status();
        assert!(
            status == StatusCode::TOO_MANY_REQUESTS || status == StatusCode::SERVICE_UNAVAILABLE,
            "{status}"
        );
        for family in [ErrorFamily::House, ErrorFamily::OpenAi] {
            let response = error_clone(&error).into_response_for(family);
            assert!(
                header_of(&response, header::RETRY_AFTER).is_some(),
                "{status} on {family:?} has no Retry-After"
            );
        }
    }
}

fn error_clone(error: &GatewayError) -> GatewayError {
    match error {
        GatewayError::RateLimited => GatewayError::RateLimited,
        GatewayError::BudgetExceeded => GatewayError::BudgetExceeded,
        GatewayError::ProviderRateLimited(wait) => GatewayError::ProviderRateLimited(*wait),
        GatewayError::ServiceUnavailable => GatewayError::ServiceUnavailable,
        GatewayError::IdentityResolutionUnavailable => GatewayError::IdentityResolutionUnavailable,
        _ => GatewayError::AdminConsoleUnavailable,
    }
}

#[test]
fn an_unavailable_console_is_a_503_dependency_failure() {
    assert_eq!(
        GatewayError::AdminConsoleUnavailable.status(),
        StatusCode::SERVICE_UNAVAILABLE
    );
}

#[test]
fn every_401_carries_a_bearer_challenge() {
    let plain = GatewayError::Unauthenticated.into_response();
    assert_eq!(plain.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(
        header_of(&plain, header::WWW_AUTHENTICATE).as_deref(),
        Some(BEARER_CHALLENGE)
    );
    let expired =
        GatewayError::TokenRejected(TokenRejection::Expired).into_response_for(ErrorFamily::OpenAi);
    assert_eq!(
        header_of(&expired, header::WWW_AUTHENTICATE).as_deref(),
        Some(INVALID_TOKEN_CHALLENGE)
    );
    let device =
        GatewayError::DeviceRefused(crate::device_refusal::DeviceRefusal::AssertionInvalid)
            .into_response();
    assert_eq!(device.status(), StatusCode::UNAUTHORIZED);
    assert!(header_of(&device, header::WWW_AUTHENTICATE).is_some());
}

#[test]
fn a_missing_mcp_credential_is_a_403_not_a_gateway_sign_in_failure() {
    let response = GatewayError::McpAuthorizationRequired.into_response();
    assert_eq!(response.status(), StatusCode::FORBIDDEN);
    assert!(header_of(&response, header::WWW_AUTHENTICATE).is_none());
    assert_eq!(
        header_of(
            &response,
            header::HeaderName::from_static("x-ellmgate-error-code")
        )
        .as_deref(),
        Some("mcp_authorization_required")
    );
}

async fn body_of(response: Response) -> String {
    let bytes = axum::body::to_bytes(response.into_body(), 64 * 1024)
        .await
        .unwrap_or_default();
    String::from_utf8_lossy(&bytes).into_owned()
}

fn error_code_header(response: &Response) -> Option<String> {
    header_of(
        response,
        header::HeaderName::from_static("x-ellmgate-error-code"),
    )
}

#[tokio::test]
async fn a_tool_the_integration_key_may_not_use_is_a_coded_403_on_both_wires() {
    for family in [ErrorFamily::House, ErrorFamily::OpenAi] {
        let response =
            GatewayError::Forbidden(ForbiddenReason::ToolNotAllowed).into_response_for(family);
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
        assert_eq!(
            error_code_header(&response).as_deref(),
            Some(TOOL_NOT_ALLOWED_CODE)
        );
        assert!(header_of(&response, header::RETRY_AFTER).is_none());
        let body = body_of(response).await;
        assert!(body.contains(TOOL_NOT_ALLOWED_CODE), "{family:?}: {body}");
        assert!(
            body.contains(TOOL_NOT_ALLOWED_MESSAGE),
            "{family:?}: {body}"
        );
        assert!(!body.contains("allowlist is empty"), "{family:?}: {body}");
    }
}

#[tokio::test]
async fn an_advisor_block_is_a_coded_422_and_never_a_retryable_500() {
    for family in [ErrorFamily::House, ErrorFamily::OpenAi] {
        let response =
            GatewayError::Refused(crate::advisor::ADVISOR_BLOCKED).into_response_for(family);
        assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(
            error_code_header(&response).as_deref(),
            Some(crate::advisor::ADVISOR_BLOCKED_CODE)
        );
        assert!(header_of(&response, header::RETRY_AFTER).is_none());
        let body = body_of(response).await;
        assert!(
            body.contains(crate::advisor::ADVISOR_BLOCKED_CODE),
            "{family:?}: {body}"
        );
        assert!(
            body.contains(crate::advisor::ADVISOR_BLOCKED_MESSAGE),
            "{family:?}: {body}"
        );
    }
}

#[test]
fn a_refusal_reads_as_its_fixed_message() {
    assert_eq!(
        GatewayError::Refused(crate::advisor::ADVISOR_BLOCKED).to_string(),
        crate::advisor::ADVISOR_BLOCKED_MESSAGE
    );
    assert_eq!(
        GatewayError::Refused(crate::service_refusal::PROVIDER_NOT_CONFIGURED).to_string(),
        crate::service_refusal::PROVIDER_NOT_CONFIGURED_MESSAGE
    );
}
