use super::*;
use serde_json::json;

fn status_body() -> String {
    json!({ "data": { "state": "enrolled", "consoleHost": "console.example.com" } }).to_string()
}

fn refusal_body(status: u16, code: &str) -> String {
    json!({ "error": { "code": code, "message": "engine text", "status": status, "retryAfterSeconds": 30 } })
        .to_string()
}

#[test]
fn reads_the_enrolment_status_from_a_200_data_envelope() {
    assert!(matches!(
        EngineReply::from_engine(200, &status_body()),
        EngineReply::Status { ref enrollment } if enrollment.console_host.as_deref() == Some("console.example.com")
    ));
}

#[test]
fn any_other_success_reply_is_unexpected() {
    let prepared = json!({ "data": {
        "flowId": "p1",
        "expiresInSeconds": 600,
        "enrollment": { "state": "pending", "deploymentFingerprint": "0123456789abcdef0123456789abcdef" }
    } })
    .to_string();
    for (status, body) in [
        (201, status_body()),
        (201, prepared),
        (204, String::new()),
        (200, String::from("<html>")),
        (200, json!({ "state": "enrolled" }).to_string()),
        (
            200,
            json!({ "data": { "enrollment": { "state": "enrolled" }, "restartRequired": true } })
                .to_string(),
        ),
        (302, String::new()),
    ] {
        assert_eq!(
            EngineReply::from_engine(status, &body),
            EngineReply::Unexpected,
            "{status} {body}"
        );
    }
}

#[test]
fn a_house_refusal_keeps_its_code_and_retry_hint() {
    assert_eq!(
        EngineReply::from_engine(503, &refusal_body(503, "console_unavailable")),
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
            EngineReply::from_engine(status, &body),
            EngineReply::Unexpected,
            "{status} {body}"
        );
    }
}

#[test]
fn the_reply_crosses_ipc_as_a_kind_tagged_camel_case_union() {
    assert_eq!(
        serde_json::to_value(EngineReply::Unexpected).ok(),
        Some(json!({ "kind": "unexpected" }))
    );
    assert_eq!(
        serde_json::to_value(EngineReply::from_engine(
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
        serde_json::to_value(EngineReply::from_engine(200, &status_body())).ok(),
        Some(
            json!({ "kind": "status", "enrollment": { "state": "enrolled", "consoleHost": "console.example.com" } })
        )
    );
}
