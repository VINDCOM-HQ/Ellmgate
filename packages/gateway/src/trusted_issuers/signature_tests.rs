use serde_json::Value;

use super::signature::{SignatureFailure, TrustAnchor, parse_anchor, verify};

const VECTORS: &str = include_str!("fixtures/gateway-trust-vectors.json");

fn vectors() -> Value {
    serde_json::from_str(VECTORS).expect("vectors")
}

fn text(value: &Value, key: &str) -> String {
    value[key].as_str().expect(key).to_string()
}

fn header(name: &str) -> String {
    vectors()["headers"][name].as_str().expect(name).to_string()
}

fn pin() -> TrustAnchor {
    parse_anchor(&text(&vectors(), "pin")).expect("pin")
}

fn now() -> u64 {
    vectors()["iat"].as_u64().expect("iat") + 10
}

fn raw_body() -> String {
    text(&vectors(), "rawBody")
}

#[test]
fn a_document_signed_by_the_console_verifies_against_the_pinned_key() {
    let verified =
        verify(Some(&header("signedByK1")), &raw_body(), &pin(), now()).expect("verified");
    assert_eq!(verified.envelope.version, text(&vectors(), "revision"));
    assert_eq!(
        verified.anchor.tenant_id.as_deref(),
        Some(text(&vectors(), "tenantId").as_str())
    );
}

#[test]
fn a_rotated_key_endorsed_by_the_pinned_key_is_trusted() {
    let verified = verify(
        Some(&header("signedByRotatedK2")),
        &raw_body(),
        &pin(),
        now(),
    )
    .expect("verified");
    let rotated = parse_anchor(&text(&vectors(), "k2")).expect("k2");
    assert_eq!(verified.anchor.keys[0], rotated.keys[0]);
}

#[test]
fn agent_config_signatures_are_never_accepted_as_trust_documents() {
    assert_eq!(
        verify(Some(&header("signedAsConfig")), &raw_body(), &pin(), now()).unwrap_err(),
        SignatureFailure::WrongType
    );
}

#[test]
fn a_tampered_document_is_rejected() {
    let tampered = raw_body().replace("ellmgate-gateway", "attacker-audience");
    assert_eq!(
        verify(Some(&header("signedByK1")), &tampered, &pin(), now()).unwrap_err(),
        SignatureFailure::BodyMismatch
    );
}

#[test]
fn an_unsigned_document_is_rejected() {
    assert_eq!(
        verify(None, &raw_body(), &pin(), now()).unwrap_err(),
        SignatureFailure::MalformedHeader
    );
    assert_eq!(
        verify(Some("not-a-signature"), &raw_body(), &pin(), now()).unwrap_err(),
        SignatureFailure::MalformedHeader
    );
}

#[test]
fn a_key_the_gateway_has_not_pinned_is_rejected() {
    let other = parse_anchor(&text(&vectors(), "k2")).expect("k2");
    assert_eq!(
        verify(Some(&header("signedByK1")), &raw_body(), &other, now()).unwrap_err(),
        SignatureFailure::UnknownKey
    );
}

#[test]
fn a_pin_for_another_deployment_is_rejected() {
    let foreign = TrustAnchor {
        tenant_id: Some("99999999-2222-4333-8444-555555555555".to_string()),
        ..pin()
    };
    assert_eq!(
        verify(Some(&header("signedByK1")), &raw_body(), &foreign, now()).unwrap_err(),
        SignatureFailure::TenantMismatch
    );
}

#[test]
fn signatures_expire_and_cannot_come_from_the_future() {
    let iat = vectors()["iat"].as_u64().expect("iat");
    assert_eq!(
        verify(
            Some(&header("signedByK1")),
            &raw_body(),
            &pin(),
            iat + 300 + 121
        )
        .unwrap_err(),
        SignatureFailure::Expired
    );
    assert_eq!(
        verify(Some(&header("signedByK1")), &raw_body(), &pin(), iat - 121).unwrap_err(),
        SignatureFailure::NotYetValid
    );
}

#[test]
fn pins_are_accepted_in_every_documented_format() {
    let pinned = pin();
    let key = &pinned.keys[0];
    let json_key = format!(
        r#"{{"kid":"{}","publicKey":"{}"}}"#,
        key.kid, key.public_key
    );
    let anchor = format!(
        r#"{{"v":1,"tenantId":"t","keys":[{{"kid":"{}","publicKey":"{}"}}]}}"#,
        key.kid, key.public_key
    );
    assert_eq!(parse_anchor(&json_key).expect("json key").keys, pinned.keys);
    assert_eq!(
        parse_anchor(&anchor).expect("anchor").tenant_id.as_deref(),
        Some("t")
    );
}

#[test]
fn malformed_or_inconsistent_pins_are_refused() {
    let pinned = pin();
    let key = &pinned.keys[0];
    let other = parse_anchor(&text(&vectors(), "k2")).expect("k2");
    for raw in [
        String::new(),
        "garbage".to_string(),
        format!("{}:{}", key.kid, other.keys[0].public_key),
        format!("k1_short:{}", key.public_key),
        r#"{"v":1,"keys":[]}"#.to_string(),
    ] {
        assert!(parse_anchor(&raw).is_none(), "accepted {raw}");
    }
}

#[test]
fn the_trusted_anchor_rolls_forward_but_keeps_the_pinned_key() {
    let verified = verify(
        Some(&header("signedByRotatedK2")),
        &raw_body(),
        &pin(),
        now(),
    )
    .expect("verified");
    let merged = pin().merged_with(&verified.anchor);
    let kids: Vec<&str> = merged.keys.iter().map(|key| key.kid.as_str()).collect();
    assert!(kids.contains(&verified.anchor.keys[0].kid.as_str()));
    assert!(kids.contains(&pin().keys[0].kid.as_str()));
    assert_eq!(
        merged.tenant_id.as_deref(),
        Some(text(&vectors(), "tenantId").as_str())
    );
}

#[test]
fn merging_never_evicts_a_pinned_key() {
    let full_pin = TrustAnchor {
        v: 1,
        tenant_id: None,
        keys: (1..=4)
            .map(|seed| {
                let signer = super::test_support::TrustSigner::new(seed);
                super::signature::PublicKey {
                    kid: signer.kid,
                    public_key: signer.public_key,
                }
            })
            .collect(),
    };
    let rotated = parse_anchor(&super::test_support::TrustSigner::new(9).pin()).expect("pin");
    let merged = full_pin.merged_with(&rotated);
    assert_eq!(merged.keys, full_pin.keys);
}
