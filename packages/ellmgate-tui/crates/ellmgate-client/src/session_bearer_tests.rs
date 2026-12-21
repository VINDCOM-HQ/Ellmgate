use serde_json::json;

use super::*;
use crate::client::engine_error;
use crate::test_http::{one_shot, within};

fn failure(status: u16, body: serde_json::Value) -> SessionBearerError {
    bearer_failure(&engine_error(status, None, body.to_string().as_bytes()))
}

fn envelope(code: &str, status: u16) -> serde_json::Value {
    json!({"error":{"code":code,"message":"server text is never shown","status":status}})
}

#[test]
fn sign_in_statuses_map_to_distinct_failures() {
    assert_eq!(
        failure(401, envelope("unauthorized", 401)),
        SessionBearerError::Invalid
    );
    assert_eq!(
        failure(502, envelope("console_misconfigured", 502)),
        SessionBearerError::UntrustedConsole
    );
    assert_eq!(
        failure(500, envelope("internal_error", 500)),
        SessionBearerError::RequestFailed
    );
    assert_eq!(
        failure(409, envelope("conflict", 409)),
        SessionBearerError::IdentityMismatch
    );
    assert_eq!(
        failure(503, envelope("console_unavailable", 503)),
        SessionBearerError::StorageUnavailable
    );
    assert_eq!(
        failure(401, envelope("reauthentication_required", 401)),
        SessionBearerError::ReauthenticationRequired
    );
    assert!(
        !SessionBearerError::UntrustedConsole
            .to_string()
            .contains("credential")
    );
    assert_eq!(
        SessionBearerError::Invalid.remedy(),
        "Restart Ellmgate and sign in again."
    );
}

#[test]
fn the_recorded_revocation_reports_its_remedy() {
    let body = json!({"error":{"code":"enrollment_revoked","message":"This device's enrolment was revoked.","status":403,"details":{"enrollment":{"state":"revoked"}}}});
    let error = failure(403, body);
    assert_eq!(error, SessionBearerError::EnrollmentRevoked);
    assert_eq!(
        error.message(),
        "This device's enrolment was revoked by your administrator. Ask IT to re-enrol it."
    );
    assert_eq!(
        failure(403, envelope("enrolled_device_required", 403)).message(),
        "This organisation requires an enrolled device. Ask IT to enrol this device."
    );
    assert_eq!(
        failure(403, envelope("local_transport_required", 403)),
        SessionBearerError::RequestFailed
    );
}

#[test]
fn a_deployment_mismatch_names_only_a_safe_console_host() {
    let named = json!({"error":{"code":"deployment_mismatch","message":"ignored","status":409,
        "details":{"consoleHost":"console.example.com:8443"}}});
    let error = failure(409, named);
    assert_eq!(
        error.message(),
        "This device is enrolled with a different Ellmgate deployment (console.example.com:8443). Ask your IT administrator to re-enrol it for this organisation."
    );
    let hostile = json!({"error":{"code":"deployment_mismatch","message":"ignored","status":409,
        "details":{"consoleHost":"evil.example\u{1b}[2J"}}});
    assert_eq!(
        failure(409, hostile),
        SessionBearerError::DeploymentMismatch { console_host: None }
    );
}

#[test]
fn a_console_that_does_not_recognise_the_device_says_so_and_names_it() {
    let named = json!({"error":{"code":"device_not_recognised","message":"ignored","status":409,
        "details":{"consoleHost":"localhost:5000"}}});
    let error = failure(409, named);
    assert_eq!(
        error,
        SessionBearerError::DeviceNotRecognised {
            console_host: Some(String::from("localhost:5000"))
        }
    );
    assert_eq!(
        error.message(),
        "The admin console at localhost:5000 does not recognise this device's enrolment; the device may have been unenrolled, or the console was replaced by a different deployment. Ask your IT administrator to re-enrol it for this organisation."
    );
    assert!(!error.requires_sign_in());
    assert_eq!(error.audit_code(), "device_not_recognised");
    let unnamed =
        json!({"error":{"code":"device_not_recognised","message":"ignored","status":409}});
    assert_eq!(
        failure(409, unnamed),
        SessionBearerError::DeviceNotRecognised { console_host: None }
    );
}

const SIGN_IN_STATUS: &str = r#"{"data":{"signedIn":true,"sessionAssurance":"idp_auth_time","policyVerified":true,"idleTimeoutMinutes":30,"absoluteTimeoutHours":12,"deploymentSessionAssurance":"idp_auth_time"}}"#;

#[tokio::test]
async fn a_sign_in_hand_off_without_its_status_is_refused() {
    let (url, task) = one_shot(204, "", "").await;
    let outcome =
        within(Client::new(url).set_session_bearer("eyJhbGciOiJSUzI1NiJ9.e30.sig", true, None))
            .await;
    assert_eq!(outcome, Err(SessionBearerError::RequestFailed));
    within(task).await.expect("request");
}

#[tokio::test]
async fn the_sign_in_hand_off_matches_the_recorded_exchange() {
    let (url, task) = one_shot(200, "", SIGN_IN_STATUS).await;
    within(Client::new(url).set_session_bearer(
        "eyJhbGciOiJSUzI1NiJ9.e30.sig",
        true,
        Some(1_794_879_000),
    ))
    .await
    .expect("signed in");
    let request = within(task).await.expect("request");
    assert!(request.starts_with("PUT /api/v1/sign-in "));
    assert!(request.contains("x-ellmgate-client: tui/"));
    assert!(request.contains(r#""bearer":"eyJhbGciOiJSUzI1NiJ9.e30.sig""#));
    assert!(request.contains(r#""agentType":"tui""#));
    assert!(request.contains(r#""interactive":true"#));
}

#[tokio::test]
async fn ending_a_session_asks_the_engine_to_sign_out_with_the_reason() {
    let (url, task) = one_shot(204, "", "").await;
    within(Client::new(url).end_session(SessionEnd::IdpRefused))
        .await
        .expect("ended");
    let request = within(task).await.expect("request");
    assert!(request.starts_with("DELETE /api/v1/sign-in?endReason=idp_refused "));
    assert!(!request.contains("bearer"));
}

#[tokio::test]
async fn a_user_sign_out_sends_the_signed_out_reason() {
    let (url, task) = one_shot(204, "", "").await;
    within(Client::new(url).end_session(SessionEnd::SignedOut))
        .await
        .expect("signed out");
    let request = within(task).await.expect("request");
    assert!(request.starts_with("DELETE /api/v1/sign-in?endReason=signed_out "));
}

#[tokio::test]
async fn the_recorded_reauthentication_refusal_needs_a_fresh_sign_in() {
    let (url, _task) = one_shot(
        401,
        "",
        r#"{"error":{"code":"reauthentication_required","message":"Sign in again so your organisation's session limits can be applied.","status":401}}"#,
    )
    .await;
    let error = within(Client::new(url).set_session_bearer("a.b.c", false, None))
        .await
        .expect_err("refused");
    assert!(error.requires_sign_in());
}

#[test]
fn every_failure_has_a_distinct_audit_code_that_is_never_free_text() {
    let failures = [
        SessionBearerError::Invalid,
        SessionBearerError::UntrustedConsole,
        SessionBearerError::IdentityMismatch,
        SessionBearerError::DeploymentMismatch {
            console_host: Some(String::from("console.example.com")),
        },
        SessionBearerError::DeviceNotRecognised { console_host: None },
        SessionBearerError::EnrollmentRevoked,
        SessionBearerError::EnrolledDeviceRequired,
        SessionBearerError::SessionExpired,
        SessionBearerError::ReauthenticationRequired,
        SessionBearerError::StorageUnavailable,
        SessionBearerError::RequestFailed,
    ];
    let codes: std::collections::HashSet<&str> = failures
        .iter()
        .map(SessionBearerError::audit_code)
        .collect();
    assert_eq!(codes.len(), failures.len());
    for code in codes {
        assert!(
            ellmgate_engine_api::client_audit::ClientAuditReason::parse(code).is_ok(),
            "{code}"
        );
        assert!(!code.contains("console.example.com"));
    }
}
