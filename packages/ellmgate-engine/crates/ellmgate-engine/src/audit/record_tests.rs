use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use serde_json::Value;

use super::{GENESIS, RecordFields, RecordSigner, hash_of};

const SIGNATURE_SUFFIX: usize = 8 + 86 + 2;

fn vectors() -> Value {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../platform-core/src/security/device-audit-record.vectors.json");
    let text = std::fs::read_to_string(path).expect("vectors present");
    serde_json::from_str(&text).expect("vectors parse")
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).expect("text field")
}

pub(crate) fn verify_line(line: &str) -> Option<(String, String)> {
    let body = format!(
        "{}}}",
        line.get(..line.len().checked_sub(SIGNATURE_SUFFIX)?)?
    );
    let signature = line.get(line.len() - SIGNATURE_SUFFIX + 8..line.len() - 2)?;
    let parsed: Value = serde_json::from_str(&body).ok()?;
    let key = parsed.get("key").and_then(Value::as_str)?;
    let key_bytes: [u8; 32] = URL_SAFE_NO_PAD.decode(key).ok()?.try_into().ok()?;
    let signature_bytes: [u8; 64] = URL_SAFE_NO_PAD.decode(signature).ok()?.try_into().ok()?;
    VerifyingKey::from_bytes(&key_bytes)
        .ok()?
        .verify(body.as_bytes(), &Signature::from_bytes(&signature_bytes))
        .ok()?;
    let prev = parsed.get("prev").and_then(Value::as_str)?.to_string();
    Some((hash_of(&body), prev))
}

#[test]
fn the_signer_reproduces_every_shared_vector_byte_for_byte() {
    let vectors = vectors();
    let signer = RecordSigner::from_seed(&[7u8; 32]);
    assert_eq!(signer.public_key(), text(&vectors, "publicKey"));
    let records = vectors
        .get("records")
        .and_then(Value::as_array)
        .expect("records");
    for record in records {
        let subject = record.get("subject").and_then(Value::as_str);
        let signed = signer
            .sign(&RecordFields {
                device_id: text(&vectors, "deviceId"),
                agent_type: text(&vectors, "agentType"),
                sequence: record
                    .get("sequence")
                    .and_then(Value::as_u64)
                    .expect("sequence"),
                prev: text(record, "prev"),
                subject,
                event: text(record, "event"),
            })
            .expect("signed");
        assert_eq!(signed.line, text(record, "line"));
        assert_eq!(signed.hash, text(record, "hash"));
        assert_eq!(
            verify_line(&signed.line),
            Some((signed.hash.clone(), text(record, "prev").to_string()))
        );
    }
}

#[test]
fn a_record_is_refused_when_a_field_is_not_canonical() {
    let signer = RecordSigner::from_seed(&[7u8; 32]);
    let device = "a".repeat(64);
    let fields = |device_id: &'static str, subject: Option<&'static str>, event: &'static str| {
        (device_id, subject, event)
    };
    let cases = [
        fields("ABC", None, "{}"),
        fields("", None, "{}"),
        fields("x", Some("0123"), "{}"),
    ];
    for (device_id, subject, event) in cases {
        assert!(
            signer
                .sign(&RecordFields {
                    device_id,
                    agent_type: "tui",
                    sequence: 1,
                    prev: GENESIS,
                    subject,
                    event,
                })
                .is_none()
        );
    }
    let base = |agent_type: &str, prev: &str, subject: Option<&str>, event: &str| {
        signer
            .sign(&RecordFields {
                device_id: &device,
                agent_type,
                sequence: 1,
                prev,
                subject,
                event,
            })
            .is_some()
    };
    assert!(base("tui", GENESIS, None, "{\"eventId\":1}"));
    assert!(!base("cli", GENESIS, None, "{}"));
    assert!(!base("tui", "abc", None, "{}"));
    assert!(!base(
        "tui",
        GENESIS,
        Some("ABCDEF0123456789ABCDEF0123456789"),
        "{}"
    ));
    assert!(!base("tui", GENESIS, None, "[1]"));
    assert!(!base("tui", GENESIS, None, "{\"a\":\n1}"));
}

#[test]
fn the_signing_key_is_derived_from_the_device_integrity_key() {
    let first = RecordSigner::from_integrity_key("integrity-key-one").expect("signer");
    let again = RecordSigner::from_integrity_key("integrity-key-one").expect("signer");
    let other = RecordSigner::from_integrity_key("integrity-key-two").expect("signer");
    assert_eq!(first.public_key(), again.public_key());
    assert_ne!(first.public_key(), other.public_key());
    assert_eq!(first.public_key().len(), 43);
}

#[test]
fn an_edited_line_no_longer_verifies() {
    let signer = RecordSigner::from_seed(&[9u8; 32]);
    let device = "b".repeat(64);
    let signed = signer
        .sign(&RecordFields {
            device_id: &device,
            agent_type: "desktop",
            sequence: 5,
            prev: GENESIS,
            subject: None,
            event: "{\"eventId\":2001,\"action\":\"denied\"}",
        })
        .expect("signed");
    assert!(verify_line(&signed.line).is_some());
    let edited = signed.line.replace("denied", "allowed");
    assert!(verify_line(&edited).is_none());
}
