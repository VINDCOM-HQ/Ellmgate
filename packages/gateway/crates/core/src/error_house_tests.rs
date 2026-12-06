use super::*;
use crate::error::{BadRequestInfo, TokenRejection};
use axum::body::to_bytes;

async fn envelope(response: Response) -> (StatusCode, axum::http::HeaderMap, ErrorResponse) {
    let status = response.status();
    let headers = response.headers().clone();
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let decoded = ErrorResponse::decode(&bytes).expect("a house envelope");
    (status, headers, decoded)
}

fn code_header(headers: &axum::http::HeaderMap) -> Option<&str> {
    headers
        .get(ERROR_CODE_HEADER)
        .and_then(|value| value.to_str().ok())
}

#[tokio::test]
async fn native_errors_answer_the_house_envelope_with_the_code_header() {
    let (status, headers, body) =
        envelope(GatewayError::BadRequest(BadRequestInfo::new("secret detail")).into_response())
            .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(code_header(&headers), Some("invalid_request"));
    assert_eq!(body.code(), "invalid_request");
    assert_eq!(body.status(), 400);
    assert!(!body.message().contains("secret detail"));
    assert_eq!(
        headers
            .get(header::CACHE_CONTROL)
            .and_then(|value| value.to_str().ok()),
        Some("no-store")
    );
}

#[tokio::test]
async fn every_native_error_decodes_as_the_shared_envelope() {
    let errors = vec![
        GatewayError::Unauthenticated,
        GatewayError::TokenRejected(TokenRejection::Expired),
        GatewayError::NotFound,
        GatewayError::BudgetExceeded,
        GatewayError::RateLimited,
        GatewayError::ProviderRateLimited(Some(std::time::Duration::from_millis(1500))),
        GatewayError::NotSupported,
        GatewayError::Internal(anyhow::anyhow!("/srv/secret")),
        GatewayError::AdminConsoleUnavailable,
        GatewayError::McpAuthorizationRequired,
        GatewayError::McpServerUnavailable,
        GatewayError::IdentityResolutionUnavailable,
        GatewayError::ProviderUnavailable,
        GatewayError::ProviderTimeout,
        GatewayError::ServiceUnavailable,
        GatewayError::ProviderRejected,
        GatewayError::ContextWindowExceeded,
        GatewayError::ModelNotAvailable,
        GatewayError::PromptTooLargeForPolicy,
        GatewayError::Forbidden(ForbiddenReason::License),
        GatewayError::Forbidden(ForbiddenReason::IpNotAllowed),
        GatewayError::Forbidden(ForbiddenReason::EnterpriseEditionRequired),
    ];
    for error in errors {
        let expected_status = error.status();
        let expected_code = error.house_code();
        let (status, headers, body) = envelope(error.into_response()).await;
        assert_eq!(status, expected_status);
        assert_eq!(body.code(), expected_code);
        assert_eq!(code_header(&headers), Some(expected_code));
        assert_eq!(body.status(), expected_status.as_u16());
        assert!(!body.message().contains("/srv/secret"));
    }
}

#[tokio::test]
async fn provider_rate_limits_carry_retry_after_in_the_body_and_header() {
    let (_, headers, body) = envelope(
        GatewayError::ProviderRateLimited(Some(std::time::Duration::from_millis(1500)))
            .into_response(),
    )
    .await;
    assert_eq!(body.error.retry_after_seconds, Some(2));
    assert_eq!(
        headers
            .get(header::RETRY_AFTER)
            .and_then(|value| value.to_str().ok()),
        Some("2")
    );
}

#[tokio::test]
async fn native_quota_refusal_carries_the_limit_in_details() {
    let denial = crate::quota::QuotaDenial {
        name: Some("Team".into()),
        kind: crate::quota::QuotaLimitKind::Cost,
        blocked_until: Some("2026-10-07T00:00:00Z".into()),
    };
    let (status, headers, body) =
        envelope(GatewayError::Forbidden(ForbiddenReason::Quota(denial)).into_response()).await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(code_header(&headers), Some("quota_exceeded"));
    assert_eq!(body.code(), "quota_exceeded");
    let details = body.error.details.expect("limit details");
    assert_eq!(details["limit"]["name"], "Team");
    assert_eq!(details["limit"]["kind"], "cost");
    assert_eq!(details["limit"]["blockedUntil"], "2026-10-07T00:00:00Z");
}

#[tokio::test]
async fn native_suspension_and_session_expiry_use_their_codes() {
    let (_, _, suspended) =
        envelope(GatewayError::Forbidden(ForbiddenReason::AccountSuspended).into_response()).await;
    assert_eq!(suspended.code(), crate::quota::ACCOUNT_SUSPENDED_CODE);
    let (status, _, expired) =
        envelope(GatewayError::TokenRejected(TokenRejection::SessionExpired).into_response()).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(expired.code(), crate::error::SESSION_EXPIRED_CODE);
    assert_eq!(expired.message(), crate::error::SESSION_EXPIRED_MESSAGE);
    assert_eq!(
        expired.error.details.expect("reason")["reason"],
        crate::error::SESSION_EXPIRED_REASON_ABSOLUTE
    );
    let (_, _, reauth) = envelope(
        GatewayError::TokenRejected(TokenRejection::ReauthenticationRequired).into_response(),
    )
    .await;
    assert_eq!(reauth.code(), crate::error::REAUTHENTICATION_REQUIRED_CODE);
}

#[tokio::test]
async fn generic_responses_follow_the_shared_status_table() {
    let (status, headers, body) =
        envelope(generic_house_response(StatusCode::PAYLOAD_TOO_LARGE)).await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(body.code(), "payload_too_large");
    assert_eq!(code_header(&headers), Some("payload_too_large"));
}

#[tokio::test]
async fn the_openai_format_is_unchanged() {
    let response =
        GatewayError::RateLimited.into_response_for(crate::error_family::ErrorFamily::OpenAi);
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let json: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(json["error"]["type"], "rate_limit_error");
    assert!(ErrorResponse::decode(&bytes).is_none());
}

#[tokio::test]
async fn generic_answers_match_the_shared_fixture_table() {
    let path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../../platform-core/test/fixtures/error-envelope/error-response.json");
    let fixture: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    for case in fixture["genericCodes"].as_array().unwrap() {
        let status = u16::try_from(case["status"].as_u64().unwrap()).unwrap();
        let (_, headers, body) = envelope(generic_house_response(
            StatusCode::from_u16(status).unwrap(),
        ))
        .await;
        assert_eq!(body.code(), case["code"], "status {status}");
        assert_eq!(code_header(&headers), case["code"].as_str());
    }
    for case in fixture["valid"].as_array().unwrap() {
        let decoded: ErrorResponse = serde_json::from_value(case["body"].clone()).unwrap();
        let (_, _, echoed) = envelope(house_response(&decoded)).await;
        assert_eq!(echoed, decoded);
    }
}
