use axum::http::StatusCode;

use super::{PROVIDER_NOT_CONFIGURED, SERVICE_REFUSAL_RETRY_AFTER_SECONDS, ServiceRefusal};
use crate::error::GatewayError;
use crate::error_family::ErrorFamily;

#[test]
fn an_unavailable_refusal_carries_retry_after() {
    let refusal = ServiceRefusal::new(
        StatusCode::SERVICE_UNAVAILABLE,
        "wiki_unavailable",
        "The wiki is unavailable",
    );
    assert_eq!(refusal.retry_after_seconds(), Some(5));
    let error = GatewayError::Refused(refusal);
    assert_eq!(error.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(error.house_code(), "wiki_unavailable");
    assert_eq!(error.client_message(), "The wiki is unavailable");
    let response = error.into_response_for(ErrorFamily::House);
    assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(
        response
            .headers()
            .get("retry-after")
            .map(|value| value.as_bytes()),
        Some(b"5".as_slice())
    );
    assert_eq!(
        response
            .headers()
            .get("x-ellmgate-error-code")
            .map(|value| value.as_bytes()),
        Some(b"wiki_unavailable".as_slice())
    );
}

#[test]
fn a_not_found_refusal_has_no_retry_after() {
    let refusal = ServiceRefusal::new(
        StatusCode::NOT_FOUND,
        "section_not_found",
        "No such section",
    );
    assert_eq!(refusal.retry_after_seconds(), None);
    assert_eq!(
        GatewayError::Refused(refusal).status(),
        StatusCode::NOT_FOUND
    );
}

#[test]
fn a_refusal_can_name_its_own_retry_after() {
    let refusal = ServiceRefusal::new(StatusCode::CONFLICT, "busy", "busy").retrying_after(1);
    assert_eq!(refusal.retry_after_seconds(), Some(1));
    assert_eq!(refusal.status(), StatusCode::CONFLICT);
    assert_eq!(
        ServiceRefusal::new(StatusCode::CONFLICT, "busy", "busy").retry_after_seconds(),
        None
    );
}

#[test]
fn a_missing_provider_is_a_dependency_refusal_with_retry_after() {
    assert_eq!(
        PROVIDER_NOT_CONFIGURED.status(),
        StatusCode::SERVICE_UNAVAILABLE
    );
    assert_eq!(PROVIDER_NOT_CONFIGURED.code(), "provider_not_configured");
    assert_eq!(
        PROVIDER_NOT_CONFIGURED.retry_after_seconds(),
        Some(SERVICE_REFUSAL_RETRY_AFTER_SECONDS)
    );
    assert!(!PROVIDER_NOT_CONFIGURED.message().contains('{'));
}
