use super::*;
use crate::enrollment::schema::protocol::encode;

fn header_for(envelope: &serde_json::Value) -> String {
    format!(
        "{}.{}",
        encode(envelope.to_string().as_bytes()),
        "A".repeat(86)
    )
}

fn envelope() -> serde_json::Value {
    serde_json::json!({
        "v": 2,
        "alg": "Ed25519",
        "typ": "revocation",
        "kid": "k1_AzliGSN_daZPEq63",
        "tenantId": "11111111-1111-4111-8111-111111111111",
        "userId": "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f",
        "version": "revocation-v1",
        "iat": 1,
        "exp": 301,
        "nonce": "cHFyc3R1dnd4eXp7fH1-fw",
        "aud": "AkXIZFzonb59ZmGwyKgi3H3BwMi6amevqdKQiLZhdtc",
        "bodySha256": "0".repeat(64),
        "recovery": { "kid": "k1_AzliGSN_daZPEq63", "publicKey": "A" }
    })
}

#[test]
fn a_bound_envelope_needs_an_audience_a_nonce_and_a_single_signature() {
    assert!(parse_header(Some(&header_for(&envelope()))).is_ok());
    for field in ["aud", "nonce"] {
        let mut missing = envelope();
        if let serde_json::Value::Object(map) = &mut missing {
            map.remove(field);
        }
        assert_eq!(
            parse_header(Some(&header_for(&missing))).err(),
            Some(EnvelopeFailure::Malformed),
            "{field}"
        );
    }
    let mut wrong_version = envelope();
    wrong_version["v"] = serde_json::json!(1);
    assert!(parse_header(Some(&header_for(&wrong_version))).is_err());
    assert!(parse_header(None).is_err());
    assert!(parse_header(Some("a.b.c")).is_err());
    assert!(parse_header(Some(&"a".repeat(MAX_HEADER_LEN + 1))).is_err());
}

#[test]
fn ed25519_verification_rejects_malformed_keys_and_signatures() {
    assert!(!verify_ed25519("short", &"A".repeat(86), b"message"));
    assert!(!verify_ed25519(&"A".repeat(43), "short", b"message"));
    assert_eq!(EnvelopeFailure::Lifetime.as_str(), "lifetime");
}
