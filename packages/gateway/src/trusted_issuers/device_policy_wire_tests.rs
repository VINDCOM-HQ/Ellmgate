use serde_json::Value;

use super::{WireDevicePolicy, parse_document};
use crate::device_policy::{DevicePolicy, IssuerKind, PolicyMode};

type TestResult = Result<(), Box<dyn std::error::Error>>;

const FIXTURE: &str =
    include_str!("../../../platform-core/test/fixtures/enrollment/gateway-device-policy.json");

fn cases(kind: &str) -> Result<Vec<(String, Value)>, Box<dyn std::error::Error>> {
    let fixture: Value = serde_json::from_str(FIXTURE)?;
    let list = fixture[kind].as_array().ok_or("cases")?;
    Ok(list
        .iter()
        .map(|case| {
            (
                case["name"].as_str().unwrap_or_default().to_string(),
                case["value"].clone(),
            )
        })
        .collect())
}

fn document(device_policy: Option<Value>) -> Vec<u8> {
    let mut body = serde_json::json!({
        "revision": "b".repeat(64),
        "issuers": [{
            "kind": "local",
            "issuer": "https://console.example.com",
            "audiences": ["ellmgate-gateway"],
            "jwks": { "keys": [{ "kty": "EC", "crv": "P-256", "x": "AAAA", "y": "BBBB", "kid": "k1" }] },
            "tenantDirectoryId": null,
            "tenantClaim": "tid",
            "userIdClaim": null,
            "allowedClientIds": null
        }]
    });
    if let Some(policy) = device_policy {
        body["devicePolicy"] = policy;
    }
    serde_json::to_vec(&body).unwrap_or_default()
}

#[test]
fn every_valid_fixture_policy_is_accepted_by_the_gateway() -> TestResult {
    for (name, value) in cases("valid")? {
        let wire: WireDevicePolicy =
            serde_json::from_value(value.clone()).map_err(|error| format!("{name}: {error}"))?;
        assert!(wire.policy().is_ok(), "{name}");
        assert!(parse_document(&document(Some(value))).is_ok(), "{name}");
    }
    Ok(())
}

#[test]
fn every_invalid_fixture_policy_rejects_the_whole_document() -> TestResult {
    for (name, value) in cases("invalid")? {
        let accepted = serde_json::from_value::<WireDevicePolicy>(value.clone())
            .ok()
            .is_some_and(|wire| wire.policy().is_ok());
        assert!(!accepted, "{name}");
        assert!(parse_document(&document(Some(value))).is_err(), "{name}");
    }
    Ok(())
}

fn mode_named(name: &str) -> Option<PolicyMode> {
    match name {
        "enforce" => Some(PolicyMode::Enforce),
        "report" => Some(PolicyMode::Report),
        _ => None,
    }
}

#[test]
fn every_fixture_shape_selects_the_mode_the_console_meant() -> TestResult {
    let fixture: Value = serde_json::from_str(FIXTURE)?;
    for case in fixture["modes"].as_array().ok_or("modes")? {
        let name = case["name"].as_str().unwrap_or_default();
        let parsed = parse_document(&document(Some(case["value"].clone())))?;
        let expected = mode_named(case["mode"].as_str().unwrap_or_default());
        assert_eq!(parsed.device_policy().mode(), expected, "{name}");
    }
    Ok(())
}

#[test]
fn every_document_the_console_emits_is_accepted_with_its_mode() -> TestResult {
    let fixture: Value = serde_json::from_str(FIXTURE)?;
    for case in fixture["console"].as_array().ok_or("console")? {
        let name = case["name"].as_str().unwrap_or_default();
        let emitted = case["devicePolicy"].clone();
        let policy = if emitted.is_null() {
            parse_document(&document(None))?.device_policy()
        } else {
            parse_document(&document(Some(emitted)))?.device_policy()
        };
        let expected = mode_named(case["mode"].as_str().unwrap_or_default());
        assert_eq!(policy.mode(), expected, "{name}");
    }
    Ok(())
}

#[test]
fn a_document_without_a_mode_or_with_the_old_boolean_is_refused() {
    for policy in [
        serde_json::json!({
            "attestationMaxAgeHours": 24,
            "exemptClients": [{ "issuer": "local", "clientId": "ellmgate-webui" }]
        }),
        serde_json::json!({
            "requireEnrolledDevice": true,
            "mode": "enforce",
            "attestationMaxAgeHours": 24,
            "exemptClients": []
        }),
    ] {
        assert!(parse_document(&document(Some(policy))).is_err());
    }
}

#[test]
fn report_mode_reaches_the_gateway_without_requiring_a_device() -> TestResult {
    let parsed = parse_document(&document(Some(serde_json::json!({
        "mode": "report",
        "attestationMaxAgeHours": 24,
        "exemptClients": []
    }))))?;
    let policy = parsed.device_policy();
    assert_eq!(policy.mode(), Some(PolicyMode::Report));
    assert!(!policy.is_required());
    Ok(())
}

#[test]
fn a_document_without_a_device_policy_requires_no_enrolled_device() -> TestResult {
    let parsed = parse_document(&document(None))?;
    assert_eq!(parsed.device_policy(), DevicePolicy::off());
    Ok(())
}

#[test]
fn the_console_requirement_and_exemptions_reach_the_gateway() -> TestResult {
    let parsed = parse_document(&document(Some(serde_json::json!({
        "mode": "enforce",
        "attestationMaxAgeHours": 12,
        "exemptClients": [
            { "issuer": "local", "clientId": "ellmgate-webui" },
            { "issuer": "enterprise", "clientId": "webui-spa" }
        ]
    }))))?;
    let policy = parsed.device_policy();
    assert!(policy.is_required());
    assert_eq!(policy.attestation_max_age_seconds(), Some(12 * 3600));
    assert!(policy.exempts(Some(IssuerKind::Local), Some("ellmgate-webui")));
    assert!(!policy.exempts(Some(IssuerKind::Enterprise), Some("ellmgate-webui")));
    assert!(policy.exempts(Some(IssuerKind::Enterprise), Some("webui-spa")));
    assert!(!policy.exempts(Some(IssuerKind::Local), Some("ellmgate-tui")));
    Ok(())
}
