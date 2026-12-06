use super::*;
use serde_json::json;

const FINGERPRINT: &str = "0123456789abcdef0123456789abcdef";

fn status_body() -> String {
    json!({ "data": { "state": "enrolled", "consoleHost": "console.example.com" } }).to_string()
}

fn refusal_body(status: u16, code: &str) -> String {
    json!({ "error": { "code": code, "message": "engine text", "status": status, "retryAfterSeconds": 30 } })
        .to_string()
}

#[test]
fn each_operation_reads_only_its_own_success_reply() {
    assert!(matches!(
        EngineReply::from_engine(Expected::Status, 200, &status_body()),
        EngineReply::Status { ref enrollment } if enrollment.console_host.as_deref() == Some("console.example.com")
    ));
    assert_eq!(
        EngineReply::from_engine(Expected::Cancelled, 204, ""),
        EngineReply::Cancelled
    );
    let prepared = json!({ "data": {
        "flowId": "p1",
        "expiresInSeconds": 600,
        "enrollment": { "state": "pending", "deploymentFingerprint": FINGERPRINT }
    } })
    .to_string();
    assert!(matches!(
        EngineReply::from_engine(Expected::Prepared, 201, &prepared),
        EngineReply::Prepared { ref prepared } if prepared.flow_id == "p1"
    ));
    let unenrolled =
        json!({ "data": { "enrollment": { "state": "unenrolled" }, "consoleNotified": true } })
            .to_string();
    assert!(matches!(
        EngineReply::from_engine(Expected::Unenrolled, 200, &unenrolled),
        EngineReply::Unenrolled { ref unenrolled } if unenrolled.console_notified
    ));
}

#[test]
fn a_success_status_the_operation_does_not_answer_is_unexpected() {
    for (expected, status, body) in [
        (Expected::Prepared, 200, status_body()),
        (Expected::Status, 201, status_body()),
        (Expected::Cancelled, 200, status_body()),
        (Expected::Status, 200, String::from("<html>")),
        (
            Expected::Status,
            200,
            json!({ "state": "enrolled" }).to_string(),
        ),
        (Expected::Confirmed, 200, status_body()),
    ] {
        assert_eq!(
            EngineReply::from_engine(expected, status, &body),
            EngineReply::Unexpected,
            "{expected:?} {status} {body}"
        );
    }
}

#[test]
fn a_house_refusal_keeps_its_code_and_retry_hint() {
    assert_eq!(
        EngineReply::from_engine(
            Expected::Status,
            503,
            &refusal_body(503, "console_unavailable")
        ),
        EngineReply::Refused {
            refusal: EnrollmentRefusal {
                status: 503,
                code: String::from("console_unavailable"),
                retry_after_seconds: Some(30),
            }
        }
    );
}

#[test]
fn a_refusal_that_is_not_a_matching_house_envelope_is_unexpected() {
    for (status, body) in [
        (409, refusal_body(400, "fingerprint_mismatch")),
        (409, json!({ "code": "fingerprint_mismatch" }).to_string()),
        (502, String::new()),
    ] {
        assert_eq!(
            EngineReply::from_engine(Expected::Status, status, &body),
            EngineReply::Unexpected,
            "{status} {body}"
        );
    }
}

#[test]
fn the_reply_crosses_ipc_as_a_kind_tagged_camel_case_union() {
    assert_eq!(
        serde_json::to_value(EngineReply::Cancelled).ok(),
        Some(json!({ "kind": "cancelled" }))
    );
    assert_eq!(
        serde_json::to_value(EngineReply::no_pending()).ok(),
        Some(
            json!({ "kind": "refused", "refusal": { "status": 409, "code": "no_pending_enrollment" } })
        )
    );
    assert_eq!(
        serde_json::to_value(EngineReply::from_engine(
            Expected::Status,
            503,
            &refusal_body(503, "console_unavailable")
        ))
        .ok(),
        Some(json!({
            "kind": "refused",
            "refusal": { "status": 503, "code": "console_unavailable", "retryAfterSeconds": 30 }
        }))
    );
    assert_eq!(
        serde_json::to_value(EngineReply::from_engine(
            Expected::Status,
            200,
            &status_body()
        ))
        .ok(),
        Some(
            json!({ "kind": "status", "enrollment": { "state": "enrolled", "consoleHost": "console.example.com" } })
        )
    );
}
