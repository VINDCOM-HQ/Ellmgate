use super::*;
use axum::body::to_bytes;
use serde_json::json;

async fn body_json(response: Response) -> serde_json::Value {
    let bytes = to_bytes(response.into_body(), usize::MAX)
        .await
        .expect("body");
    serde_json::from_slice(&bytes).expect("json")
}

#[tokio::test]
async fn native_error_is_the_house_envelope() {
    let response = GatewayError::BadRequest(BadRequestInfo::with_param("must be 1 or more", "n"))
        .into_response();
    let json = body_json(response).await;
    assert_eq!(
        json,
        json!({ "error": {
            "code": "invalid_request",
            "message": "The request is not valid",
            "status": 400,
            "details": { "issues": [{ "path": "n", "message": "must be 1 or more" }] },
        } })
    );
}

#[tokio::test]
async fn openai_error_has_nested_envelope() {
    let response =
        GatewayError::RateLimited.into_response_for(crate::error_family::ErrorFamily::OpenAi);
    let json = body_json(response).await;
    assert_eq!(json["error"]["message"], "too many requests");
    assert_eq!(json["error"]["type"], "rate_limit_error");
    assert_eq!(json["error"]["code"], "rate_limit_exceeded");
}

#[tokio::test]
async fn openai_error_includes_param() {
    let response = GatewayError::BadRequest(BadRequestInfo::with_param("detail", "n"))
        .into_response_for(crate::error_family::ErrorFamily::OpenAi);
    let json = body_json(response).await;
    assert_eq!(json["error"]["param"], "n");
}

#[tokio::test]
async fn mandatory_retrieval_unavailable_sets_ellmgate_error_code_header() {
    let response =
        GatewayError::Forbidden(ForbiddenReason::MandatoryRetrievalUnavailable).into_response();
    assert_eq!(
        response
            .headers()
            .get("x-ellmgate-error-code")
            .and_then(|value| value.to_str().ok()),
        Some("mandatory_retrieval_unavailable")
    );
}

fn cost_denial() -> crate::quota::QuotaDenial {
    crate::quota::QuotaDenial {
        name: Some("Daily spend".into()),
        kind: crate::quota::QuotaLimitKind::Cost,
        blocked_until: Some("2026-10-07T00:00:00Z".into()),
    }
}

async fn assert_quota_contract(response: Response) {
    assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(
        response
            .headers()
            .get("x-ellmgate-error-code")
            .and_then(|value| value.to_str().ok()),
        Some("quota_exceeded")
    );
    assert!(response.headers().get("retry-after").is_some());
    let json = body_json(response).await;
    assert_eq!(
        json,
        json!({ "error": {
            "message": "Usage limit reached",
            "type": "insufficient_quota",
            "param": null,
            "code": "quota_exceeded",
        } })
    );
}

#[tokio::test]
async fn quota_exceeded_openai_wire_uses_the_contract_body_and_header() {
    let response = GatewayError::Forbidden(ForbiddenReason::Quota(cost_denial()))
        .into_response_for(crate::error_family::ErrorFamily::OpenAi);
    assert_quota_contract(response).await;
}

#[tokio::test]
async fn quota_exceeded_native_wire_uses_the_house_envelope_and_header() {
    let response = GatewayError::Forbidden(ForbiddenReason::Quota(cost_denial())).into_response();
    assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(
        error_code_header(&response).as_deref(),
        Some("quota_exceeded")
    );
    let json = body_json(response).await;
    assert_eq!(json["error"]["code"], "quota_exceeded");
    assert_eq!(json["error"]["status"], 429);
    assert!(json["error"]["retryAfterSeconds"].is_u64());
    assert_eq!(json["error"]["details"]["limit"]["name"], "Daily spend");
    assert_eq!(json["error"]["details"]["limit"]["kind"], "cost");
    assert_eq!(
        json["error"]["details"]["limit"]["blockedUntil"],
        "2026-10-07T00:00:00Z"
    );
    assert!(json["error"].get("type").is_none());
}

async fn assert_suspended_contract(response: Response) {
    assert_eq!(response.status(), StatusCode::FORBIDDEN);
    assert_eq!(
        response
            .headers()
            .get("x-ellmgate-error-code")
            .and_then(|v| v.to_str().ok()),
        Some("account_suspended")
    );
    let json = body_json(response).await;
    assert_eq!(
        json,
        json!({
            "error": {
                "code": "account_suspended",
                "type": "permission_error",
                "param": null,
                "message": "Your account has been suspended by your organisation."
            }
        })
    );
}

#[tokio::test]
async fn account_suspended_uses_its_code_on_both_wires() {
    let native = GatewayError::Forbidden(ForbiddenReason::AccountSuspended).into_response();
    assert_eq!(
        error_code_header(&native).as_deref(),
        Some("account_suspended")
    );
    assert_eq!(
        body_json(native).await,
        json!({
            "error": {
                "code": "account_suspended",
                "message": "Your account has been suspended by your organisation.",
                "status": 403
            }
        })
    );
    assert_suspended_contract(
        GatewayError::Forbidden(ForbiddenReason::AccountSuspended)
            .into_response_for(crate::error_family::ErrorFamily::OpenAi),
    )
    .await;
}

#[test]
fn quota_exceeded_codes_are_consistent() {
    let err = GatewayError::Forbidden(ForbiddenReason::Quota(crate::quota::QuotaDenial::default()));
    assert_eq!(err.openai_error_code(), Some("quota_exceeded"));
    assert_eq!(err.ellmgate_error_code(), Some("quota_exceeded"));
    assert_eq!(err.openai_error_type(), "insufficient_quota");
    assert_eq!(err.client_message(), crate::quota::QUOTA_EXCEEDED_MESSAGE);
}

#[tokio::test]
async fn not_supported_uses_openai_code() {
    let response =
        GatewayError::NotSupported.into_response_for(crate::error_family::ErrorFamily::OpenAi);
    let json = body_json(response).await;
    assert_eq!(json["error"]["code"], "not_supported");
}

#[tokio::test]
async fn license_forbidden_sets_license_required_code_header() {
    let err = GatewayError::Forbidden(ForbiddenReason::License);
    assert_eq!(err.status(), StatusCode::FORBIDDEN);
    let response = err.into_response();
    assert_eq!(
        response
            .headers()
            .get("x-ellmgate-error-code")
            .and_then(|value| value.to_str().ok()),
        Some("license_required")
    );
}

#[tokio::test]
async fn a_prompt_blocked_by_content_policy_is_422_content_policy_blocked() {
    let err = GatewayError::Forbidden(ForbiddenReason::ContentPolicy);
    assert_eq!(err.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let response = err.into_response();
    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        response
            .headers()
            .get("x-ellmgate-error-code")
            .and_then(|value| value.to_str().ok()),
        Some("content_policy_blocked")
    );
}

#[tokio::test]
async fn provider_unavailable_is_distinct_from_admin_console_unavailable() {
    assert_eq!(
        GatewayError::ProviderUnavailable.status(),
        StatusCode::BAD_GATEWAY
    );
    let response = GatewayError::ProviderUnavailable
        .into_response_for(crate::error_family::ErrorFamily::OpenAi);
    let json = body_json(response).await;
    assert_eq!(
        json["error"]["message"],
        "the upstream AI provider is temporarily unavailable, please retry"
    );
    assert_eq!(json["error"]["code"], "provider_unavailable");
    assert!(
        !json["error"]["message"]
            .as_str()
            .unwrap()
            .contains("admin console"),
        "a provider timeout must never read back as an admin console problem -- that sends debugging in the wrong direction"
    );
}

#[tokio::test]
async fn identity_resolution_unavailable_is_503_and_never_reads_as_an_auth_failure() {
    let err = GatewayError::IdentityResolutionUnavailable;
    assert_eq!(
        err.status(),
        StatusCode::SERVICE_UNAVAILABLE,
        "a principal that cannot be resolved is an availability failure, not an authentication failure; \
         a 401 sends operators hunting the wrong problem and makes clients re-authenticate pointlessly"
    );
    assert_ne!(err.status(), StatusCode::UNAUTHORIZED);

    let response = err.into_response_for(crate::error_family::ErrorFamily::OpenAi);
    assert_eq!(
        response
            .headers()
            .get("x-ellmgate-error-code")
            .and_then(|value| value.to_str().ok()),
        Some("identity_resolution_unavailable")
    );
    let json = body_json(response).await;
    assert_eq!(json["error"]["code"], "identity_resolution_unavailable");
    assert!(
        !json["error"]["message"]
            .as_str()
            .unwrap()
            .to_lowercase()
            .contains("unauthenticated")
    );
}

#[tokio::test]
async fn context_window_exceeded_uses_the_openai_envelope_with_the_overflow_message() {
    let err = GatewayError::ContextWindowExceeded;
    assert_eq!(err.status(), StatusCode::BAD_REQUEST);
    let response = err.into_response_for(crate::error_family::ErrorFamily::OpenAi);
    assert_eq!(
        response
            .headers()
            .get("x-ellmgate-error-code")
            .and_then(|value| value.to_str().ok()),
        Some("context_length_exceeded")
    );
    let json = body_json(response).await;
    assert_eq!(
        json,
        json!({
            "error": {
                "code": "context_length_exceeded",
                "type": "invalid_request_error",
                "message": CONTEXT_OVERFLOW_MESSAGE,
                "param": null,
            }
        })
    );
}

#[tokio::test]
async fn context_window_exceeded_on_the_native_wire_carries_the_message_and_code() {
    let response = GatewayError::ContextWindowExceeded.into_response();
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    assert_eq!(
        response
            .headers()
            .get("x-ellmgate-error-code")
            .and_then(|value| value.to_str().ok()),
        Some("context_length_exceeded")
    );
    let json = body_json(response).await;
    assert_eq!(json["error"]["message"], CONTEXT_OVERFLOW_MESSAGE);
    assert_eq!(json["error"]["code"], "context_length_exceeded");
    assert_eq!(
        GatewayError::ContextWindowExceeded.to_string(),
        CONTEXT_OVERFLOW_MESSAGE
    );
}

#[tokio::test]
async fn a_prompt_too_large_for_the_content_policy_is_a_413_with_a_clear_message() {
    let err = GatewayError::PromptTooLargeForPolicy;
    assert_eq!(err.status(), StatusCode::PAYLOAD_TOO_LARGE);
    let response = err.into_response_for(crate::error_family::ErrorFamily::OpenAi);
    assert_eq!(response.status(), StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(
        response
            .headers()
            .get("x-ellmgate-error-code")
            .and_then(|value| value.to_str().ok()),
        Some("prompt_too_large_for_policy")
    );
    let json = body_json(response).await;
    assert_eq!(
        json,
        json!({
            "error": {
                "code": "prompt_too_large_for_policy",
                "type": "invalid_request_error",
                "message": PROMPT_TOO_LARGE_FOR_POLICY_MESSAGE,
                "param": null,
            }
        })
    );
    assert!(PROMPT_TOO_LARGE_FOR_POLICY_MESSAGE.starts_with(
        "This message is too large to check against your organisation's content policy."
    ));
}

#[tokio::test]
async fn a_prompt_too_large_for_the_content_policy_on_the_native_wire_keeps_the_message_and_code() {
    let response = GatewayError::PromptTooLargeForPolicy.into_response();
    assert_eq!(response.status(), StatusCode::PAYLOAD_TOO_LARGE);
    let json = body_json(response).await;
    assert_eq!(
        json["error"]["message"],
        PROMPT_TOO_LARGE_FOR_POLICY_MESSAGE
    );
    assert_eq!(json["error"]["code"], "prompt_too_large_for_policy");
}

#[tokio::test]
async fn provider_rejected_is_generic_bad_gateway_with_code_header() {
    assert_eq!(
        GatewayError::ProviderRejected.status(),
        StatusCode::BAD_GATEWAY
    );
    let response =
        GatewayError::ProviderRejected.into_response_for(crate::error_family::ErrorFamily::OpenAi);
    assert_eq!(
        response
            .headers()
            .get("x-ellmgate-error-code")
            .and_then(|value| value.to_str().ok()),
        Some("provider_rejected")
    );
    let json = body_json(response).await;
    assert_eq!(
        json["error"]["message"],
        "the upstream AI provider rejected the request"
    );
    assert_eq!(json["error"]["code"], "provider_rejected");
    assert!(
        !json["error"]["message"]
            .as_str()
            .unwrap()
            .contains("credit")
    );
}

fn error_code_header(response: &Response) -> Option<String> {
    response
        .headers()
        .get("x-ellmgate-error-code")
        .and_then(|value| value.to_str().ok())
        .map(str::to_string)
}

#[tokio::test]
async fn provider_timeout_is_a_504_with_a_stable_code_on_both_wires() {
    assert_eq!(
        GatewayError::ProviderTimeout.status(),
        StatusCode::GATEWAY_TIMEOUT
    );

    let openai =
        GatewayError::ProviderTimeout.into_response_for(crate::error_family::ErrorFamily::OpenAi);
    assert_eq!(
        error_code_header(&openai).as_deref(),
        Some(PROVIDER_TIMEOUT_CODE)
    );
    let json = body_json(openai).await;
    assert_eq!(json["error"]["code"], PROVIDER_TIMEOUT_CODE);
    assert_eq!(json["error"]["message"], PROVIDER_TIMEOUT_MESSAGE);

    let native = GatewayError::ProviderTimeout.into_response();
    assert_eq!(
        error_code_header(&native).as_deref(),
        Some(PROVIDER_TIMEOUT_CODE)
    );
    let json = body_json(native).await;
    assert_eq!(json["error"]["message"], PROVIDER_TIMEOUT_MESSAGE);
    assert_eq!(json["error"]["code"], PROVIDER_TIMEOUT_CODE);
}

#[tokio::test]
async fn provider_unavailable_now_carries_its_code_header() {
    let response = GatewayError::ProviderUnavailable.into_response();
    assert_eq!(
        error_code_header(&response).as_deref(),
        Some("provider_unavailable")
    );
    let json = body_json(response).await;
    assert_eq!(json["error"]["code"], "provider_unavailable");
}

#[tokio::test]
async fn an_expired_token_is_a_401_that_says_so_without_leaking_detail() {
    let err = GatewayError::TokenRejected(TokenRejection::Expired);
    assert_eq!(err.status(), StatusCode::UNAUTHORIZED);
    let response = err.into_response();
    assert_eq!(
        error_code_header(&response).as_deref(),
        Some(TOKEN_EXPIRED_CODE)
    );
    let json = body_json(response).await;
    assert_eq!(
        json,
        json!({ "error": { "code": TOKEN_EXPIRED_CODE, "message": "unauthenticated", "status": 401 } })
    );
}

#[tokio::test]
async fn an_untrusted_token_is_a_401_with_its_own_code() {
    let err = GatewayError::TokenRejected(TokenRejection::Untrusted);
    assert_eq!(err.status(), StatusCode::UNAUTHORIZED);
    let response = err.into_response_for(crate::error_family::ErrorFamily::OpenAi);
    assert_eq!(
        error_code_header(&response).as_deref(),
        Some(TOKEN_UNTRUSTED_CODE)
    );
    let json = body_json(response).await;
    assert_eq!(json["error"]["code"], TOKEN_UNTRUSTED_CODE);
    assert_eq!(json["error"]["message"], "unauthenticated");
}

#[tokio::test]
async fn a_token_that_lives_too_long_is_a_401_with_its_own_code() {
    let err = GatewayError::TokenRejected(TokenRejection::LifetimeExceeded);
    assert_eq!(err.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(
        TokenRejection::LifetimeExceeded.code(),
        "token_lifetime_exceeded"
    );
    let response = err.into_response();
    assert_eq!(
        error_code_header(&response).as_deref(),
        Some(TOKEN_LIFETIME_EXCEEDED_CODE)
    );
    let json = body_json(response).await;
    assert_eq!(
        json,
        json!({ "error": { "code": TOKEN_LIFETIME_EXCEEDED_CODE, "message": "unauthenticated", "status": 401 } })
    );
}

#[tokio::test]
async fn a_sender_constraint_refusal_is_a_401_with_a_dpop_challenge_on_both_wires() {
    for (reason, code) in [
        (TokenRejection::DpopBindingInvalid, DPOP_INVALID_TOKEN_CODE),
        (TokenRejection::DpopProofInvalid, DPOP_INVALID_PROOF_CODE),
    ] {
        assert_eq!(reason.code(), code);
        for family in [
            crate::error_family::ErrorFamily::House,
            crate::error_family::ErrorFamily::OpenAi,
        ] {
            let response = GatewayError::TokenRejected(reason).into_response_for(family);
            assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
            let challenge = response
                .headers()
                .get(axum::http::header::WWW_AUTHENTICATE)
                .and_then(|value| value.to_str().ok())
                .map(str::to_string);
            assert_eq!(
                challenge,
                Some(format!(r#"DPoP error="{code}", algs="ES256 EdDSA""#))
            );
        }
    }
}

#[tokio::test]
async fn a_missing_or_invalid_device_proof_is_a_401_with_a_bare_bearer_challenge() {
    let reason = TokenRejection::DeviceProofInvalid;
    assert_eq!(reason.code(), DEVICE_PROOF_INVALID_CODE);
    assert_eq!(DEVICE_PROOF_INVALID_CODE, "device_proof_invalid");
    assert_eq!(reason.dpop_challenge(), None);
    for family in [
        crate::error_family::ErrorFamily::House,
        crate::error_family::ErrorFamily::OpenAi,
    ] {
        let response = GatewayError::TokenRejected(reason).into_response_for(family);
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        assert_eq!(
            error_code_header(&response).as_deref(),
            Some(DEVICE_PROOF_INVALID_CODE)
        );
        assert_eq!(
            response
                .headers()
                .get(axum::http::header::WWW_AUTHENTICATE)
                .and_then(|value| value.to_str().ok()),
            Some(BEARER_CHALLENGE)
        );
    }
}

#[test]
fn other_token_refusals_carry_a_bearer_challenge_not_a_dpop_one() {
    let response = GatewayError::TokenRejected(TokenRejection::Expired).into_response();
    assert_eq!(
        response
            .headers()
            .get(axum::http::header::WWW_AUTHENTICATE)
            .and_then(|value| value.to_str().ok()),
        Some(INVALID_TOKEN_CHALLENGE)
    );
}

#[tokio::test]
async fn model_not_available_is_a_400_with_a_stable_code_and_the_model_param_on_the_openai_wire() {
    let err = GatewayError::ModelNotAvailable;
    assert_eq!(err.status(), StatusCode::BAD_REQUEST);
    let response = err.into_response_for(crate::error_family::ErrorFamily::OpenAi);
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    assert_eq!(
        error_code_header(&response).as_deref(),
        Some(MODEL_NOT_AVAILABLE_CODE)
    );
    let json = body_json(response).await;
    assert_eq!(
        json,
        json!({
            "error": {
                "code": MODEL_NOT_AVAILABLE_CODE,
                "type": "invalid_request_error",
                "message": MODEL_NOT_AVAILABLE_MESSAGE,
                "param": "model",
            }
        })
    );
}

#[tokio::test]
async fn model_not_available_on_the_native_wire_carries_the_message_and_code() {
    let response = GatewayError::ModelNotAvailable.into_response();
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    assert_eq!(
        error_code_header(&response).as_deref(),
        Some(MODEL_NOT_AVAILABLE_CODE)
    );
    let json = body_json(response).await;
    assert_eq!(
        json,
        json!({ "error": { "code": MODEL_NOT_AVAILABLE_CODE, "message": MODEL_NOT_AVAILABLE_MESSAGE, "status": 400 } })
    );
}

#[test]
fn model_not_available_message_is_distinct_from_a_generic_bad_request() {
    assert_eq!(MODEL_NOT_AVAILABLE_CODE, "model_not_available");
    assert_ne!(
        GatewayError::ModelNotAvailable.client_message(),
        GatewayError::BadRequest(BadRequestInfo::new("x")).client_message()
    );
    assert_eq!(
        GatewayError::ModelNotAvailable.to_string(),
        MODEL_NOT_AVAILABLE_MESSAGE
    );
}

#[tokio::test]
async fn a_plain_unauthenticated_rejection_stays_generic() {
    let response = GatewayError::Unauthenticated.into_response();
    assert_eq!(
        error_code_header(&response).as_deref(),
        Some("unauthorized")
    );
    let json = body_json(response).await;
    assert_eq!(
        json,
        json!({ "error": { "code": "unauthorized", "message": "unauthenticated", "status": 401 } })
    );
}

async fn assert_session_response(
    rejection: TokenRejection,
    family: crate::error_family::ErrorFamily,
    expected: serde_json::Value,
) {
    let err = GatewayError::TokenRejected(rejection);
    assert_eq!(err.status(), StatusCode::UNAUTHORIZED);
    let response = err.into_response_for(family);
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(
        error_code_header(&response).as_deref(),
        Some(rejection.code())
    );
    assert_eq!(
        response
            .headers()
            .get(axum::http::header::CACHE_CONTROL)
            .and_then(|value| value.to_str().ok()),
        Some("no-store")
    );
    assert_eq!(body_json(response).await, expected);
}

#[tokio::test]
async fn an_expired_session_carries_its_code_on_every_wire() {
    assert_eq!(TokenRejection::SessionExpired.code(), "session_expired");
    assert_session_response(
        TokenRejection::SessionExpired,
        crate::error_family::ErrorFamily::House,
        json!({ "error": {
            "code": SESSION_EXPIRED_CODE,
            "message": SESSION_EXPIRED_MESSAGE,
            "status": 401,
            "details": { "reason": "absolute" },
        }}),
    )
    .await;
    assert_session_response(
        TokenRejection::SessionExpired,
        crate::error_family::ErrorFamily::OpenAi,
        json!({ "error": {
            "message": SESSION_EXPIRED_MESSAGE,
            "type": "invalid_request_error",
            "param": null,
            "code": SESSION_EXPIRED_CODE,
        }}),
    )
    .await;
}

#[tokio::test]
async fn a_bearer_that_must_reauthenticate_carries_its_code_on_every_wire() {
    assert_eq!(
        TokenRejection::ReauthenticationRequired.code(),
        "reauthentication_required"
    );
    assert_session_response(
        TokenRejection::ReauthenticationRequired,
        crate::error_family::ErrorFamily::House,
        json!({ "error": {
            "code": REAUTHENTICATION_REQUIRED_CODE,
            "message": REAUTHENTICATION_REQUIRED_MESSAGE,
            "status": 401,
        }}),
    )
    .await;
    assert_session_response(
        TokenRejection::ReauthenticationRequired,
        crate::error_family::ErrorFamily::OpenAi,
        json!({ "error": {
            "message": REAUTHENTICATION_REQUIRED_MESSAGE,
            "type": "invalid_request_error",
            "param": null,
            "code": REAUTHENTICATION_REQUIRED_CODE,
        }}),
    )
    .await;
}

#[tokio::test]
async fn a_provider_rate_limit_passes_through_as_429_with_retry_after() {
    let response = GatewayError::ProviderRateLimited(Some(std::time::Duration::from_millis(2_500)))
        .into_response_for(crate::error_family::ErrorFamily::OpenAi);
    assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(
        response
            .headers()
            .get(axum::http::header::RETRY_AFTER)
            .and_then(|value| value.to_str().ok()),
        Some("3")
    );
    let json = body_json(response).await;
    assert_eq!(json["error"]["type"], "rate_limit_error");
    assert_eq!(json["error"]["code"], "rate_limit_exceeded");
}

#[test]
fn a_provider_rate_limit_without_a_hint_sends_the_default_retry_after() {
    let response = GatewayError::ProviderRateLimited(None)
        .into_response_for(crate::error_family::ErrorFamily::OpenAi);
    assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(
        response
            .headers()
            .get(axum::http::header::RETRY_AFTER)
            .and_then(|value| value.to_str().ok()),
        Some(DEPENDENCY_RETRY_AFTER_SECONDS.to_string().as_str())
    );
}

#[tokio::test]
async fn the_openai_error_body_matches_the_http_envelope() {
    for error in [
        || GatewayError::ProviderTimeout,
        || GatewayError::ProviderUnavailable,
        || GatewayError::ContextWindowExceeded,
        || GatewayError::BadRequest(BadRequestInfo::with_param("detail", "n")),
        || GatewayError::Forbidden(ForbiddenReason::AccountSuspended),
        || GatewayError::Forbidden(ForbiddenReason::Quota(cost_denial())),
    ] {
        let body = serde_json::to_value(error().openai_error_body()).expect("envelope");
        let http =
            body_json(error().into_response_for(crate::error_family::ErrorFamily::OpenAi)).await;
        assert_eq!(body, http);
        assert!(body["error"]["message"].is_string(), "{body}");
    }
}

#[test]
fn the_openai_error_envelope_carries_every_spec_field() {
    let body = serde_json::to_value(openai_error_envelope("m", "server_error", None, Some("c")))
        .expect("envelope");
    assert_eq!(
        body,
        json!({ "error": { "message": "m", "type": "server_error", "param": null, "code": "c" } })
    );
}

#[test]
fn fixed_client_messages_carry_no_em_or_en_dash() {
    for error in [
        GatewayError::Forbidden(ForbiddenReason::License),
        GatewayError::Forbidden(ForbiddenReason::ContentPolicy),
        GatewayError::Forbidden(ForbiddenReason::EnterpriseEditionRequired),
    ] {
        let message = error.client_message();
        assert!(
            !message.contains('\u{2014}') && !message.contains('\u{2013}'),
            "{message}"
        );
    }
}
