use axum::http::{HeaderValue, StatusCode};
use axum::response::IntoResponse;
use serde_json::{Value, json};

use super::*;
use crate::gateway::ERROR_CODE_HEADER;
use crate::managed_overlay::{ManagedState, Provisioned};

fn unapplied(refused: Option<&'static str>) -> ManagedState {
    ManagedState::Managed(Provisioned {
        config: json!({}),
        applied: false,
        refused,
        offline_expired: false,
    })
}

#[test]
fn a_keychain_helper_failure_is_reported_as_an_unavailable_device_key() {
    for (reason, expected) in [
        (
            "keychain_helper_signature_rejected",
            DeviceKeyReason::SignatureRejected,
        ),
        ("keychain_helper_not_found", DeviceKeyReason::NotFound),
        ("keychain_helper_writable", DeviceKeyReason::Untrusted),
        ("keychain_helper_foreign_owner", DeviceKeyReason::Untrusted),
        ("keychain_helper_not_executable", DeviceKeyReason::Untrusted),
        (
            "keychain_helper_not_regular_file",
            DeviceKeyReason::Untrusted,
        ),
        ("keychain_helper_unreadable", DeviceKeyReason::Untrusted),
    ] {
        assert_eq!(
            readiness_of(&unapplied(Some(reason))),
            Readiness::DeviceKeyUnavailable(expected),
            "{reason}"
        );
    }
}

#[test]
fn other_unapplied_configurations_stay_pending() {
    for refused in [
        None,
        Some("integrity_key_unavailable"),
        Some("signature_mismatch"),
        Some("unbound"),
    ] {
        assert_eq!(
            readiness_of(&unapplied(refused)),
            Readiness::Pending,
            "{refused:?}"
        );
    }
    let applied = ManagedState::Managed(Provisioned {
        config: json!({ "model": "provider/model" }),
        applied: true,
        refused: None,
        offline_expired: false,
    });
    assert_eq!(readiness_of(&applied), Readiness::Ready);
}

#[test]
fn an_unavailable_device_key_refuses_before_the_model_is_considered() {
    let catalogue = Catalogue::from_config(&json!({}));
    assert_eq!(
        decide(
            Readiness::DeviceKeyUnavailable(DeviceKeyReason::NotFound),
            &catalogue,
            &[]
        ),
        Some(Refusal::DeviceKeyUnavailable(DeviceKeyReason::NotFound))
    );
}

async fn body_json(response: axum::response::Response) -> Value {
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .expect("body");
    serde_json::from_slice(&bytes).expect("json body")
}

#[tokio::test]
async fn a_device_key_refusal_answers_503_with_its_code_reason_and_header() {
    let refusal = Refusal::DeviceKeyUnavailable(DeviceKeyReason::SignatureRejected);
    let message = refusal.message();
    let response = refusal.into_response();
    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(
        response.headers().get(ERROR_CODE_HEADER),
        Some(&HeaderValue::from_static(DEVICE_KEY_UNAVAILABLE_CODE))
    );
    assert_eq!(
        response.headers().get(axum::http::header::CACHE_CONTROL),
        Some(&HeaderValue::from_static("no-store"))
    );
    assert_eq!(
        body_json(response).await,
        json!({ "error": {
            "code": "device_key_unavailable",
            "message": message,
            "status": 503,
            "details": { "reason": "helper_signature_rejected" },
            "retryAfterSeconds": 5
        } })
    );
}

#[test]
fn a_device_key_refusal_has_a_coded_session_error_with_its_reason() {
    let refusal = Refusal::DeviceKeyUnavailable(DeviceKeyReason::Untrusted);
    assert_eq!(
        refusal.session_error(),
        json!({
            "name": "DeviceKeyUnavailableError",
            "data": {
                "message": refusal.message(),
                "code": "device_key_unavailable",
                "reason": "helper_untrusted"
            }
        })
    );
}

#[test]
fn every_device_key_reason_has_a_distinct_safe_category_and_message() {
    let reasons = [
        DeviceKeyReason::SignatureRejected,
        DeviceKeyReason::NotFound,
        DeviceKeyReason::Untrusted,
    ];
    let categories: std::collections::HashSet<&str> =
        reasons.iter().map(|reason| reason.as_str()).collect();
    assert_eq!(categories.len(), reasons.len());
    for reason in reasons {
        let message = Refusal::DeviceKeyUnavailable(reason).message();
        assert!(message.contains("keychain helper"), "{message}");
        assert!(!message.contains('/'), "{message}");
    }
    assert!(
        Refusal::DeviceKeyUnavailable(DeviceKeyReason::SignatureRejected)
            .message()
            .contains("isn't signed by your organisation's release identity")
    );
}
