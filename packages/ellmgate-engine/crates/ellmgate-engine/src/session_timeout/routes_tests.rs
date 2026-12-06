use axum::http::{Method, StatusCode, header};
use serde_json::Value;

use super::*;
use crate::api_errors::ERROR_CODE_HEADER;
use crate::route_catalog::{Activity, Expiry, ROUTES, Verb};
use crate::session_timeout::record::ExpiryReason;
use crate::session_timeout::tracker::ReauthReason;

fn method_of(verb: Verb) -> Method {
    match verb {
        Verb::Get => Method::GET,
        Verb::Post => Method::POST,
        Verb::Put => Method::PUT,
        Verb::Patch => Method::PATCH,
        Verb::Delete => Method::DELETE,
    }
}

fn sample(path: &str) -> String {
    path.split('/')
        .map(|segment| {
            if segment.starts_with(':') {
                "sn_1"
            } else {
                segment
            }
        })
        .collect::<Vec<_>>()
        .join("/")
}

#[test]
fn the_catalog_decides_which_operations_lock_after_expiry() {
    for spec in ROUTES {
        let method = method_of(spec.verb);
        assert_eq!(
            locked_when_expired(&method, &sample(spec.path)),
            spec.expiry == Expiry::Locked,
            "{}",
            spec.operation_id
        );
        assert_eq!(
            is_user_action(&method, &sample(spec.path)),
            spec.activity == Activity::UserAction,
            "{}",
            spec.operation_id
        );
    }
    for (method, path) in [
        (Method::GET, "/api/v1/sign-in"),
        (Method::PUT, "/api/v1/sign-in"),
        (Method::POST, "/api/v1/auth/sign-out"),
        (Method::GET, "/api/v1/device-enrollment"),
        (Method::GET, "/api/v1/system/health"),
        (Method::GET, "/api/v1/settings/effective"),
        (Method::GET, "/api/v1/providers"),
        (Method::GET, "/global/health"),
        (Method::POST, "/tui/publish"),
    ] {
        assert!(!locked_when_expired(&method, path), "{method} {path}");
    }
    for path in [
        "/api/v1/sessions",
        "/api/v1/sessions/sn_1/messages",
        "/api/v1/events",
        "/api/v1/events/all",
        "/api/v1/terminals",
        "/api/v1/mcp-servers",
        "/api/v1/memories",
    ] {
        assert!(locked_when_expired(&Method::GET, path), "{path}");
    }
}

#[test]
fn background_work_never_counts_as_activity() {
    for (method, path) in [
        (Method::GET, "/api/v1/sessions"),
        (Method::GET, "/api/v1/events"),
        (Method::PUT, "/api/v1/sign-in"),
        (Method::POST, "/api/v1/auth/sign-out"),
        (Method::POST, "/api/v1/provisioning/applications"),
        (Method::POST, "/api/v1/provisioning/refreshes"),
        (Method::POST, "/api/v1/memories/recall"),
        (Method::POST, "/api/v1/device-enrollment"),
    ] {
        assert!(!is_user_action(&method, path), "{method} {path}");
    }
    for (method, path) in [
        (Method::POST, "/api/v1/sessions"),
        (Method::POST, "/api/v1/sessions/sn_1/turns"),
        (Method::POST, "/api/v1/sessions/sn_1/commands"),
        (Method::POST, "/api/v1/approvals/ap_1/decision"),
        (Method::POST, "/api/v1/terminals"),
    ] {
        assert!(is_user_action(&method, path), "{method} {path}");
    }
}

async fn envelope(
    response: axum::response::Response,
) -> (StatusCode, Option<String>, Option<String>, Value) {
    let status = response.status();
    let cache = response
        .headers()
        .get(header::CACHE_CONTROL)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    let code = response
        .headers()
        .get(ERROR_CODE_HEADER)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    let bytes = axum::body::to_bytes(response.into_body(), 4096)
        .await
        .unwrap_or_default();
    (
        status,
        cache,
        code,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

#[tokio::test]
async fn the_expired_answer_is_a_fixed_coded_no_store_401() {
    for (reason, text) in [
        (ExpiryReason::Idle, "idle"),
        (ExpiryReason::Absolute, "absolute"),
    ] {
        let (status, cache, code, body) = envelope(expired_response(reason)).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(cache.as_deref(), Some("no-store"));
        assert_eq!(code.as_deref(), Some(SESSION_EXPIRED_CODE));
        assert_eq!(body["error"]["code"], SESSION_EXPIRED_CODE);
        assert_eq!(body["error"]["details"]["reason"], text);
        assert_eq!(body["error"]["status"], 401);
    }
}

#[test]
fn the_expiry_event_names_only_the_code_and_reason() {
    assert_eq!(
        expired_event_properties(ExpiryReason::Absolute),
        serde_json::json!({"code": "session_expired", "reason": "absolute"})
    );
    assert_eq!(
        crate::event_kind::EventKind::SignInExpired.name(),
        "sign_in.expired"
    );
}

#[tokio::test]
async fn reauthentication_is_a_distinct_coded_no_store_401() {
    let (status, cache, code, body) = envelope(reauthentication_response(
        ReauthReason::InteractiveSignInRequired,
    ))
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(cache.as_deref(), Some("no-store"));
    assert_eq!(code.as_deref(), Some("reauthentication_required"));
    assert_eq!(body["error"]["code"], "reauthentication_required");
    assert_eq!(
        body["error"]["details"]["reason"],
        "interactive_sign_in_required"
    );
}

#[tokio::test]
async fn only_terminal_creation_needs_a_signed_in_session() {
    assert!(needs_signed_in_session(&Method::POST, "/api/v1/terminals"));
    assert!(needs_signed_in_session(&Method::POST, "/api/v1/terminals/"));
    assert!(!needs_signed_in_session(&Method::GET, "/api/v1/terminals"));
    assert!(!needs_signed_in_session(
        &Method::PATCH,
        "/api/v1/terminals/tm_1"
    ));
    assert!(!needs_signed_in_session(
        &Method::POST,
        "/api/v1/terminalsx"
    ));
    let (status, _, code, _) = envelope(sign_in_required_response()).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(code.as_deref(), Some("sign_in_required"));
}
