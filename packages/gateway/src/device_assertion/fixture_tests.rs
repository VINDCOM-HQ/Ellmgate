use std::collections::BTreeSet;

use serde_json::Value;

use super::cert::{CertCheck, check_cert, ed25519_acceptable, time_valid};
use super::headers::{DeviceHeaders, parse_assertion};
use super::message::{assertion_message, canonical_htu, verify_assertion};
use crate::trusted_issuers::signature::{PublicKey, TrustAnchor};

type TestResult = Result<(), Box<dyn std::error::Error>>;

const SIGNED: &str =
    include_str!("../../../platform-core/test/fixtures/enrollment/user-key-signed-responses.json");
const CERT_BODIES: &str =
    include_str!("../../../platform-core/test/fixtures/enrollment/user-key-device-cert.json");
const ASSERTION: &str =
    include_str!("../../../platform-core/test/fixtures/enrollment/user-key-device-assertion.json");
const VECTORS: &str =
    include_str!("../../../platform-core/test/fixtures/enrollment/user-key-vectors.json");
const KEYS: &str =
    include_str!("../../../platform-core/test/fixtures/enrollment/user-key-ed25519-keys.json");

fn json(text: &str) -> Result<Value, Box<dyn std::error::Error>> {
    Ok(serde_json::from_str(text)?)
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value[key].as_str().unwrap_or_default()
}

fn anchor(signed: &Value) -> TrustAnchor {
    let keys = signed["anchor"]["keys"]
        .as_array()
        .map(|keys| {
            keys.iter()
                .map(|key| PublicKey {
                    kid: text(key, "kid").to_string(),
                    public_key: text(key, "publicKey").to_string(),
                })
                .collect()
        })
        .unwrap_or_default();
    TrustAnchor {
        v: 1,
        tenant_id: Some(text(&signed["anchor"], "deploymentId").to_string()),
        keys,
    }
}

fn accepted(header: &str, subject: &str, anchor: &TrustAnchor, now: u64) -> bool {
    match check_cert(header, anchor, &BTreeSet::new(), now) {
        CertCheck::Verified(cert) => cert.subject == subject && time_valid(&cert, now),
        CertCheck::UnknownSigner(_) | CertCheck::Invalid(_) => false,
    }
}

#[test]
fn every_signed_device_certificate_case_matches_the_shared_contract() -> TestResult {
    let signed = json(SIGNED)?;
    let anchor = anchor(&signed);
    let cases = signed["cases"].as_array().ok_or("cases")?;
    let mut seen = 0;
    for case in cases
        .iter()
        .filter(|case| text(case, "kind") == "device_cert")
    {
        seen += 1;
        let now = case["nowSeconds"].as_u64().ok_or("nowSeconds")?;
        let subject = text(&case["expect"], "subject");
        let valid = case["valid"].as_bool().ok_or("valid")?;
        assert_eq!(
            accepted(text(case, "header"), subject, &anchor, now),
            valid,
            "{}",
            text(case, "name")
        );
    }
    assert!(
        seen >= 15,
        "expected every device certificate case, saw {seen}"
    );
    Ok(())
}

#[test]
fn an_unpinned_signer_is_an_unknown_signer_only_when_the_trust_document_announced_it() -> TestResult
{
    let signed = json(SIGNED)?;
    let anchor = anchor(&signed);
    let case = signed["cases"]
        .as_array()
        .and_then(|cases| {
            cases
                .iter()
                .find(|case| text(case, "name") == "device certificate signed by an unpinned key")
        })
        .ok_or("case")?;
    let now = case["nowSeconds"].as_u64().ok_or("now")?;
    let header = text(case, "header");
    assert!(matches!(
        check_cert(header, &anchor, &BTreeSet::new(), now),
        CertCheck::Invalid(_)
    ));
    let envelope = header.split('.').nth(1).ok_or("envelope")?;
    let decoded = crate::trusted_issuers::signature::b64url_decode(envelope).ok_or("decode")?;
    let kid = serde_json::from_slice::<Value>(&decoded)?["kid"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    let announced: BTreeSet<String> = [kid].into_iter().collect();
    assert!(matches!(
        check_cert(header, &anchor, &announced, now),
        CertCheck::UnknownSigner(_)
    ));
    Ok(())
}

#[test]
fn every_certificate_body_case_matches_the_shared_contract() -> TestResult {
    let fixture = json(CERT_BODIES)?;
    for (kind, expected) in [("valid", true), ("invalid", false)] {
        for case in fixture[kind].as_array().ok_or("cases")? {
            let parsed = super::cert::parse_body(&case["value"].to_string());
            assert_eq!(parsed.is_some(), expected, "{}", text(case, "name"));
        }
    }
    Ok(())
}

#[test]
fn every_ed25519_key_case_matches_the_shared_contract() -> TestResult {
    let fixture = json(KEYS)?;
    for case in fixture["cases"].as_array().ok_or("cases")? {
        assert_eq!(
            ed25519_acceptable(text(case, "key")),
            case["valid"].as_bool().unwrap_or(false),
            "{}",
            text(case, "name")
        );
    }
    Ok(())
}

#[test]
fn htu_canonicalisation_matches_the_shared_contract() -> TestResult {
    let fixture = json(ASSERTION)?;
    for case in fixture["htu"].as_array().ok_or("htu")? {
        assert_eq!(
            canonical_htu(text(case, "input")),
            text(case, "canonical"),
            "{}",
            text(case, "input")
        );
    }
    Ok(())
}

#[test]
fn assertion_header_parsing_matches_the_shared_contract() -> TestResult {
    let fixture = json(ASSERTION)?;
    for case in fixture["headers"].as_array().ok_or("headers")? {
        assert_eq!(
            parse_assertion(text(case, "value")).is_some(),
            case["valid"].as_bool().unwrap_or(false),
            "{}",
            text(case, "name")
        );
    }
    Ok(())
}

#[test]
fn assertion_verification_matches_the_shared_contract() -> TestResult {
    let fixture = json(ASSERTION)?;
    let vectors = json(VECTORS)?;
    let user_key =
        super::cert::verifying_key(text(&vectors["userKey"], "publicKey")).ok_or("key")?;
    let parsed = parse_assertion(text(&vectors["deviceAssertion"], "header")).ok_or("vector")?;
    for case in fixture["verification"].as_array().ok_or("verification")? {
        let verified = assertion_message(
            text(case, "htm"),
            &canonical_htu(text(case, "htu")),
            text(case, "ath"),
            parsed.ts,
            &parsed.nonce,
        )
        .is_some_and(|message| verify_assertion(&user_key, &parsed.signature, &message));
        assert_eq!(
            verified,
            case["valid"].as_bool().unwrap_or(false),
            "{}",
            text(case, "name")
        );
    }
    Ok(())
}

#[test]
fn the_assertion_message_is_byte_identical_to_the_vector() -> TestResult {
    let vectors = json(VECTORS)?;
    let vector = &vectors["deviceAssertion"];
    let message = assertion_message(
        text(vector, "htm"),
        &canonical_htu(text(vector, "htu")),
        text(&vectors["bearer"], "ath"),
        vector["ts"].as_u64().ok_or("ts")?,
        text(vector, "nonce"),
    )
    .ok_or("message")?;
    assert_eq!(message, text(vector, "message"));
    Ok(())
}

#[test]
fn the_vector_certificate_and_assertion_headers_read_as_present() -> TestResult {
    let vectors = json(VECTORS)?;
    let mut headers = axum::http::HeaderMap::new();
    headers.insert(
        super::headers::DEVICE_CERT_HEADER,
        text(&vectors["deviceCert"], "header").parse()?,
    );
    headers.insert(
        super::headers::DEVICE_ASSERTION_HEADER,
        text(&vectors["deviceAssertion"], "header").parse()?,
    );
    assert!(matches!(
        super::headers::read(&headers),
        DeviceHeaders::Present { .. }
    ));
    Ok(())
}
