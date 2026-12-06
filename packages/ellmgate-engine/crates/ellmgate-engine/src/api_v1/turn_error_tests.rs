use ellmgate_engine_api::turn_error::{TurnErrorCode, TurnErrorDetails};
use serde_json::json;

use super::*;

fn code(error: serde_json::Value) -> TurnErrorCode {
    from_internal(&error).code
}

#[test]
fn every_message_error_name_maps_to_its_v1_code() {
    assert_eq!(
        code(crate::gateway_failure::auth_error(
            crate::gateway_failure::AuthRejection::Expired
        )),
        TurnErrorCode::SessionExpired
    );
    assert_eq!(
        code(
            json!({ "name": "ProviderAuthFailed", "data": { "message": "nope", "providerId": "openai" } })
        ),
        TurnErrorCode::ProviderAuthFailed
    );
    assert_eq!(
        code(json!({ "name": "GatewayTrustError", "data": { "message": "x" } })),
        TurnErrorCode::SignInUntrusted
    );
    assert_eq!(
        code(json!({ "name": "GatewayDeviceProofError", "data": { "message": "x" } })),
        TurnErrorCode::DeviceProofInvalid
    );
    assert_eq!(
        code(json!({ "name": "TurnCancelled", "data": { "message": "aborted" } })),
        TurnErrorCode::Cancelled
    );
    assert_eq!(
        code(json!({ "name": "OutputLimitReached", "data": {} })),
        TurnErrorCode::OutputLimitReached
    );
    assert_eq!(
        code(json!({ "name": "ProviderRequestFailed", "data": { "message": "x" } })),
        TurnErrorCode::UpstreamError
    );
    assert_eq!(
        code(
            json!({ "name": "TurnFailed", "data": { "message": "x", "code": "provider_timeout" } })
        ),
        TurnErrorCode::ProviderTimeout
    );
    assert_eq!(
        code(
            json!({ "name": "ConfigPendingError", "data": { "message": "x", "code": "config_pending" } })
        ),
        TurnErrorCode::ConfigPending
    );
    assert_eq!(
        code(json!({ "name": "ConfigOfflineExpiredError", "data": { "message": "x" } })),
        TurnErrorCode::ConfigOfflineExpired
    );
    assert_eq!(
        code(json!({ "name": "TurnFailed", "data": { "message": "x" } })),
        TurnErrorCode::TurnFailed
    );
}

#[test]
fn an_unknown_internal_code_never_reaches_the_wire() {
    let error = from_internal(&json!({
        "name": "TurnFailed",
        "data": { "message": "raw provider text: secret", "code": "something_new" }
    }));
    assert_eq!(error.code, TurnErrorCode::TurnFailed);
    assert_eq!(error.message, TURN_FAILED_MESSAGE);
    assert_eq!(error.details, None);
}

#[test]
fn upstream_internals_are_never_carried() {
    let error = from_internal(&json!({
        "name": "ProviderRequestFailed",
        "data": {
            "message": "busy",
            "statusCode": 529,
            "isRetryable": true,
            "metadata": { "x-secret": "1" },
            "responseBody": "raw upstream body",
        }
    }));
    assert_eq!(error.retryable, Some(true));
    let wire = serde_json::to_value(&error).unwrap_or_default();
    assert_eq!(wire["details"], json!({ "upstreamStatus": 529 }));
    let text = wire.to_string();
    assert!(!text.contains("x-secret"));
    assert!(!text.contains("raw upstream"));
}

#[test]
fn a_failed_gateway_request_has_fixed_text_and_its_status_in_details() {
    let error = from_internal(&crate::gateway_failure::request_failed(
        reqwest::StatusCode::BAD_GATEWAY,
    ));
    assert_eq!(error.code, TurnErrorCode::UpstreamError);
    assert_eq!(
        error.message,
        crate::gateway_failure::GATEWAY_REQUEST_FAILED_MESSAGE
    );
    assert!(matches!(
        error.details,
        Some(TurnErrorDetails::Upstream(details)) if details.upstream_status == 502
    ));
}

#[test]
fn model_suggestions_move_into_details() {
    let error = from_internal(&json!({
        "name": "ModelNotAvailableError",
        "data": { "message": "x", "suggestions": [{ "providerId": "a", "modelId": "b" }] }
    }));
    assert_eq!(error.code, TurnErrorCode::ModelNotAvailable);
    assert_eq!(
        serde_json::to_value(&error.details).unwrap_or_default(),
        json!({ "suggestions": [{ "providerId": "a", "modelId": "b" }] })
    );
}

#[test]
fn a_heartbeat_block_is_a_license_blocked_turn_with_its_reason() {
    let error = from_internal(&license_blocked(Some(
        ellmgate_engine_api::event_data::UsageBlockedReason::LicenseNotActivated,
    )));
    assert_eq!(error.code, TurnErrorCode::LicenseBlocked);
    assert_eq!(error.retryable, Some(false));
    assert_eq!(
        serde_json::to_value(&error.details).unwrap_or_default(),
        json!({ "reason": "license_not_activated" })
    );
    assert_eq!(error.message, crate::heartbeat::LICENSE_NOT_ACTIVATED_TEXT);
}

#[test]
fn quota_details_are_typed() {
    let error = from_internal(&crate::quota_error::quota_session_error(None, Some(30)));
    assert_eq!(error.code, TurnErrorCode::QuotaExceeded);
    assert_eq!(
        serde_json::to_value(&error.details).unwrap_or_default(),
        json!({ "limit": { "name": null, "kind": "tokens", "blockedUntil": null }, "retryAfterSeconds": 30 })
    );
}

#[test]
fn gateway_limit_refusals_reach_clients_with_their_own_code_and_are_not_retryable() {
    for code in [
        TurnErrorCode::BudgetExceeded,
        TurnErrorCode::RateLimited,
        TurnErrorCode::QuotaExceeded,
    ] {
        let error = from_internal(&coded_failure(code, "refused by a limit"));
        assert_eq!(error.code, code);
        assert_eq!(error.retryable, Some(false), "{code:?}");
        assert_eq!(error.message, "refused by a limit");
    }
}

#[test]
fn gateway_policy_refusals_reach_clients_with_their_own_code_and_are_not_retryable() {
    for code in [
        TurnErrorCode::DlpBlocked,
        TurnErrorCode::AdvisorBlocked,
        TurnErrorCode::AdvisorUnavailable,
        TurnErrorCode::ToolNotAllowed,
    ] {
        let error = from_internal(&coded_failure(code, "refused by policy"));
        assert_eq!(error.code, code);
        assert_eq!(error.retryable, Some(false), "{code:?}");
        assert_eq!(error.message, "refused by policy");
    }
}

#[test]
fn a_disabled_user_refusal_reaches_clients_with_its_own_code_and_is_never_retried() {
    let error = from_internal(&coded_failure(
        TurnErrorCode::UserDisabled,
        crate::gateway_failure::USER_DISABLED_MESSAGE,
    ));
    assert_eq!(error.code, TurnErrorCode::UserDisabled);
    assert_eq!(error.code.as_str(), "user_disabled");
    assert_eq!(error.retryable, Some(false));
    assert_eq!(error.message, crate::gateway_failure::USER_DISABLED_MESSAGE);
    assert!(is_usage_refusal(TurnErrorCode::UserDisabled));
}
