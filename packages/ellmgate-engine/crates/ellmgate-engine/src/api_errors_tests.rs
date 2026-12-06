use std::collections::BTreeSet;

use axum::http::{StatusCode, header};
use axum::response::IntoResponse;
use serde_json::{Map, Value, json};

use super::*;

async fn body_of(response: Response) -> Value {
    let bytes = axum::body::to_bytes(response.into_body(), 64 * 1024)
        .await
        .unwrap_or_default();
    serde_json::from_slice(&bytes).unwrap_or(Value::Null)
}

fn header_of(response: &Response, name: &str) -> Option<String> {
    response
        .headers()
        .get(name)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string)
}

#[test]
fn every_code_is_unique_lower_snake_case_with_fixed_text() {
    let codes: BTreeSet<&str> = ErrorCode::ALL.iter().map(|code| code.as_str()).collect();
    assert_eq!(codes.len(), ErrorCode::ALL.len());
    for code in ErrorCode::ALL {
        let text = code.as_str();
        assert!(
            text.bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte == b'_'),
            "{text}"
        );
        assert!(!code.message().is_empty(), "{text}");
        assert!(
            code.status().is_client_error() || code.status().is_server_error(),
            "{text}"
        );
    }
}

#[test]
fn the_codes_keep_their_documented_statuses() {
    assert_eq!(ErrorCode::NotFound.status(), StatusCode::NOT_FOUND);
    assert_eq!(ErrorCode::InvalidId.status(), StatusCode::BAD_REQUEST);
    assert_eq!(
        ErrorCode::InvalidWorkspace.status(),
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        ErrorCode::PayloadTooLarge.status(),
        StatusCode::PAYLOAD_TOO_LARGE
    );
    assert_eq!(ErrorCode::OriginForbidden.status(), StatusCode::FORBIDDEN);
    assert_eq!(ErrorCode::StorageLocked.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(ErrorCode::SessionExpired.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(
        ErrorCode::ClientApiUnsupported.status(),
        StatusCode::CONFLICT
    );
    assert_eq!(
        ErrorCode::EngineUpdateRequired.status(),
        StatusCode::CONFLICT
    );
    assert_eq!(
        ErrorCode::InternalError.status(),
        StatusCode::INTERNAL_SERVER_ERROR
    );
}

#[tokio::test]
async fn every_code_renders_the_envelope_with_its_header_and_no_store() {
    for code in ErrorCode::ALL {
        let response = ApiError::new(*code).into_response();
        assert_eq!(response.status(), code.status());
        assert_eq!(
            header_of(&response, ERROR_CODE_HEADER).as_deref(),
            Some(code.as_str())
        );
        assert_eq!(
            header_of(&response, header::CACHE_CONTROL.as_str()).as_deref(),
            Some("no-store")
        );
        let waits = matches!(
            code.status(),
            StatusCode::TOO_MANY_REQUESTS | StatusCode::SERVICE_UNAVAILABLE
        );
        assert_eq!(
            header_of(&response, header::RETRY_AFTER.as_str()),
            waits.then(|| DEFAULT_RETRY_AFTER_SECONDS.to_string())
        );
        assert_eq!(
            header_of(&response, header::WWW_AUTHENTICATE.as_str()).is_some(),
            code.status() == StatusCode::UNAUTHORIZED,
            "{}",
            code.as_str()
        );
        let mut expected = json!({
            "error": {
                "code": code.as_str(),
                "message": code.message(),
                "status": code.status().as_u16(),
            }
        });
        if waits {
            expected["error"]["retryAfterSeconds"] = json!(DEFAULT_RETRY_AFTER_SECONDS);
        }
        assert_eq!(body_of(response).await, expected);
    }
}

#[test]
fn a_sign_in_refusal_challenges_for_the_bearer_and_a_serve_credential_refusal_for_basic() {
    assert_eq!(challenge_for(ErrorCode::Unauthorized), ENGINE_CHALLENGE);
    assert_eq!(challenge_for(ErrorCode::NotSignedIn), SIGN_IN_CHALLENGE);
    assert_eq!(challenge_for(ErrorCode::SignInRequired), SIGN_IN_CHALLENGE);
    assert_eq!(
        challenge_for(ErrorCode::SessionExpired),
        EXPIRED_SIGN_IN_CHALLENGE
    );
}

#[tokio::test]
async fn details_and_retry_after_are_carried_when_present() {
    let mut details = Map::new();
    details.insert("resource".into(), json!("session"));
    let response = ApiError::new(ErrorCode::NotFound)
        .with_details(details)
        .with_retry_after(30)
        .into_response();
    assert_eq!(
        header_of(&response, header::RETRY_AFTER.as_str()).as_deref(),
        Some("30")
    );
    assert_eq!(
        body_of(response).await,
        json!({
            "error": {
                "code": "not_found",
                "message": "Not found",
                "status": 404,
                "details": { "resource": "session" },
                "retryAfterSeconds": 30,
            }
        })
    );
}

#[tokio::test]
async fn respond_builds_the_same_response_as_the_error_value() {
    let mut details = Map::new();
    details.insert("field".into(), json!("sessionId"));
    let response = respond(ErrorCode::InvalidId, Some(details.clone()));
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    assert_eq!(
        body_of(response).await,
        ApiError::new(ErrorCode::InvalidId)
            .with_details(details)
            .body()
    );
    assert_eq!(
        ApiError::new(ErrorCode::InvalidId).code(),
        ErrorCode::InvalidId
    );
}

#[test]
fn the_envelope_never_carries_paths_versions_or_traces() {
    for code in ErrorCode::ALL {
        let text = ApiError::new(*code).body().to_string();
        for forbidden in ["/", "\\", "panicked", "stack", "rustc", "sqlite"] {
            assert!(
                !text.to_lowercase().contains(forbidden),
                "{} leaks {forbidden}",
                code.as_str()
            );
        }
    }
}
