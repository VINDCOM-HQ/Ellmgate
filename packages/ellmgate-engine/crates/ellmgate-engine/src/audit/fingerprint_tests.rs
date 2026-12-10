use serde_json::json;

use super::*;

pub(crate) const SHARED_VECTOR_KEY: &str = "6_YGgYWbAejHEL4WQ-MRKddWIXagE6MiEG2WNqG_I3Y";

pub(crate) fn shared_vector_key() -> FingerprintKey {
    FingerprintKey::from_wire(&AuditFingerprintKey {
        scheme: AUDIT_FINGERPRINT_SCHEME,
        version: 3,
        key: SHARED_VECTOR_KEY.to_string(),
    })
    .expect("a valid key")
}

#[test]
fn matches_the_vectors_the_console_is_tested_against() {
    let key = shared_vector_key();
    assert_eq!(
        pattern_fingerprint(
            Some(&key),
            Some(&json!(["git push origin main", "rm -rf build"]))
        )
        .as_deref(),
        Some(
            "hkdf-hmac-sha256:v3:47b2ccb033db2e8c5e3581626ffd436c78ab71980618d7a42b1018fe91b970d4"
        )
    );
    assert_eq!(
        pattern_fingerprint(Some(&key), Some(&json!(["src/main.rs"]))).as_deref(),
        Some(
            "hkdf-hmac-sha256:v3:bb503698ebcc695eefcf4f4242231c0d9f8461adea9f95bc1610d7767c68d049"
        )
    );
}

#[test]
fn no_key_means_no_fingerprint_rather_than_a_guessable_one() {
    assert_eq!(
        pattern_fingerprint(None, Some(&json!(["git status"]))),
        None
    );
}

#[test]
fn empty_or_missing_patterns_have_no_fingerprint() {
    let key = shared_vector_key();
    assert_eq!(pattern_fingerprint(Some(&key), Some(&json!([]))), None);
    assert_eq!(pattern_fingerprint(Some(&key), None), None);
    assert_eq!(pattern_fingerprint(Some(&key), Some(&json!([1, 2]))), None);
}

#[test]
fn a_pattern_containing_the_field_separator_has_no_fingerprint() {
    let key = shared_vector_key();
    assert_eq!(
        pattern_fingerprint(Some(&key), Some(&json!(["a\u{1e}b"]))),
        None
    );
    assert!(pattern_fingerprint(Some(&key), Some(&json!(["a", "b"]))).is_some());
}

#[test]
fn a_malformed_key_is_refused() {
    for (scheme, version, key) in [
        (AUDIT_FINGERPRINT_SCHEME, 0, SHARED_VECTOR_KEY),
        (AUDIT_FINGERPRINT_SCHEME, 1_000_001, SHARED_VECTOR_KEY),
        (AUDIT_FINGERPRINT_SCHEME, 1, "c2hvcnQ"),
        (AUDIT_FINGERPRINT_SCHEME, 1, "not base64 at all!"),
        (0, 1, SHARED_VECTOR_KEY),
        (1, 1, SHARED_VECTOR_KEY),
    ] {
        let wire = AuditFingerprintKey {
            scheme,
            version,
            key: key.to_string(),
        };
        assert_eq!(FingerprintKey::from_wire(&wire), None);
    }
}

#[test]
fn debug_output_never_shows_the_secret() {
    let shown = format!("{:?}", shared_vector_key());
    assert!(shown.contains("version: 3"));
    assert!(!shown.contains("secret"));
}
