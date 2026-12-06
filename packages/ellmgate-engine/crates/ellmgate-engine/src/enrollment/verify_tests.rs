use ed25519_dalek::Signer;
use serde_json::{Value, json};

use super::*;
use crate::config_signature::sha256_hex;
use crate::enrollment::protocol::{EnrollmentKey, derive_enrollment_key, parse_token};
use crate::enrollment::schema::protocol::encode;

const VECTORS: &str =
    include_str!("../../../../../platform-core/test/fixtures/enrollment/protocol-vectors.json");

fn vectors() -> Value {
    serde_json::from_str(VECTORS).expect("vectors")
}

fn text(value: &Value, path: &[&str]) -> String {
    path.iter()
        .fold(value, |node, key| &node[*key])
        .as_str()
        .unwrap_or_else(|| panic!("{path:?}"))
        .to_string()
}

fn key() -> EnrollmentKey {
    let token = parse_token(&text(&vectors(), &["token", "raw"])).expect("token");
    derive_enrollment_key(&token).expect("key")
}

fn signing_seed() -> [u8; 32] {
    hex::decode(text(&vectors(), &["configSigningKey", "seedHex"]))
        .expect("hex")
        .try_into()
        .expect("seed")
}

fn config_key() -> PublicKey {
    let vectors = vectors();
    PublicKey {
        kid: text(&vectors, &["configSigningKey", "kid"]),
        public_key: text(&vectors, &["configSigningKey", "publicKey"]),
    }
}

fn other_key() -> PublicKey {
    let public_key =
        crate::enrollment::protocol::DeviceSigningKey::from_test_seed([5; 32]).public_key();
    PublicKey {
        kid: crate::config_signature::derive_kid(&public_key).expect("kid"),
        public_key,
    }
}

fn sign(envelope: &Value, seed: [u8; 32]) -> String {
    let encoded = encode(envelope.to_string().as_bytes());
    let signature = ed25519_dalek::SigningKey::from_bytes(&seed).sign(encoded.as_bytes());
    format!("{encoded}.{}", encode(&signature.to_bytes()))
}

fn enrollment_envelope(body: &str) -> Value {
    let mut envelope = vectors()["enrollmentResponse"]["envelope"].clone();
    envelope["bodySha256"] = json!(sha256_hex(body));
    envelope
}

struct Case {
    header: String,
    body: String,
    console: String,
    nonce: String,
    thumbprint: String,
    pinned: Vec<PublicKey>,
    expected_deployment: Option<String>,
    now: u64,
}

impl Case {
    fn vector() -> Self {
        let vectors = vectors();
        Self {
            header: text(&vectors, &["enrollmentResponse", "header"]),
            body: text(&vectors, &["enrollmentResponse", "rawBody"]),
            console: text(&vectors, &["clientProof", "consoleUrl"]),
            nonce: text(&vectors, &["clientProof", "nonce"]),
            thumbprint: text(&vectors, &["deviceKey", "thumbprint"]),
            pinned: Vec::new(),
            expected_deployment: None,
            now: vectors["enrollmentResponse"]["nowSeconds"]
                .as_u64()
                .expect("now"),
        }
    }

    fn resign(mut self, edit: impl FnOnce(&mut Value)) -> Self {
        let mut envelope = enrollment_envelope(&self.body);
        edit(&mut envelope);
        self.header = sign(&envelope, signing_seed());
        self
    }

    fn run(&self) -> Result<VerifiedEnrollment, VerifyFailure> {
        let key = key();
        verify_enrollment(
            Some(&self.header),
            &self.body,
            &EnrollContext {
                console_url: &self.console,
                nonce: &self.nonce,
                device_thumbprint: &self.thumbprint,
                key: &key,
                pinned_keys: &self.pinned,
                expected_deployment: self.expected_deployment.as_deref(),
                now_seconds: self.now,
            },
        )
    }
}

#[test]
fn the_signed_vector_response_verifies_and_yields_the_fingerprint() {
    let verified = Case::vector().run().expect("verified");
    assert_eq!(
        verified.fingerprint,
        text(&vectors(), &["deploymentFingerprint", "fingerprint"])
    );
    assert_eq!(
        verified.enrollment_id(),
        "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"
    );
    assert_eq!(
        verified.deployment_id(),
        "11111111-1111-4111-8111-111111111111"
    );
    assert_eq!(verified.signing_key(), config_key());
}

#[test]
fn pinned_keys_and_expected_deployment_from_policy_are_enforced() {
    let pinned = Case {
        pinned: vec![config_key()],
        expected_deployment: Some(String::from("11111111-1111-4111-8111-111111111111")),
        ..Case::vector()
    };
    assert!(pinned.run().is_ok());
    let unpinned = Case {
        pinned: vec![other_key()],
        ..Case::vector()
    };
    assert_eq!(
        unpinned.run().map(|_| ()),
        Err(VerifyFailure::PinnedKeyMismatch)
    );
    let other_deployment = Case {
        expected_deployment: Some(String::from("22222222-2222-4222-8222-222222222222")),
        ..Case::vector()
    };
    let failure = other_deployment.run().map(|_| ()).expect_err("mismatch");
    assert_eq!(failure, VerifyFailure::DeploymentMismatch);
    assert!(failure.is_policy_mismatch());
}

#[test]
fn every_binding_of_the_response_is_checked_in_order() {
    let tampered = Case {
        body: text(&vectors(), &["enrollmentResponse", "rawBody"])
            .replace("chain\":[]", "chain\":[ ]"),
        ..Case::vector()
    };
    assert_eq!(
        tampered.run().map(|_| ()),
        Err(VerifyFailure::Envelope(EnvelopeFailure::BodyMismatch))
    );
    let cases: Vec<(Case, VerifyFailure)> = vec![
        (
            Case {
                nonce: String::from("AAECAwQFBgcICQoLDA0ODw"),
                ..Case::vector()
            },
            VerifyFailure::Envelope(EnvelopeFailure::NonceMismatch),
        ),
        (
            Case {
                thumbprint: "C".repeat(43),
                ..Case::vector()
            },
            VerifyFailure::Envelope(EnvelopeFailure::AudienceMismatch),
        ),
        (
            Case {
                now: 1_800_000_300 + 121,
                ..Case::vector()
            },
            VerifyFailure::Envelope(EnvelopeFailure::Lifetime),
        ),
        (
            Case {
                console: String::from("https://phish.example.com"),
                ..Case::vector()
            },
            VerifyFailure::ConsoleMismatch,
        ),
        (
            Case::vector().resign(|envelope| envelope["typ"] = json!("bootstrap")),
            VerifyFailure::Envelope(EnvelopeFailure::WrongType),
        ),
        (
            Case::vector().resign(|envelope| envelope["exp"] = json!(1_800_000_301)),
            VerifyFailure::Envelope(EnvelopeFailure::Lifetime),
        ),
        (
            Case::vector().resign(|envelope| {
                envelope["tenantId"] = json!("22222222-2222-4222-8222-222222222222")
            }),
            VerifyFailure::DeploymentClaim,
        ),
        (
            Case::vector().resign(|envelope| {
                envelope["userId"] = json!("44444444-4444-4444-8444-444444444444")
            }),
            VerifyFailure::DeploymentClaim,
        ),
        (
            Case::vector().resign(|envelope| {
                if let Value::Object(map) = envelope {
                    map.remove("aud");
                }
            }),
            VerifyFailure::Envelope(EnvelopeFailure::Malformed),
        ),
        (
            Case {
                header: String::from("not-a-header"),
                ..Case::vector()
            },
            VerifyFailure::Envelope(EnvelopeFailure::Malformed),
        ),
    ];
    for (case, expected) in cases {
        assert_eq!(case.run().map(|_| ()), Err(expected));
    }
}

#[test]
fn a_response_signed_by_another_key_or_with_a_forged_server_proof_is_refused() {
    let mut case = Case::vector();
    let envelope = enrollment_envelope(&case.body);
    case.header = sign(&envelope, [0x55; 32]);
    assert_eq!(
        case.run().map(|_| ()),
        Err(VerifyFailure::Envelope(EnvelopeFailure::BadSignature))
    );
    let forged_body = text(&vectors(), &["enrollmentResponse", "rawBody"]).replace(
        "m1QseqXM9utTPWHXDkudGkeoi4lDTW8thdlhkHXyeOI",
        "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    );
    let forged = Case {
        body: forged_body,
        ..Case::vector()
    }
    .resign(|_| ());
    assert_eq!(forged.run().map(|_| ()), Err(VerifyFailure::ServerProof));
    let unknown_field = Case {
        body: text(&vectors(), &["enrollmentResponse", "rawBody"])
            .replace("{\"v\":1,", "{\"v\":1,\"token\":\"x\","),
        ..Case::vector()
    };
    assert_eq!(
        unknown_field.run().map(|_| ()),
        Err(VerifyFailure::MalformedBody)
    );
}

fn anchor() -> TrustAnchor {
    TrustAnchor {
        deployment_id: Some(String::from("11111111-1111-4111-8111-111111111111")),
        ..TrustAnchor::from_key(config_key())
    }
}

fn revocation(
    header: &str,
    body: &str,
    anchor: &TrustAnchor,
    nonce: &str,
    now: u64,
) -> Option<RevocationNotice> {
    verify_revocation(
        Some(header),
        body,
        &RevocationContext {
            anchor,
            enrollment_id: "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f",
            proof_nonce: nonce,
            device_thumbprint: &text(&vectors(), &["deviceKey", "thumbprint"]),
            now_seconds: now,
        },
    )
}

#[test]
fn a_revocation_notice_verifies_only_against_the_pinned_anchor() {
    let vectors = vectors();
    let header = text(&vectors, &["revocationResponse", "header"]);
    let body = text(&vectors, &["revocationResponse", "rawBody"]);
    let nonce = text(&vectors, &["deviceProof", "nonce"]);
    let now = 1_800_000_005;
    let notice = revocation(&header, &body, &anchor(), &nonce, now).expect("verified");
    assert_eq!(
        notice.enrollment.enrollment_id(),
        Some("6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f")
    );
    let unbound = TrustAnchor::from_key(config_key());
    assert!(revocation(&header, &body, &unbound, &nonce, now).is_none());
    let other_deployment = TrustAnchor {
        deployment_id: Some(String::from("22222222-2222-4222-8222-222222222222")),
        ..anchor()
    };
    assert!(revocation(&header, &body, &other_deployment, &nonce, now).is_none());
    let other_key = TrustAnchor {
        keys: vec![other_key()],
        ..anchor()
    };
    assert!(revocation(&header, &body, &other_key, &nonce, now).is_none());
    assert!(revocation(&header, &body, &anchor(), "AAECAwQFBgcICQoLDA0ODw", now).is_none());
    assert!(revocation(&header, &body, &anchor(), &nonce, now + 3600).is_none());
    assert!(revocation(&header, "{}", &anchor(), &nonce, now).is_none());
    let mut envelope = vectors["revocationResponse"]["envelope"].clone();
    envelope["typ"] = json!("enrollment");
    let retyped = sign(&envelope, signing_seed());
    assert!(revocation(&retyped, &body, &anchor(), &nonce, now).is_none());
}

#[cfg(feature = "test-clock")]
fn issued_at(seconds: u64) -> Case {
    Case::vector().resign(|envelope| {
        envelope["iat"] = json!(seconds);
        envelope["exp"] = json!(seconds + crate::enrollment::envelope::BOUND_TTL_SECONDS);
    })
}

#[cfg(feature = "test-clock")]
#[test]
fn an_enrolment_issued_on_the_moved_clock_verifies_on_the_moved_engine_clock() {
    let two_hours = 2 * 3_600_000u64;
    let offset = crate::clock::test_offset::tests::OffsetScratch::new("enrolment-lifetime");
    offset.write("0");
    let real_seconds = offset.now_ms() / 1000;
    offset.write(&two_hours.to_string());
    let moved_seconds = offset.now_ms() / 1000;
    assert!(moved_seconds >= real_seconds + two_hours / 1000);

    let moved = Case {
        now: moved_seconds,
        ..issued_at(moved_seconds)
    };
    assert!(moved.run().is_ok());

    let issued_on_the_real_clock = Case {
        now: moved_seconds,
        ..issued_at(real_seconds)
    };
    assert_eq!(
        issued_on_the_real_clock.run().map(|_| ()),
        Err(VerifyFailure::Envelope(EnvelopeFailure::Lifetime))
    );

    offset.write("0");
    let unmoved = Case {
        now: offset.now_ms() / 1000,
        ..issued_at(moved_seconds)
    };
    assert_eq!(
        unmoved.run().map(|_| ()),
        Err(VerifyFailure::Envelope(EnvelopeFailure::Lifetime))
    );
}
