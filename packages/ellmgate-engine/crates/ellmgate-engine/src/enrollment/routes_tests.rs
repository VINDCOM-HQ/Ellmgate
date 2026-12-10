use axum::Router;
use axum::body::Body;
use axum::http::Request;
use axum::routing::{delete as delete_route, get, post};
use ellmgate_engine_api::Data;
use serde_json::{Value, json};
use tower::ServiceExt;

use super::*;
use crate::enrollment::elevation::AssumedCaller;
use crate::enrollment::test_console::{self, Mode, TOKEN};

const START: &str = "/api/v1/device-enrollment/authorizations";
const COMPLETE: &str = "/api/v1/device-enrollment/authorizations/nope/completion";
const CANCEL: &str = "/api/v1/device-enrollment/authorizations/nope";
const CREDENTIAL: &str = "/api/v1/device-enrollment/credential";

fn app(trusted: bool) -> Router {
    Router::new()
        .route("/api/v1/device-enrollment", get(get_status))
        .route(START, post(start))
        .route(
            "/api/v1/device-enrollment/authorizations/:flow_id",
            delete_route(cancel),
        )
        .route(
            "/api/v1/device-enrollment/authorizations/:flow_id/completion",
            post(complete),
        )
        .route(CREDENTIAL, delete_route(delete))
        .layer(axum::extract::DefaultBodyLimit::max(MAX_BODY_BYTES))
        .layer(Extension(TrustedLocalTransport(trusted)))
}

async fn send(trusted: bool, request: Request<Body>) -> (StatusCode, Value) {
    let response = app(trusted).oneshot(request).await.expect("response");
    let status = response.status();
    assert_eq!(
        response
            .headers()
            .get(header::CACHE_CONTROL)
            .and_then(|value| value.to_str().ok()),
        Some("no-store")
    );
    let bytes = axum::body::to_bytes(response.into_body(), 64 * 1024)
        .await
        .expect("body");
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

fn post_json(path: &str, body: &str) -> Request<Body> {
    Request::post(path)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .expect("request")
}

fn deleting(path: &str) -> Request<Body> {
    Request::delete(path).body(Body::empty()).expect("request")
}

#[tokio::test]
async fn enrolment_routes_need_the_authenticated_local_transport_and_no_origin() {
    let (status, body) = send(false, deleting(CANCEL)).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(body["error"]["code"], "local_transport_required");
    for request in [
        Request::get("/api/v1/device-enrollment")
            .body(Body::empty())
            .expect("request"),
        post_json(START, r#"{"link":"ellmgate://enroll"}"#),
        post_json(COMPLETE, r#"{"deploymentFingerprint":"00"}"#),
        deleting(CREDENTIAL),
    ] {
        let (status, _) = send(false, request).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
    }
    let with_origin = Request::post(START)
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::ORIGIN, "https://evil.example.com")
        .body(Body::from(r#"{"link":"ellmgate://enroll"}"#))
        .expect("request");
    let (status, body) = send(true, with_origin).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(body["error"]["code"], "origin_forbidden");
    let (status, body) = send(
        true,
        Request::get("/api/v1/device-enrollment")
            .header(header::ORIGIN, "tauri://localhost")
            .body(Body::empty())
            .expect("request"),
    )
    .await;
    assert_eq!(
        status,
        StatusCode::FORBIDDEN,
        "enrolment stays closed even to origins the engine otherwise allows"
    );
    assert_eq!(body["error"]["code"], "origin_forbidden");
    let (status, body) = send(
        true,
        Request::delete(CREDENTIAL)
            .header(header::ORIGIN, "null")
            .body(Body::empty())
            .expect("request"),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(body["error"]["code"], "origin_forbidden");
}

#[tokio::test]
async fn enrolment_requests_must_be_strict_json() {
    let _caller = AssumedCaller::administrator();
    let form = Request::post(START)
        .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
        .body(Body::from("link=x"))
        .expect("request");
    let (status, body) = send(true, form).await;
    assert_eq!(status, StatusCode::UNSUPPORTED_MEDIA_TYPE);
    assert_eq!(body["error"]["code"], "unsupported_media_type");
    for invalid in [
        "{not json",
        "{}",
        r#"{"action":"prepare","link":"ellmgate://enroll"}"#,
        r#"{"link":"ellmgate://enroll","token":"egt_x"}"#,
        r#"{"consoleUrl":"https://console.example.com"}"#,
        r#"{"link":"ellmgate://enroll","extra":1}"#,
    ] {
        let (status, body) = send(true, post_json(START, invalid)).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{invalid}");
        assert_eq!(body["error"]["code"], "invalid_request", "{invalid}");
    }
    for invalid in [
        "{}",
        r#"{"pendingId":"nope","deploymentFingerprint":"00"}"#,
        r#"{"deploymentFingerprint":"00","extra":1}"#,
    ] {
        let (status, body) = send(true, post_json(COMPLETE, invalid)).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{invalid}");
        assert_eq!(body["error"]["code"], "invalid_request", "{invalid}");
    }
    let oversized = format!(r#"{{"link":"{}"}}"#, "a".repeat(MAX_BODY_BYTES));
    let (status, _) = send(true, post_json(START, &oversized)).await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
}

#[test]
fn a_bad_token_or_unknown_pending_enrolment_reveals_nothing() {
    let _lock = crate::config_get::managed_config_test_lock()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("runtime")
        .block_on(bad_token_or_unknown_pending());
}

async fn bad_token_or_unknown_pending() {
    let _caller = AssumedCaller::administrator();
    let (status, body) = send(
        true,
        post_json(
            START,
            r#"{"consoleUrl":"https://console.example.com","token":"egt_short.x"}"#,
        ),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"]["code"], "invalid_token");
    assert!(!body.to_string().contains("egt_short"));
    let (status, body) = send(
        true,
        post_json(COMPLETE, r#"{"deploymentFingerprint":"00"}"#),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["error"]["code"], "no_pending_enrollment");
    let (status, body) = send(true, deleting(CANCEL)).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["error"]["code"], "no_pending_enrollment");
    let (status, body) = send(
        true,
        deleting("/api/v1/device-enrollment/credential?scope=everything"),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"]["code"], "invalid_request");
}

#[test]
fn a_start_needs_either_a_link_or_a_console_and_token() {
    assert!(matches!(
        target_of(Some(Secret(String::from("ellmgate://enroll"))), None, None),
        Ok(Target::Link(_))
    ));
    assert!(matches!(
        target_of(
            None,
            Some(String::from("https://console.example.com")),
            Some(Secret(String::from("egt_x")))
        ),
        Ok(Target::Token { .. })
    ));
    assert!(target_of(None, None, None).is_err());
    assert!(target_of(Some(Secret(String::new())), Some(String::new()), None).is_err());
}

#[tokio::test]
async fn an_anchor_import_is_not_accepted() {
    let _caller = AssumedCaller::administrator();
    for invalid in [
        r#"{"consoleUrl":"https://console.example.com","anchor":{"v":1}}"#,
        r#"{"consoleUrl":"https://console.example.com","anchor":{"v":1},"pinnedFrom":"k1"}"#,
    ] {
        let (status, body) = send(true, post_json(START, invalid)).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{invalid}");
        assert_eq!(body["error"]["code"], "invalid_request", "{invalid}");
    }
}

async fn reply_of(response: Response) -> (StatusCode, HeaderMap, Value) {
    let status = response.status();
    let headers = response.headers().clone();
    let bytes = axum::body::to_bytes(response.into_body(), 64 * 1024)
        .await
        .expect("body");
    (
        status,
        headers,
        serde_json::from_slice(&bytes).expect("json body"),
    )
}

fn pending_status() -> EnrollmentStatus {
    EnrollmentStatus {
        state: EnrollmentState::Pending,
        console_host: Some(String::from("console.example.com")),
        ..unenrolled()
    }
}

#[tokio::test]
async fn a_started_enrolment_answers_201_with_its_location_and_the_typed_reply() {
    let prepared = EnrollmentPrepared {
        flow_id: String::from("0a1b2c3d"),
        expires_in_seconds: 600,
        enrollment: pending_status(),
    };
    let (status, headers, body) = reply_of(started(prepared.clone())).await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(
        headers.get(header::LOCATION).and_then(|v| v.to_str().ok()),
        Some("/api/v1/device-enrollment/authorizations/0a1b2c3d")
    );
    assert_eq!(
        headers
            .get(header::CACHE_CONTROL)
            .and_then(|v| v.to_str().ok()),
        Some("no-store")
    );
    assert_eq!(
        body,
        json!({
            "data": {
                "flowId": "0a1b2c3d",
                "expiresInSeconds": 600,
                "enrollment": { "state": "pending", "consoleHost": "console.example.com" }
            }
        })
    );
    let parsed: Data<EnrollmentPrepared> = serde_json::from_value(body).expect("typed");
    assert_eq!(parsed.data, prepared);
}

#[tokio::test]
async fn confirmed_and_unenrolled_replies_are_typed_data_envelopes() {
    let (status, headers, body) = reply_of(ok(EnrollmentConfirmed {
        enrollment: pending_status(),
        restart_required: true,
    }))
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        headers
            .get(header::CACHE_CONTROL)
            .and_then(|v| v.to_str().ok()),
        Some("no-store")
    );
    assert_eq!(
        body,
        json!({
            "data": {
                "enrollment": { "state": "pending", "consoleHost": "console.example.com" },
                "restartRequired": true
            }
        })
    );
    let (_, _, body) = reply_of(ok(EnrollmentUnenrolled {
        enrollment: unenrolled(),
        console_notified: false,
    }))
    .await;
    assert_eq!(
        body,
        json!({ "data": { "enrollment": { "state": "unenrolled" }, "consoleNotified": false } })
    );
}

fn serialised<F: std::future::Future<Output = ()>>(work: impl FnOnce() -> F) {
    let _lock = crate::config_get::managed_config_test_lock()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("runtime")
        .block_on(work());
}

fn token_start(console_url: &str) -> Request<Body> {
    post_json(
        START,
        &json!({ "consoleUrl": console_url, "token": TOKEN }).to_string(),
    )
}

const ENROL_REFUSAL: &str =
    "Enrolment needs administrator rights. Ask your IT administrator to enrol this device.";
const UNENROL_REFUSAL: &str =
    "Unenrolling this device needs administrator rights. Ask your IT administrator.";

#[test]
fn a_standard_user_cannot_start_or_complete_an_enrolment() {
    serialised(standard_user_enrolment_is_refused);
}

async fn standard_user_enrolment_is_refused() {
    let _caller = AssumedCaller::standard_user();
    let mock = test_console::start(Mode::Accept).await;
    let (status, body) = send(true, token_start(&mock.url)).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(body["error"]["code"], "elevation_required");
    assert_eq!(body["error"]["message"], ENROL_REFUSAL);
    assert!(!body.to_string().contains(TOKEN));
    let (status, body) = send(true, post_json(START, r#"{"link":"ellmgate://enroll"}"#)).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(body["error"]["code"], "elevation_required");
    let (status, body) = send(
        true,
        post_json(COMPLETE, r#"{"deploymentFingerprint":"00"}"#),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(body["error"]["code"], "elevation_required");
    assert!(
        mock.seen.lock().expect("seen").enroll_bodies.is_empty(),
        "a refused enrolment never reaches the admin console"
    );
}

#[test]
fn a_standard_user_cannot_unenrol_in_either_scope() {
    serialised(standard_user_unenrolment_is_refused);
}

async fn standard_user_unenrolment_is_refused() {
    let _caller = AssumedCaller::standard_user();
    for path in [
        CREDENTIAL,
        "/api/v1/device-enrollment/credential?scope=user",
    ] {
        let (status, body) = send(true, deleting(path)).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{path}");
        assert_eq!(body["error"]["code"], "unenroll_forbidden", "{path}");
        assert_eq!(body["error"]["message"], UNENROL_REFUSAL, "{path}");
    }
    let (status, body) = send(
        true,
        deleting("/api/v1/device-enrollment/credential?scope=machine"),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(body["error"]["code"], "elevation_required");
}

#[test]
fn an_administrator_can_start_and_withdraw_an_enrolment() {
    serialised(administrator_enrolment_reaches_the_console);
}

async fn administrator_enrolment_reaches_the_console() {
    let _caller = AssumedCaller::administrator();
    let mock = test_console::start(Mode::Accept).await;
    let (status, body) = send(true, token_start(&mock.url)).await;
    assert_eq!(status, StatusCode::CREATED, "{body}");
    assert_eq!(body["data"]["enrollment"]["state"], "pending");
    let flow_id = body["data"]["flowId"]
        .as_str()
        .expect("flow id")
        .to_string();
    assert_eq!(mock.seen.lock().expect("seen").enroll_bodies.len(), 1);
    let (status, _) = send(true, deleting(&format!("{START}/{flow_id}"))).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert_eq!(mock.seen.lock().expect("seen").unenroll_proofs.len(), 1);
}

#[test]
fn an_administrator_passes_the_user_scope_unenrol_gate() {
    serialised(administrator_unenrolment_is_answered);
}

async fn administrator_unenrolment_is_answered() {
    let _caller = AssumedCaller::administrator();
    let (status, body) = send(true, deleting(CREDENTIAL)).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert!(body["data"]["enrollment"]["state"].is_string());
}
