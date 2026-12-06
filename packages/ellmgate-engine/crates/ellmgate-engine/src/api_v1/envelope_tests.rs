use axum::http::StatusCode;
use serde_json::json;

use super::*;

fn house_reply(status: StatusCode, body: &serde_json::Value) -> serde_json::Value {
    from_house_reply(status, body.to_string().as_bytes()).body()
}

#[test]
fn a_house_reply_keeps_its_code_details_and_retry() {
    let body = json!({
        "error": {
            "code": "console_unavailable",
            "message": "The admin console is unavailable",
            "status": 503,
            "details": { "dependency": "console" },
            "retryAfterSeconds": 30
        }
    });
    let envelope = house_reply(StatusCode::SERVICE_UNAVAILABLE, &body);
    assert_eq!(envelope["error"]["code"], "console_unavailable");
    assert_eq!(envelope["error"]["status"], 503);
    assert_eq!(envelope["error"]["retryAfterSeconds"], 30);
    assert_eq!(envelope["error"]["details"]["dependency"], "console");
}

#[test]
fn a_legacy_shape_is_not_read_and_gets_the_status_code() {
    for body in [
        json!({ "code": "console_unavailable", "message": "down", "retryAfter": 30 }),
        json!({ "error": "Command not found: x" }),
        json!({ "name": "TurnFailed", "data": { "message": "Command not found: x" } }),
    ] {
        let envelope = house_reply(StatusCode::BAD_REQUEST, &body);
        assert_eq!(envelope["error"]["code"], "invalid_request", "{body}");
        assert_eq!(envelope["error"]["message"], "The request is not valid");
    }
}

#[test]
fn a_house_reply_whose_status_disagrees_is_not_trusted() {
    let body = json!({ "error": { "code": "conflict", "message": "x", "status": 409 } });
    let envelope = house_reply(StatusCode::NOT_FOUND, &body);
    assert_eq!(envelope["error"]["code"], "not_found");
}

#[test]
fn framework_text_is_never_echoed() {
    for (status, code) in [
        (StatusCode::BAD_REQUEST, "invalid_request"),
        (StatusCode::UNAUTHORIZED, "unauthorized"),
        (StatusCode::NOT_FOUND, "not_found"),
        (StatusCode::UNPROCESSABLE_ENTITY, "unprocessable"),
        (StatusCode::FORBIDDEN, "forbidden"),
        (StatusCode::TOO_MANY_REQUESTS, "rate_limited"),
        (StatusCode::BAD_GATEWAY, "upstream_failed"),
        (StatusCode::SERVICE_UNAVAILABLE, "service_unavailable"),
        (StatusCode::GATEWAY_TIMEOUT, "upstream_timeout"),
        (StatusCode::INTERNAL_SERVER_ERROR, "internal_error"),
    ] {
        let envelope = generic(status).body();
        assert_eq!(envelope["error"]["code"], code);
        assert_eq!(envelope["error"]["status"], status.as_u16());
        let raw = from_house_reply(
            status,
            b"Failed to deserialize the JSON body: missing field",
        )
        .body();
        assert_eq!(raw, envelope);
    }
}

#[test]
fn an_unregistered_code_is_replaced_by_the_status_code() {
    let body = json!({ "error": { "code": "made_up", "message": "x", "status": 409 } });
    let envelope = house_reply(StatusCode::CONFLICT, &body);
    assert_eq!(envelope["error"]["code"], "conflict");
}
