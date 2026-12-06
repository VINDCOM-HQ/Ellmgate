use serde_json::Value;

use super::*;
use crate::config_signature::PublicKey;
use crate::enrollment::anchor::TrustAnchor;
use crate::enrollment::protocol::{derive_enrollment_key, parse_token};

const SIGNED: &str = include_str!(
    "../../../../../platform-core/test/fixtures/enrollment/user-key-signed-responses.json"
);
const VECTORS: &str =
    include_str!("../../../../../platform-core/test/fixtures/enrollment/user-key-vectors.json");
const V1_VECTORS: &str =
    include_str!("../../../../../platform-core/test/fixtures/enrollment/protocol-vectors.json");

fn text<'a>(value: &'a Value, path: &[&str]) -> &'a str {
    path.iter()
        .fold(value, |node, key| &node[*key])
        .as_str()
        .unwrap_or_else(|| panic!("{path:?} is a string"))
}

fn optional<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value[key].as_str()
}

fn anchor(file: &Value) -> TrustAnchor {
    let keys: Vec<PublicKey> =
        serde_json::from_value(file["anchor"]["keys"].clone()).expect("anchor keys");
    let first = keys.first().cloned().expect("one key");
    TrustAnchor {
        deployment_id: Some(text(file, &["anchor", "deploymentId"]).to_string()),
        keys,
        ..TrustAnchor::from_key(first)
    }
}

fn verify_case(case: &Value, anchor: &TrustAnchor) -> bool {
    let expect = &case["expect"];
    let header = Some(text(case, &["header"]));
    let raw_body = text(case, &["rawBody"]);
    let now_seconds = case["nowSeconds"].as_u64().expect("now");
    let required = |key: &str| optional(expect, key).unwrap_or_else(|| panic!("missing {key}"));
    match text(case, &["kind"]) {
        "registration" => verify_register_response(
            header,
            raw_body,
            &RegisterContext {
                anchor,
                nonce: required("nonce"),
                user_key_thumbprint: required("audience"),
                enrollment_id: required("enrollmentId"),
                now_seconds,
            },
        )
        .is_some(),
        "revocation" => verify_revocation_v2(
            header,
            raw_body,
            &RevocationV2Context {
                anchor,
                proof_nonce: required("nonce"),
                user_key_thumbprint: required("audience"),
                user_key_id: required("userKeyId"),
                enrollment_id: required("enrollmentId"),
                now_seconds,
            },
        )
        .is_some(),
        "device_cert" => verify_device_cert(
            text(case, &["header"]),
            &DeviceCertContext {
                anchor,
                subject: required("subject"),
                now_seconds,
            },
        )
        .is_some(),
        "machine-attestation" => verify_machine_attestation_response(
            header,
            raw_body,
            &MachineAttestationContext {
                anchor,
                proof_nonce: required("nonce"),
                device_thumbprint: required("audience"),
                enrollment_id: required("enrollmentId"),
                mak_thumbprint: required("makThumbprint"),
                now_seconds,
            },
        )
        .is_some(),
        other => panic!("unknown kind {other}"),
    }
}

#[test]
fn every_signed_response_case_is_verified_like_platform_core() {
    let file: Value = serde_json::from_str(SIGNED).expect("signed responses");
    let anchor = anchor(&file);
    let cases = file["cases"].as_array().expect("cases");
    assert!(cases.len() >= 40);
    for kind in [
        "registration",
        "revocation",
        "device_cert",
        "machine-attestation",
    ] {
        let of_kind: Vec<&Value> = cases
            .iter()
            .filter(|case| text(case, &["kind"]) == kind)
            .collect();
        assert!(
            of_kind
                .iter()
                .any(|case| case["valid"] == Value::Bool(true))
        );
        assert!(
            of_kind
                .iter()
                .any(|case| case["valid"] == Value::Bool(false))
        );
    }
    for case in cases {
        assert_eq!(
            verify_case(case, &anchor),
            case["valid"].as_bool().expect("valid"),
            "{}",
            text(case, &["name"])
        );
    }
}

#[test]
fn an_anchor_without_a_deployment_refuses_every_response() {
    let file: Value = serde_json::from_str(SIGNED).expect("signed responses");
    let vectors: Value = serde_json::from_str(VECTORS).expect("vectors");
    let anchor = TrustAnchor {
        deployment_id: None,
        ..anchor(&file)
    };
    assert!(
        verify_register_response(
            Some(text(&vectors, &["registration", "response", "header"])),
            text(&vectors, &["registration", "response", "rawBody"]),
            &RegisterContext {
                anchor: &anchor,
                nonce: text(&vectors, &["fixed", "registerNonce"]),
                user_key_thumbprint: text(&vectors, &["userKey", "thumbprint"]),
                enrollment_id: text(&vectors, &["fixed", "enrollmentId"]),
                now_seconds: 1_800_000_005,
            },
        )
        .is_none()
    );
}

#[test]
fn the_registration_response_carries_a_verifiable_device_certificate() {
    let file: Value = serde_json::from_str(SIGNED).expect("signed responses");
    let vectors: Value = serde_json::from_str(VECTORS).expect("vectors");
    let anchor = anchor(&file);
    let response = verify_register_response(
        Some(text(&vectors, &["registration", "response", "header"])),
        text(&vectors, &["registration", "response", "rawBody"]),
        &RegisterContext {
            anchor: &anchor,
            nonce: text(&vectors, &["fixed", "registerNonce"]),
            user_key_thumbprint: text(&vectors, &["userKey", "thumbprint"]),
            enrollment_id: text(&vectors, &["fixed", "enrollmentId"]),
            now_seconds: 1_800_000_005,
        },
    )
    .expect("registration verifies");
    let cert = verify_device_cert(
        &response.device_cert_value(),
        &DeviceCertContext {
            anchor: &anchor,
            subject: text(&vectors, &["fixed", "subject"]),
            now_seconds: 1_800_000_005,
        },
    )
    .expect("device cert verifies");
    assert_eq!(
        cert.user_key_thumbprint(),
        text(&vectors, &["userKey", "thumbprint"])
    );
    assert_eq!(
        parse_device_cert_header(text(&vectors, &["deviceCert", "header"])),
        Some((
            text(&vectors, &["deviceCert", "rawBody"]).to_string(),
            text(&vectors, &["deviceCert", "signature"]).to_string()
        ))
    );
    let body = text(&vectors, &["deviceCert", "body"]);
    for bad in [
        String::new(),
        String::from("abc"),
        format!("{body}.x"),
        format!("!{body}.a.b"),
    ] {
        assert!(parse_device_cert_header(&bad).is_none(), "{bad}");
    }
}

#[test]
fn both_revocation_scopes_verify_and_report_their_scope() {
    let file: Value = serde_json::from_str(SIGNED).expect("signed responses");
    let vectors: Value = serde_json::from_str(VECTORS).expect("vectors");
    let anchor = anchor(&file);
    let context = RevocationV2Context {
        anchor: &anchor,
        proof_nonce: text(&vectors, &["fixed", "proofNonce"]),
        user_key_thumbprint: text(&vectors, &["userKey", "thumbprint"]),
        user_key_id: text(&vectors, &["fixed", "userKeyId"]),
        enrollment_id: text(&vectors, &["fixed", "enrollmentId"]),
        now_seconds: 1_800_000_005,
    };
    let user = verify_revocation_v2(
        Some(text(&vectors, &["revocationV2", "userKey", "header"])),
        text(&vectors, &["revocationV2", "userKey", "rawBody"]),
        &context,
    )
    .expect("user-key notice");
    let machine = verify_revocation_v2(
        Some(text(&vectors, &["revocationV2", "machine", "header"])),
        text(&vectors, &["revocationV2", "machine", "rawBody"]),
        &context,
    )
    .expect("machine notice");
    assert!(user.is_user_key_scope() && user.reregister());
    assert!(!machine.is_user_key_scope());
}

#[test]
fn the_v2_enrolment_response_verifies_with_the_mak_named_by_the_console() {
    use crate::enrollment::verify::{EnrollContext, VerifyFailure, verify_enrollment_v2};

    let vectors: Value = serde_json::from_str(VECTORS).expect("vectors");
    let v1: Value = serde_json::from_str(V1_VECTORS).expect("v1 vectors");
    let key = derive_enrollment_key(&parse_token(text(&v1, &["token", "raw"])).expect("token"))
        .expect("key");
    let header = text(&vectors, &["enrollV2", "response", "header"]);
    let body = text(&vectors, &["enrollV2", "response", "rawBody"]);
    let mak = text(&vectors, &["mak", "thumbprint"]);
    let signing = PublicKey {
        kid: text(&vectors, &["configSigningKey", "kid"]).to_string(),
        public_key: text(&vectors, &["configSigningKey", "publicKey"]).to_string(),
    };
    let other = PublicKey {
        kid: text(&vectors, &["otherSigningKey", "kid"]).to_string(),
        public_key: text(&vectors, &["otherSigningKey", "publicKey"]).to_string(),
    };
    let pinned = [signing];
    let foreign = [other];
    let context = EnrollContext {
        console_url: text(&vectors, &["fixed", "consoleUrl"]),
        nonce: text(&vectors, &["fixed", "enrollNonce"]),
        device_thumbprint: text(&vectors, &["deviceKey", "thumbprint"]),
        key: &key,
        pinned_keys: &pinned,
        expected_deployment: Some(text(&vectors, &["fixed", "deploymentId"])),
        now_seconds: 1_800_000_005,
    };
    let verified = verify_enrollment_v2(Some(header), body, &context, Some(mak)).expect("verifies");
    assert_eq!(verified.mak_thumbprint.as_deref(), Some(mak));
    assert_eq!(
        verified.enrollment_id(),
        text(&vectors, &["fixed", "enrollmentId"])
    );
    assert_eq!(verified.fingerprint.len(), 32);
    let refusals: [(EnrollContext<'_>, Option<&str>, VerifyFailure); 7] = [
        (
            EnrollContext { ..context },
            None,
            VerifyFailure::MakMismatch,
        ),
        (
            EnrollContext { ..context },
            Some(text(&vectors, &["userKey", "thumbprint"])),
            VerifyFailure::MakMismatch,
        ),
        (
            EnrollContext {
                console_url: "https://other.example.com",
                ..context
            },
            Some(mak),
            VerifyFailure::ConsoleMismatch,
        ),
        (
            EnrollContext {
                nonce: text(&vectors, &["fixed", "proofNonce"]),
                ..context
            },
            Some(mak),
            VerifyFailure::Envelope(crate::enrollment::envelope::EnvelopeFailure::NonceMismatch),
        ),
        (
            EnrollContext {
                device_thumbprint: text(&vectors, &["userKey", "thumbprint"]),
                ..context
            },
            Some(mak),
            VerifyFailure::Envelope(crate::enrollment::envelope::EnvelopeFailure::AudienceMismatch),
        ),
        (
            EnrollContext {
                pinned_keys: &foreign,
                ..context
            },
            Some(mak),
            VerifyFailure::PinnedKeyMismatch,
        ),
        (
            EnrollContext {
                expected_deployment: Some("22222222-2222-4222-8222-222222222222"),
                ..context
            },
            Some(mak),
            VerifyFailure::DeploymentMismatch,
        ),
    ];
    for (refused, offered, failure) in refusals {
        assert_eq!(
            verify_enrollment_v2(Some(header), body, &refused, offered).err(),
            Some(failure)
        );
    }
    let v1_header = text(&v1, &["enrollmentResponse", "header"]);
    assert!(
        verify_enrollment_v2(Some(v1_header), body, &context, Some(mak)).is_err(),
        "a response signed with another version label is refused"
    );
}

#[test]
fn a_registration_answered_with_a_machine_notice_verifies_under_the_derived_key_id() {
    let file: Value = serde_json::from_str(SIGNED).expect("signed responses");
    let vectors: Value = serde_json::from_str(VECTORS).expect("vectors");
    let anchor = anchor(&file);
    let registration = &vectors["revocationV2"]["registration"];
    let derived = crate::enrollment::user_key_sign::registration_notice_key_id(text(
        &vectors,
        &["userKey", "thumbprint"],
    ));
    let context = RevocationV2Context {
        anchor: &anchor,
        proof_nonce: text(&vectors, &["fixed", "registerNonce"]),
        user_key_thumbprint: text(&vectors, &["userKey", "thumbprint"]),
        user_key_id: &derived,
        enrollment_id: text(&vectors, &["fixed", "enrollmentId"]),
        now_seconds: 1_800_000_005,
    };
    let notice = verify_revocation_v2(
        Some(text(registration, &["header"])),
        text(registration, &["rawBody"]),
        &context,
    )
    .expect("registration notice");
    assert!(!notice.is_user_key_scope());
    assert!(!notice.reregister());
    let wrong_id = text(&vectors, &["fixed", "userKeyId"]);
    assert!(
        verify_revocation_v2(
            Some(text(registration, &["header"])),
            text(registration, &["rawBody"]),
            &RevocationV2Context {
                user_key_id: wrong_id,
                ..context
            },
        )
        .is_none()
    );
}
