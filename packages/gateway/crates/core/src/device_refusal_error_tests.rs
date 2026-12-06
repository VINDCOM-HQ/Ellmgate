use axum::body::to_bytes;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};

use crate::device_refusal::DeviceRefusal;
use crate::error::GatewayError;

async fn body_json(response: Response) -> serde_json::Value {
    let bytes = to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap_or_default();
    serde_json::from_slice(&bytes).unwrap_or_default()
}

fn header_code(response: &Response) -> Option<String> {
    response
        .headers()
        .get("x-ellmgate-error-code")
        .and_then(|value| value.to_str().ok())
        .map(str::to_string)
}

#[tokio::test]
async fn each_device_refusal_has_its_status_code_and_fixed_message() {
    for (refusal, status, code) in [
        (
            DeviceRefusal::AssertionInvalid,
            StatusCode::UNAUTHORIZED,
            "device_assertion_invalid",
        ),
        (
            DeviceRefusal::Revoked,
            StatusCode::FORBIDDEN,
            "device_revoked",
        ),
        (
            DeviceRefusal::EnrolledDeviceRequired,
            StatusCode::FORBIDDEN,
            "enrolled_device_required",
        ),
        (
            DeviceRefusal::CheckUnavailable,
            StatusCode::SERVICE_UNAVAILABLE,
            "device_check_unavailable",
        ),
    ] {
        let response = GatewayError::DeviceRefused(refusal).into_response();
        assert_eq!(response.status(), status, "{code}");
        assert_eq!(header_code(&response).as_deref(), Some(code));
        let body = body_json(response).await;
        assert_eq!(body["error"]["code"], code);
        assert_eq!(body["error"]["message"], refusal.message());
        assert_eq!(body["error"]["status"], status.as_u16());
    }
}

#[tokio::test]
async fn the_enrolled_device_message_matches_the_console_and_engine_wording() {
    assert_eq!(
        DeviceRefusal::EnrolledDeviceRequired.message(),
        "This organisation requires an enrolled device. Ask IT to enrol this device."
    );
}

#[tokio::test]
async fn openai_clients_receive_the_device_code_in_the_error_envelope() {
    let response = GatewayError::DeviceRefused(DeviceRefusal::Revoked)
        .into_response_for(crate::error_family::ErrorFamily::OpenAi);
    assert_eq!(header_code(&response).as_deref(), Some("device_revoked"));
    let body = body_json(response).await;
    assert_eq!(body["error"]["code"], "device_revoked");
    assert_eq!(body["error"]["type"], "invalid_request_error");
}

#[tokio::test]
async fn a_device_refusal_never_names_a_reason_beyond_its_code() {
    let response = GatewayError::DeviceRefused(DeviceRefusal::AssertionInvalid).into_response();
    let body = body_json(response).await;
    let keys: Vec<&String> = body["error"]
        .as_object()
        .map(|map| map.keys().collect())
        .unwrap_or_default();
    assert_eq!(keys.len(), 3, "{body}");
}

#[test]
fn every_refusal_reason_is_accepted_by_the_console_schema() {
    let schema = include_str!("../../../../platform-core/src/schemas/gateway-device-refusals.ts");
    let reasons = schema
        .split("export const REASONS = [")
        .nth(1)
        .and_then(|rest| rest.split("] as const").next())
        .unwrap_or_default();
    let console: Vec<&str> = reasons
        .split(',')
        .map(|reason| reason.trim().trim_matches('"'))
        .filter(|reason| !reason.is_empty())
        .collect();
    let gateway = [
        crate::device_refusal::DeviceRefusalReason::Malformed,
        crate::device_refusal::DeviceRefusalReason::StaleTimestamp,
        crate::device_refusal::DeviceRefusalReason::CertInvalid,
        crate::device_refusal::DeviceRefusalReason::CertExpired,
        crate::device_refusal::DeviceRefusalReason::WrongSubject,
        crate::device_refusal::DeviceRefusalReason::BadSignature,
        crate::device_refusal::DeviceRefusalReason::HtuMismatch,
        crate::device_refusal::DeviceRefusalReason::UnknownSigner,
        crate::device_refusal::DeviceRefusalReason::Replayed,
        crate::device_refusal::DeviceRefusalReason::Revoked,
        crate::device_refusal::DeviceRefusalReason::NoDevice,
        crate::device_refusal::DeviceRefusalReason::Asserted,
        crate::device_refusal::DeviceRefusalReason::AttestationStale,
    ];
    assert_eq!(console.len(), gateway.len());
    for reason in gateway {
        assert!(console.contains(&reason.as_str()), "{}", reason.as_str());
        assert_eq!(
            serde_json::to_value(reason).unwrap_or_default(),
            serde_json::Value::String(reason.as_str().to_string())
        );
    }
}

const SHARED: &str =
    include_str!("../../../../platform-core/test/fixtures/enrollment/gateway-device-refusals.json");

#[test]
fn every_refusal_matches_the_wording_the_engine_shows() -> Result<(), Box<dyn std::error::Error>> {
    let fixture: serde_json::Value = serde_json::from_str(SHARED)?;
    let cases = fixture["refusals"].as_array().ok_or("refusals")?;
    let all = [
        DeviceRefusal::AssertionInvalid,
        DeviceRefusal::Revoked,
        DeviceRefusal::EnrolledDeviceRequired,
        DeviceRefusal::CheckUnavailable,
    ];
    assert_eq!(cases.len(), all.len());
    for refusal in all {
        let case = cases
            .iter()
            .find(|case| case["code"] == refusal.code())
            .ok_or("case for code")?;
        assert_eq!(case["status"], u64::from(refusal.status().as_u16()));
        assert_eq!(case["message"], refusal.message());
    }
    Ok(())
}

const EVENTS: &str = include_str!(
    "../../../../platform-core/test/fixtures/enrollment/gateway-device-refusal-events.json"
);

const ALL_REASONS: [crate::device_refusal::DeviceRefusalReason; 13] = [
    crate::device_refusal::DeviceRefusalReason::Malformed,
    crate::device_refusal::DeviceRefusalReason::StaleTimestamp,
    crate::device_refusal::DeviceRefusalReason::CertInvalid,
    crate::device_refusal::DeviceRefusalReason::CertExpired,
    crate::device_refusal::DeviceRefusalReason::WrongSubject,
    crate::device_refusal::DeviceRefusalReason::BadSignature,
    crate::device_refusal::DeviceRefusalReason::HtuMismatch,
    crate::device_refusal::DeviceRefusalReason::UnknownSigner,
    crate::device_refusal::DeviceRefusalReason::Replayed,
    crate::device_refusal::DeviceRefusalReason::Revoked,
    crate::device_refusal::DeviceRefusalReason::NoDevice,
    crate::device_refusal::DeviceRefusalReason::Asserted,
    crate::device_refusal::DeviceRefusalReason::AttestationStale,
];

fn shared_events() -> Result<serde_json::Value, Box<dyn std::error::Error>> {
    Ok(serde_json::from_str(EVENTS)?)
}

fn strings(value: &serde_json::Value) -> Vec<String> {
    value
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default()
}

fn valid_case(
    fixture: &serde_json::Value,
    name: &str,
) -> Result<serde_json::Value, Box<dyn std::error::Error>> {
    fixture["valid"]
        .as_array()
        .and_then(|cases| cases.iter().find(|case| case["name"] == name))
        .map(|case| case["event"].clone())
        .ok_or_else(|| format!("fixture case {name}").into())
}

#[test]
fn the_shared_event_fixture_lists_every_reason_outcome_and_issuer_the_gateway_sends()
-> Result<(), Box<dyn std::error::Error>> {
    use crate::device_refusal::{
        DeviceClientIssuer, DeviceRefusalOutcome, DeviceRefusalReason, MAX_REFUSAL_EVENT_COUNT,
    };
    let fixture = shared_events()?;
    let mut reasons = strings(&fixture["reasons"]);
    reasons.sort();
    let mut gateway: Vec<String> = ALL_REASONS
        .iter()
        .map(|reason| reason.as_str().to_string())
        .collect();
    gateway.sort();
    assert_eq!(reasons, gateway);
    let mut would = strings(&fixture["wouldRefuseReasons"]);
    would.sort();
    let mut policy: Vec<String> = crate::device_refusal::WOULD_REFUSE_REASONS
        .iter()
        .map(|reason| reason.as_str().to_string())
        .collect();
    policy.sort();
    assert_eq!(would, policy);
    for reason in ALL_REASONS {
        assert_eq!(
            reason.can_be_would_refuse(),
            would.iter().any(|name| name == reason.as_str()),
            "{}",
            reason.as_str()
        );
    }
    for reason in [
        DeviceRefusalReason::UnknownSigner,
        DeviceRefusalReason::HtuMismatch,
    ] {
        assert!(reason.can_be_would_refuse(), "{}", reason.as_str());
    }
    assert_eq!(
        strings(&fixture["outcomes"]),
        [
            DeviceRefusalOutcome::Refused,
            DeviceRefusalOutcome::WouldRefuse
        ]
        .iter()
        .map(|outcome| outcome.as_str().to_string())
        .collect::<Vec<_>>()
    );
    assert_eq!(
        strings(&fixture["clientIssuers"]),
        [DeviceClientIssuer::Local, DeviceClientIssuer::Enterprise]
            .iter()
            .map(|issuer| issuer.as_str().to_string())
            .collect::<Vec<_>>()
    );
    assert_eq!(
        fixture["maxCount"].as_u64(),
        Some(u64::from(MAX_REFUSAL_EVENT_COUNT))
    );
    for outcome in [
        DeviceRefusalOutcome::Refused,
        DeviceRefusalOutcome::WouldRefuse,
    ] {
        assert_eq!(serde_json::to_value(outcome)?, outcome.as_str());
    }
    for issuer in [DeviceClientIssuer::Local, DeviceClientIssuer::Enterprise] {
        assert_eq!(serde_json::to_value(issuer)?, issuer.as_str());
    }
    Ok(())
}

fn uuid(text: &str) -> Result<uuid::Uuid, Box<dyn std::error::Error>> {
    Ok(uuid::Uuid::parse_str(text)?)
}

#[test]
fn the_gateway_serialises_events_exactly_as_the_shared_fixture()
-> Result<(), Box<dyn std::error::Error>> {
    use crate::device_refusal::{
        DeviceClientIssuer, DeviceRefusalClient, DeviceRefusalEvent, DeviceRefusalOutcome,
        DeviceRefusalReason,
    };
    let fixture = shared_events()?;
    let user = uuid("a1b2c3d4-0000-4000-8000-00000000a001")?;
    let enrollment = uuid("6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f")?;
    let user_key = uuid("7a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d")?;
    let report = DeviceRefusalEvent {
        user_id: user,
        reason: DeviceRefusalReason::NoDevice,
        enrollment_id: None,
        user_key_id: None,
        occurred_at: "2027-01-15T08:00:00.000Z".to_string(),
        outcome: DeviceRefusalOutcome::WouldRefuse,
        client: Some(DeviceRefusalClient {
            issuer: DeviceClientIssuer::Enterprise,
            client_id: "ellmgate-tui".to_string(),
        }),
        count: 1,
        last_occurred_at: None,
    };
    assert_eq!(
        serde_json::to_value(&report)?,
        valid_case(&fixture, "report-mode admission without a device")?
    );
    let tail = DeviceRefusalEvent {
        user_id: user,
        reason: DeviceRefusalReason::AttestationStale,
        enrollment_id: Some(enrollment),
        user_key_id: Some(user_key),
        occurred_at: "2027-01-15T08:00:01.000Z".to_string(),
        outcome: DeviceRefusalOutcome::Refused,
        client: Some(DeviceRefusalClient {
            issuer: DeviceClientIssuer::Local,
            client_id: "ellmgate-desktop".to_string(),
        }),
        count: 41,
        last_occurred_at: Some("2027-01-15T08:09:59.000Z".to_string()),
    };
    assert_eq!(
        serde_json::to_value(&tail)?,
        valid_case(&fixture, "aggregated enforce refusal of a verified device",)?
    );
    let no_client = DeviceRefusalEvent {
        user_id: user,
        reason: DeviceRefusalReason::Replayed,
        enrollment_id: Some(enrollment),
        user_key_id: Some(user_key),
        occurred_at: "2027-01-15T08:00:00.000Z".to_string(),
        outcome: DeviceRefusalOutcome::Refused,
        client: None,
        count: 1,
        last_occurred_at: None,
    };
    assert_eq!(
        serde_json::to_value(&no_client)?,
        valid_case(&fixture, "single refusal of a caller with no client id",)?
    );
    Ok(())
}

#[test]
fn every_event_carries_its_outcome_and_count() -> Result<(), Box<dyn std::error::Error>> {
    use crate::device_refusal::{DeviceRefusalEvent, DeviceRefusalOutcome, DeviceRefusalReason};
    let single = DeviceRefusalEvent {
        user_id: uuid("a1b2c3d4-0000-4000-8000-00000000a001")?,
        reason: DeviceRefusalReason::Revoked,
        enrollment_id: None,
        user_key_id: None,
        occurred_at: "2027-01-15T08:00:00.000Z".to_string(),
        outcome: DeviceRefusalOutcome::Refused,
        client: None,
        count: 1,
        last_occurred_at: None,
    };
    let json = serde_json::to_value(&single)?;
    assert_eq!(json["outcome"], "refused");
    assert_eq!(json["count"], 1);
    let would = DeviceRefusalEvent {
        outcome: DeviceRefusalOutcome::WouldRefuse,
        count: 2,
        ..single
    };
    let json = serde_json::to_value(&would)?;
    assert_eq!(json["outcome"], "would_refuse");
    assert_eq!(json["count"], 2);
    Ok(())
}
