use serde_json::Value;

use super::tests::{mak_key, number, seed, sign_ed25519, text, vectors};
use super::*;
use crate::enrollment::protocol::ProofPurpose;
use crate::enrollment::schema::protocol::EnrollRequest;
use crate::enrollment::schema::user_key::{
    Ed25519PublicKey, EnrollRequestV2, MachineAttestationRequest, MakProtection, MakRequirement,
    RegisterRequest,
};
use crate::enrollment::user_key_headers::{
    AssertionInput, UnsignedUserKeyProof, assertion_message, parse_assertion_header,
    verify_assertion, verify_mak_heartbeat, verify_user_key_proof,
};

const ED25519_KEYS: &str = include_str!(
    "../../../../../platform-core/test/fixtures/enrollment/user-key-ed25519-keys.json"
);
const AUTHORISATIONS: &str = include_str!(
    "../../../../../platform-core/test/fixtures/enrollment/user-key-machine-attestation-authorisation.json"
);
const ATH_BINDING: &str =
    include_str!("../../../../../platform-core/test/fixtures/enrollment/user-key-ath-binding.json");
const MAK_REQUIREMENTS: &str = include_str!(
    "../../../../../platform-core/test/fixtures/enrollment/user-key-mak-requirement.json"
);

#[test]
fn ed25519_public_keys_are_accepted_or_rejected_like_platform_core() {
    let file: Value = serde_json::from_str(ED25519_KEYS).expect("keys");
    for case in file["cases"].as_array().expect("cases") {
        let parsed = Ed25519PublicKey::try_from(text(case, &["key"]).to_string()).is_ok();
        assert_eq!(
            parsed,
            case["valid"].as_bool().expect("valid"),
            "{}",
            text(case, &["name"])
        );
    }
}

#[test]
fn the_machine_attestation_authorisation_binds_mak_protection_and_replace() {
    let vectors = vectors();
    let file: Value = serde_json::from_str(AUTHORISATIONS).expect("authorisations");
    let context = &file["context"];
    let console = text(context, &["consoleUrl"]);
    let enrollment = text(context, &["enrollmentId"]);
    let nonce = text(context, &["proofNonce"]);
    let device = text(context, &["deviceKeyPub"]);
    let input = MakAttestAuthorisationInput {
        console_url: console,
        enrollment_id: enrollment,
        proof_nonce: nonce,
        mak_thumbprint: text(&vectors, &["mak", "thumbprint"]),
        protection: MakProtection::Tpm,
        replace: false,
    };
    let message = mak_attest_authorisation_message(&input).expect("message");
    assert_eq!(
        message,
        text(
            &vectors,
            &["machineAttestation", "authorisation", "message"]
        )
    );
    assert_eq!(
        sign_ed25519(seed(&vectors, &["deviceKey", "seedHex"]), &message),
        text(
            &vectors,
            &["machineAttestation", "authorisation", "signature"]
        )
    );
    for case in file["cases"].as_array().expect("cases") {
        let request: MachineAttestationRequest =
            serde_json::from_value(case["request"].clone()).expect("request");
        let possession = verify_mak_attest(
            &request,
            &MakAttestInput {
                console_url: console,
                enrollment_id: enrollment,
                proof_nonce: nonce,
                device_key_thumbprint: text(context, &["deviceKeyThumbprint"]),
                mak_thumbprint: &request.mak.public_key.thumbprint(),
            },
        );
        assert_eq!(
            possession,
            case["possession"].as_bool().expect("possession"),
            "{}",
            text(case, &["name"])
        );
        assert_eq!(
            verify_mak_attest_authorisation(device, &request, console, enrollment, nonce),
            case["authorised"].as_bool().expect("authorised"),
            "{}",
            text(case, &["name"])
        );
    }
}

#[test]
fn bearer_hashes_are_bound_to_the_purpose_exactly_like_platform_core() {
    let vectors = vectors();
    let file: Value = serde_json::from_str(ATH_BINDING).expect("ath binding");
    let unsigned = UnsignedUserKeyProof {
        enrollment_id: text(&vectors, &["fixed", "enrollmentId"]),
        user_key_id: text(&vectors, &["fixed", "userKeyId"]),
        ts: number(&vectors, &["fixed", "ts"]),
        nonce: text(&vectors, &["fixed", "proofNonce"]),
    };
    let user = text(&vectors, &["userKey", "publicKey"]);
    let mak = mak_key(&vectors, &["mak", "pub"]);
    let assertion = parse_assertion_header(text(&vectors, &["deviceAssertion", "header"]))
        .expect("vector assertion");
    let request: RegisterRequest =
        serde_json::from_value(vectors["registration"]["request"].clone()).expect("request");
    let cases = file["cases"].as_array().expect("cases");
    assert!(cases.len() >= 12);
    for case in cases {
        let ath = text(case, &["ath"]);
        let signature = text(case, &["signature"]);
        let verified = match text(case, &["kind"]) {
            "proof" => {
                let purpose = ProofPurpose::parse(text(case, &["purpose"])).expect("purpose");
                verify_user_key_proof(user, purpose, &unsigned, ath, signature)
            }
            "heartbeat" => verify_mak_heartbeat(&mak, &unsigned, ath, signature),
            "assertion" => verify_assertion(
                user,
                &assertion.with_signature(signature).expect("signature"),
                &AssertionInput {
                    htm: text(&vectors, &["deviceAssertion", "htm"]),
                    htu: text(&vectors, &["deviceAssertion", "htu"]),
                    ath,
                },
            ),
            "register" => {
                let mut body = vectors["registration"]["request"].clone();
                body["proof"] = Value::from(signature);
                let signed: RegisterRequest = serde_json::from_value(body).expect("request");
                verify_register_proof(&signed, ath)
            }
            other => panic!("unknown kind {other}"),
        };
        assert_eq!(
            verified,
            case["valid"].as_bool().expect("valid"),
            "{}",
            text(case, &["name"])
        );
    }
    assert!(!verify_mak_cosign(&mak, &request, ""));
    assert!(
        assertion_message(
            &AssertionInput {
                htm: "POST",
                htu: "https://gateway.example.com/api/v1/chat",
                ath: "",
            },
            1,
            text(&vectors, &["fixed", "assertionNonce"]),
        )
        .is_none()
    );
}

#[test]
fn the_mak_requirement_refuses_a_version_1_fallback() {
    let file: Value = serde_json::from_str(MAK_REQUIREMENTS).expect("requirements");
    for case in file["cases"].as_array().expect("cases") {
        let request = &case["request"];
        let offered = match request["v"].as_u64() {
            Some(1) => {
                serde_json::from_value::<EnrollRequest>(request.clone()).expect("v1 request");
                false
            }
            _ => serde_json::from_value::<EnrollRequestV2>(request.clone())
                .expect("v2 request")
                .mak
                .is_some(),
        };
        let requirement: MakRequirement =
            serde_json::from_value(case["requirement"].clone()).expect("requirement");
        assert_eq!(
            satisfies_mak_requirement(offered, requirement),
            case["satisfied"].as_bool().expect("satisfied"),
            "{}",
            text(case, &["name"])
        );
    }
    assert_eq!(MAK_REQUIRED, "mak_required");
}
