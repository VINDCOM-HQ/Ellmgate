use super::parse_document;
use crate::session_policy::SessionPolicy;

type TestResult = Result<(), Box<dyn std::error::Error>>;

fn document(session_policy: Option<serde_json::Value>) -> Vec<u8> {
    document_with(session_policy, None)
}

fn document_with(
    session_policy: Option<serde_json::Value>,
    require_auth_time: Option<serde_json::Value>,
) -> Vec<u8> {
    let mut body = serde_json::json!({
        "revision": "a".repeat(64),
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
    if let Some(policy) = session_policy {
        body["sessionPolicy"] = policy;
    }
    if let Some(flag) = require_auth_time {
        body["issuers"][0]["requireAuthTime"] = flag;
    }
    serde_json::to_vec(&body).unwrap_or_default()
}

#[test]
fn a_document_without_a_session_policy_applies_the_default() -> TestResult {
    let parsed = parse_document(&document(None))?;
    assert_eq!(parsed.session_policy(), SessionPolicy::default());
    Ok(())
}

#[test]
fn the_console_absolute_timeout_reaches_the_gateway() -> TestResult {
    let parsed = parse_document(&document(Some(
        serde_json::json!({ "absoluteTimeoutHours": 8 }),
    )))?;
    assert_eq!(parsed.session_policy(), SessionPolicy::from_hours(Some(8)));
    let disabled = parse_document(&document(Some(
        serde_json::json!({ "absoluteTimeoutHours": 0 }),
    )))?;
    assert_eq!(disabled.session_policy().absolute(), None);
    Ok(())
}

#[test]
fn an_out_of_range_or_unknown_session_policy_rejects_the_document() {
    for policy in [
        serde_json::json!({ "absoluteTimeoutHours": 721 }),
        serde_json::json!({ "absoluteTimeoutHours": -1 }),
        serde_json::json!({ "absoluteTimeoutHours": 8, "idle_timeout_minutes": 30 }),
        serde_json::json!({}),
        serde_json::json!({ "absoluteTimeoutHours": 8, "requireAuthTime": true }),
    ] {
        assert!(
            parse_document(&document(Some(policy.clone()))).is_err(),
            "{policy}"
        );
    }
}

#[test]
fn each_issuer_carries_its_own_auth_time_requirement() -> TestResult {
    let requirement =
        |flag: Option<serde_json::Value>| -> Result<bool, Box<dyn std::error::Error>> {
            let parsed = parse_document(&document_with(None, flag))?;
            Ok(parsed
                .issuers
                .first()
                .is_some_and(|issuer| issuer.require_auth_time()))
        };
    assert!(!requirement(None)?);
    assert!(requirement(Some(serde_json::json!(true)))?);
    assert!(!requirement(Some(serde_json::json!(false)))?);
    for invalid in [
        serde_json::json!("true"),
        serde_json::json!(null),
        serde_json::json!(1),
    ] {
        assert!(
            parse_document(&document_with(None, Some(invalid.clone()))).is_err(),
            "{invalid}"
        );
    }
    Ok(())
}
