use std::collections::HashMap;

use serde_json::Value;

use super::*;
use crate::enrollment::mak::MakSigner;
use crate::enrollment::protocol::DeviceSigningKey;
use crate::enrollment::schema::user_key::{
    MachineAttestationRequest, MakProtection, MakPublicKey, RegisterRequest,
};
use crate::enrollment::user_key_headers::{AssertionInput, user_key_proof_headers};
use crate::enrollment::user_key_protocol::{MakPossessionInput, RegisterFields};

const VECTORS: &str =
    include_str!("../../../../../platform-core/test/fixtures/enrollment/user-key-vectors.json");

fn vectors() -> Value {
    serde_json::from_str(VECTORS).expect("vectors parse")
}

fn text<'a>(value: &'a Value, path: &[&str]) -> &'a str {
    path.iter()
        .fold(value, |node, key| &node[*key])
        .as_str()
        .unwrap_or_else(|| panic!("{path:?} is a string"))
}

fn number(value: &Value, path: &[&str]) -> u64 {
    path.iter()
        .fold(value, |node, key| &node[*key])
        .as_u64()
        .unwrap_or_else(|| panic!("{path:?} is a number"))
}

fn seed(value: &Value, path: &[&str]) -> [u8; 32] {
    hex::decode(text(value, path))
        .expect("hex")
        .try_into()
        .expect("32 bytes")
}

fn user_key(vectors: &Value) -> DeviceSigningKey {
    DeviceSigningKey::from_test_seed(seed(vectors, &["userKey", "seedHex"]))
}

fn mak(vectors: &Value) -> MakSigner {
    MakSigner::from_test_scalar(seed(vectors, &["mak", "dHex"]))
}

fn mak_public(vectors: &Value) -> MakPublicKey {
    serde_json::from_value(vectors["mak"]["pub"].clone()).expect("MAK public key")
}

#[test]
fn the_registration_notice_key_id_is_the_version_8_uuid_of_the_vectors() {
    let vectors = vectors();
    let registration = &vectors["revocationV2"]["registration"];
    assert_eq!(
        registration_notice_key_id(text(registration, &["thumbprint"])),
        text(registration, &["userKeyId"])
    );
    let other = registration_notice_key_id(text(&vectors, &["otherUserKey", "thumbprint"]));
    assert_ne!(other, text(registration, &["userKeyId"]));
    assert_eq!(&other[14..15], "8");
    assert!(matches!(&other[19..20], "8" | "9" | "a" | "b"));
}

#[test]
fn a_registration_request_is_reproduced_byte_for_byte_with_the_mak_co_signature() {
    let vectors = vectors();
    let expected: RegisterRequest =
        serde_json::from_value(vectors["registration"]["request"].clone()).expect("request");
    let key = user_key(&vectors);
    let signer = mak(&vectors);
    let sign = |message: &[u8]| Some(signer.sign_signature(message));
    let fields = RegisterFields {
        console_url: text(&vectors, &["fixed", "consoleUrl"]),
        enrollment_id: text(&vectors, &["fixed", "enrollmentId"]),
        user_key_pub: &key.public_key(),
        os_account: text(&vectors, &["osAccount", "value"]),
        ts: number(&vectors, &["fixed", "ts"]),
        nonce: text(&vectors, &["fixed", "registerNonce"]),
    };
    let built = build_register_request(
        &key,
        &fields,
        text(&vectors, &["bearer", "ath"]),
        Some(&sign),
        expected.reported.clone(),
    )
    .expect("request");
    assert_eq!(
        serde_json::to_value(&built).expect("serialises"),
        vectors["registration"]["request"]
    );
    let asserted = build_register_request(
        &key,
        &fields,
        text(&vectors, &["bearer", "ath"]),
        None,
        None,
    )
    .expect("asserted request");
    assert!(asserted.mak_cosign.is_none());
    assert_eq!(asserted.proof, expected.proof);
}

#[test]
fn a_registration_is_refused_for_a_foreign_key_or_a_missing_bearer_hash() {
    let vectors = vectors();
    let key = user_key(&vectors);
    let other = DeviceSigningKey::from_test_seed(seed(&vectors, &["otherUserKey", "seedHex"]));
    let fields = RegisterFields {
        console_url: text(&vectors, &["fixed", "consoleUrl"]),
        enrollment_id: text(&vectors, &["fixed", "enrollmentId"]),
        user_key_pub: &other.public_key(),
        os_account: text(&vectors, &["osAccount", "value"]),
        ts: number(&vectors, &["fixed", "ts"]),
        nonce: text(&vectors, &["fixed", "registerNonce"]),
    };
    let ath = text(&vectors, &["bearer", "ath"]);
    assert!(build_register_request(&key, &fields, ath, None, None).is_none());
    let own = key.public_key();
    let fields = RegisterFields {
        user_key_pub: &own,
        ..fields
    };
    assert!(build_register_request(&key, &fields, "", None, None).is_none());
    let refuse = |_: &[u8]| None;
    assert!(build_register_request(&key, &fields, ath, Some(&refuse), None).is_none());
}

#[test]
fn user_key_proof_headers_and_the_heartbeat_attestation_match_the_vectors() {
    let vectors = vectors();
    let key = user_key(&vectors);
    let signer = mak(&vectors);
    let unsigned = UnsignedUserKeyProof {
        enrollment_id: text(&vectors, &["fixed", "enrollmentId"]),
        user_key_id: text(&vectors, &["fixed", "userKeyId"]),
        ts: number(&vectors, &["fixed", "ts"]),
        nonce: text(&vectors, &["fixed", "proofNonce"]),
    };
    let ath = text(&vectors, &["bearer", "ath"]);
    let proof = sign_user_key_proof(&key, ProofPurpose::Heartbeat, &unsigned, ath).expect("proof");
    let sign = |message: &[u8]| Some(signer.sign_signature(message));
    let attestation = sign_heartbeat_attestation(&unsigned, ath, &sign).expect("attestation");
    let expected: HashMap<String, String> = vectors["userKeyProof"]["headers"]
        .as_object()
        .expect("headers")
        .iter()
        .map(|(name, value)| {
            (
                name.to_ascii_lowercase(),
                value.as_str().expect("value").to_string(),
            )
        })
        .collect();
    let built: HashMap<String, String> = user_key_proof_headers(&proof, Some(&attestation))
        .into_iter()
        .map(|(name, value)| (name.to_string(), value))
        .collect();
    assert_eq!(built, expected);
    let relinquish =
        sign_user_key_proof(&key, ProofPurpose::Relinquish, &unsigned, "").expect("relinquish");
    assert_eq!(
        relinquish.signature.as_ref(),
        text(
            &vectors,
            &["userKeyProof", "proofs", "relinquish", "signature"]
        )
    );
    assert!(sign_user_key_proof(&key, ProofPurpose::Relinquish, &unsigned, ath).is_none());
    assert!(sign_user_key_proof(&key, ProofPurpose::Config, &unsigned, "").is_none());
    assert!(sign_user_key_proof(&key, ProofPurpose::Unenroll, &unsigned, ath).is_none());
    assert!(sign_user_key_proof(&key, ProofPurpose::Attest, &unsigned, ath).is_none());
    assert!(sign_heartbeat_attestation(&unsigned, "", &sign).is_none());
}

#[test]
fn a_device_assertion_header_matches_the_vector() {
    let vectors = vectors();
    let key = user_key(&vectors);
    let input = AssertionInput {
        htm: text(&vectors, &["deviceAssertion", "htm"]),
        htu: text(&vectors, &["deviceAssertion", "htu"]),
        ath: text(&vectors, &["bearer", "ath"]),
    };
    assert_eq!(
        device_assertion_header(
            &key,
            &input,
            number(&vectors, &["deviceAssertion", "ts"]),
            text(&vectors, &["deviceAssertion", "nonce"]),
        )
        .as_deref(),
        Some(text(&vectors, &["deviceAssertion", "header"]))
    );
    assert!(
        device_assertion_header(
            &key,
            &AssertionInput { ath: "", ..input },
            1,
            text(&vectors, &["deviceAssertion", "nonce"]),
        )
        .is_none()
    );
    assert!(device_assertion_header(&key, &input, 1, "short").is_none());
}

#[test]
fn the_mak_offer_and_machine_attestation_request_match_the_vectors() {
    let vectors = vectors();
    let signer = mak(&vectors);
    let sign = |message: &[u8]| Some(signer.sign_signature(message));
    let public = mak_public(&vectors);
    let device = DeviceSigningKey::from_test_seed(seed(&vectors, &["deviceKey", "seedHex"]));
    let thumbprint = public.thumbprint();
    let offer = build_mak_offer(
        &MakPossessionInput {
            console_url: text(&vectors, &["fixed", "consoleUrl"]),
            nonce: text(&vectors, &["fixed", "enrollNonce"]),
            device_key_pub: &device.public_key(),
            mak_thumbprint: &thumbprint,
        },
        &public,
        MakProtection::Tpm,
        &sign,
    )
    .expect("offer");
    assert_eq!(
        serde_json::to_value(&offer).expect("offer"),
        vectors["enrollV2"]["request"]["mak"]
    );
    let request = build_machine_attestation_request(
        &MachineAttestationBuild {
            console_url: text(&vectors, &["fixed", "consoleUrl"]),
            enrollment_id: text(&vectors, &["fixed", "enrollmentId"]),
            proof_nonce: text(&vectors, &["fixed", "proofNonce"]),
            device: &device,
            mak: &public,
            protection: MakProtection::Tpm,
            replace: false,
        },
        &sign,
    )
    .expect("request");
    let expected: MachineAttestationRequest =
        serde_json::from_value(vectors["machineAttestation"]["request"].clone()).expect("vector");
    assert_eq!(request, expected);
    let replace = build_machine_attestation_request(
        &MachineAttestationBuild {
            console_url: text(&vectors, &["fixed", "consoleUrl"]),
            enrollment_id: text(&vectors, &["fixed", "enrollmentId"]),
            proof_nonce: text(&vectors, &["fixed", "proofNonce"]),
            device: &device,
            mak: &public,
            protection: MakProtection::Software,
            replace: true,
        },
        &sign,
    )
    .expect("replace request");
    assert_eq!(replace.replace, Some(true));
    assert_ne!(replace.authorisation, expected.authorisation);
}
