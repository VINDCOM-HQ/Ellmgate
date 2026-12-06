use std::path::PathBuf;

use ellmgate_engine_api::errors::{
    ErrorResponse, MAX_ERROR_BODY_BYTES, error_code_of, generic_code, generic_message,
};
use serde_json::{Value, json};

fn fixture() -> Value {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../platform-core/test/fixtures/error-envelope/error-response.json");
    std::fs::read_to_string(&path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or(Value::Null)
}

fn cases(group: &str) -> Vec<(String, Value)> {
    fixture()[group]
        .as_array()
        .map(|entries| {
            entries
                .iter()
                .map(|case| {
                    (
                        case["name"].as_str().unwrap_or_default().to_string(),
                        case["body"].clone(),
                    )
                })
                .collect()
        })
        .unwrap_or_default()
}

#[test]
fn every_valid_fixture_decodes_and_encodes_unchanged() {
    let valid = cases("valid");
    assert!(valid.len() >= 5);
    for (name, body) in valid {
        let bytes = serde_json::to_vec(&body).unwrap();
        let decoded = ErrorResponse::decode(&bytes).unwrap_or_else(|| panic!("{name} decodes"));
        assert_eq!(serde_json::to_value(&decoded).unwrap(), body, "{name}");
    }
}

#[test]
fn every_invalid_fixture_is_refused() {
    let invalid = cases("invalid");
    assert!(invalid.len() >= 10);
    for (name, body) in invalid {
        let bytes = serde_json::to_vec(&body).unwrap();
        assert!(
            ErrorResponse::decode(&bytes).is_none(),
            "{name} must be refused"
        );
        assert!(
            serde_json::from_value::<ErrorResponse>(body).is_err(),
            "{name} must not deserialise"
        );
    }
}

#[test]
fn generic_codes_match_the_shared_table() {
    for case in fixture()["genericCodes"].as_array().unwrap() {
        let status = u16::try_from(case["status"].as_u64().unwrap()).unwrap();
        assert_eq!(generic_code(status), case["code"], "status {status}");
        let generic = ErrorResponse::generic(status);
        assert_eq!(generic.code(), case["code"]);
        assert_eq!(generic.message(), generic_message(status));
        assert_eq!(generic.status(), status);
    }
}

#[test]
fn request_id_is_set_only_when_present() {
    let error = ErrorResponse::new("not_found", "Not found", 404);
    assert_eq!(error.clone().with_request_id("").error.request_id, None);
    let tagged = error.with_request_id("rq_1");
    assert_eq!(
        serde_json::to_value(&tagged).unwrap(),
        json!({"error": {"code": "not_found", "message": "Not found", "status": 404, "requestId": "rq_1"}})
    );
}

#[test]
fn oversized_bodies_are_not_parsed() {
    let message = "x".repeat(MAX_ERROR_BODY_BYTES);
    let body = ErrorResponse::new("invalid_request", message, 400).to_json_bytes();
    assert!(ErrorResponse::decode(&body).is_none());
}

#[test]
fn the_error_code_comes_from_the_header_then_the_body() {
    let body = ErrorResponse::new("session_busy", "Busy", 409).to_json_bytes();
    assert_eq!(
        error_code_of(Some("quota_exceeded"), &body).as_deref(),
        Some("quota_exceeded")
    );
    assert_eq!(error_code_of(None, &body).as_deref(), Some("session_busy"));
    assert_eq!(
        error_code_of(Some("Not A Code"), &body).as_deref(),
        Some("session_busy")
    );
    assert_eq!(error_code_of(None, br#"{"error":"flat"}"#), None);
}
