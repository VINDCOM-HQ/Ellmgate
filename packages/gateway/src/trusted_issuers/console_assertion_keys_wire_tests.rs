use serde_json::{Value, json};

use super::parse_document;

type TestResult = Result<(), Box<dyn std::error::Error>>;

const ASSERTION_KID: &str = "ca1-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const NEXT_KID: &str = "ca1-BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";

fn assertion_key(kid: &str) -> Value {
    json!({ "kty": "RSA", "n": "sXchDaQebHnPiGvyDOAT4saGEUetSyo9MKLOoWFsueri", "e": "AQAB", "alg": "RS256", "use": "sig", "kid": kid })
}

fn document(assertion_keys: Option<Value>) -> Vec<u8> {
    let mut body = json!({
        "revision": "c".repeat(64),
        "issuers": [{
            "kind": "local",
            "issuer": "https://console.example.com",
            "audiences": ["ellmgate-gateway"],
            "jwks": { "keys": [{ "kty": "EC", "crv": "P-256", "x": "AAAA", "y": "BBBB", "kid": "k1" }] },
            "tenantDirectoryId": null,
            "tenantClaim": "tid",
            "userIdClaim": null,
            "allowedClientIds": null
        }],
        "sessionPolicy": { "absoluteTimeoutHours": 24 }
    });
    if let Some(keys) = assertion_keys {
        body["consoleAssertionKeys"] = keys;
    }
    serde_json::to_vec(&body).unwrap_or_default()
}

#[test]
fn a_document_without_console_assertion_keys_still_parses_and_carries_none() -> TestResult {
    let parsed = parse_document(&document(None))?;
    assert!(parsed.console_assertion_key_set()?.keys.is_empty());
    Ok(())
}

#[test]
fn the_published_console_assertion_keys_are_read_by_kid() -> TestResult {
    let parsed = parse_document(&document(Some(json!({
        "keys": [assertion_key(ASSERTION_KID), assertion_key(NEXT_KID)]
    }))))?;
    let set = parsed.console_assertion_key_set()?;
    assert!(set.find(ASSERTION_KID).is_some());
    assert!(set.find(NEXT_KID).is_some());
    assert!(set.find("k1").is_none());
    Ok(())
}

#[test]
fn console_assertion_keys_outside_the_contract_reject_the_whole_document() {
    let mut private = assertion_key(ASSERTION_KID);
    private["d"] = json!("secret");
    let mut extra = assertion_key(ASSERTION_KID);
    extra["x5c"] = json!(["cert"]);
    let mut wrong_alg = assertion_key(ASSERTION_KID);
    wrong_alg["alg"] = json!("ES256");
    let mut wrong_kty = assertion_key(ASSERTION_KID);
    wrong_kty["kty"] = json!("EC");
    let mut wrong_use = assertion_key(ASSERTION_KID);
    wrong_use["use"] = json!("enc");
    let mut missing_n = assertion_key(ASSERTION_KID);
    if let Some(object) = missing_n.as_object_mut() {
        object.remove("n");
    }
    let five: Vec<Value> = (0..5)
        .map(|index| assertion_key(&format!("ca1-{}", index.to_string().repeat(43))))
        .collect();
    for (case, keys) in [
        ("private key material", json!({ "keys": [private] })),
        ("an unknown member", json!({ "keys": [extra] })),
        ("another algorithm", json!({ "keys": [wrong_alg] })),
        ("another key type", json!({ "keys": [wrong_kty] })),
        ("another use", json!({ "keys": [wrong_use] })),
        ("a missing modulus", json!({ "keys": [missing_n] })),
        (
            "a kid without the assertion prefix",
            json!({ "keys": [assertion_key("k2")] }),
        ),
        (
            "a short assertion kid",
            json!({ "keys": [assertion_key("ca1-short")] }),
        ),
        (
            "the local issuer kid",
            json!({ "keys": [assertion_key("k1")] }),
        ),
        ("no keys", json!({ "keys": [] })),
        ("more than four keys", json!({ "keys": five })),
        (
            "a repeated kid",
            json!({ "keys": [assertion_key(ASSERTION_KID), assertion_key(ASSERTION_KID)] }),
        ),
        (
            "an unknown wrapper member",
            json!({ "keys": [assertion_key(ASSERTION_KID)], "extra": true }),
        ),
        ("a null member", Value::Null),
    ] {
        assert!(parse_document(&document(Some(keys))).is_err(), "{case}");
    }
}

#[test]
fn a_local_issuer_key_with_an_assertion_kid_rejects_the_document() {
    let mut body: Value = serde_json::from_slice(&document(Some(json!({
        "keys": [assertion_key(ASSERTION_KID)]
    }))))
    .unwrap_or_default();
    body["issuers"][0]["jwks"]["keys"][0]["kid"] = json!(ASSERTION_KID);
    assert!(parse_document(&serde_json::to_vec(&body).unwrap_or_default()).is_err());
    body["issuers"][0]["jwks"]["keys"][0]["kid"] = json!(NEXT_KID);
    assert!(parse_document(&serde_json::to_vec(&body).unwrap_or_default()).is_err());
}
