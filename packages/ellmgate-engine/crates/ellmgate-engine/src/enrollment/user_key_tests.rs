use std::collections::HashMap;

use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::Value;

use super::*;
use crate::enrollment::mak::{self, MakSigner};
use crate::enrollment::protocol::{
    ProofKind, ProofPurpose, accepts_purpose, derive_enrollment_key, parse_token,
};
use crate::enrollment::schema::protocol::encode;
use crate::enrollment::schema::user_key::{
    EnrollRequestV2, EnrollResponseV2, MachineAttestationDocument, MachineAttestationRequest,
    MachineAttestationResponse, MachineUserKeysDocument, MakProtection, MakPublicKey,
    RegisterRequest, RegisterResponse, RelinquishRequest, RelinquishResponse, UserKeyProof,
};
use crate::enrollment::schema::user_key_documents::{
    DeviceCert, RevocationFeedV2, RevocationNoticeV2,
};
use crate::enrollment::user_key_headers::*;

const VECTORS: &str =
    include_str!("../../../../../platform-core/test/fixtures/enrollment/user-key-vectors.json");
const V1_VECTORS: &str =
    include_str!("../../../../../platform-core/test/fixtures/enrollment/protocol-vectors.json");
const ECDSA: &str =
    include_str!("../../../../../platform-core/test/fixtures/enrollment/user-key-ecdsa.json");
const HEADERS: &str = include_str!(
    "../../../../../platform-core/test/fixtures/enrollment/user-key-proof-headers.json"
);
const ASSERTIONS: &str = include_str!(
    "../../../../../platform-core/test/fixtures/enrollment/user-key-device-assertion.json"
);
const ENROLL_REQUESTS: &str = include_str!(
    "../../../../../platform-core/test/fixtures/enrollment/user-key-enroll-request-v2.json"
);
const ENROLL_RESPONSES: &str = include_str!(
    "../../../../../platform-core/test/fixtures/enrollment/user-key-enroll-response-v2.json"
);
const ATTEST_REQUESTS: &str = include_str!(
    "../../../../../platform-core/test/fixtures/enrollment/user-key-machine-attestation-request.json"
);
const ATTEST_RESPONSES: &str = include_str!(
    "../../../../../platform-core/test/fixtures/enrollment/user-key-machine-attestation-response.json"
);
const REGISTER_REQUESTS: &str = include_str!(
    "../../../../../platform-core/test/fixtures/enrollment/user-key-registration-request.json"
);
const REGISTER_RESPONSES: &str = include_str!(
    "../../../../../platform-core/test/fixtures/enrollment/user-key-registration-response.json"
);
const PROOFS: &str =
    include_str!("../../../../../platform-core/test/fixtures/enrollment/user-key-proof.json");
const RELINQUISH_REQUESTS: &str = include_str!(
    "../../../../../platform-core/test/fixtures/enrollment/user-key-relinquish-request.json"
);
const RELINQUISH_RESPONSES: &str = include_str!(
    "../../../../../platform-core/test/fixtures/enrollment/user-key-relinquish-response.json"
);
const NOTICES: &str = include_str!(
    "../../../../../platform-core/test/fixtures/enrollment/user-key-revocation-notice-v2.json"
);
const FEEDS: &str = include_str!(
    "../../../../../platform-core/test/fixtures/enrollment/user-key-revocation-feed-v2.json"
);
const MACHINE_DOCUMENTS: &str = include_str!(
    "../../../../../platform-core/test/fixtures/enrollment/user-key-machine-document.json"
);
const ATTESTATION_DOCUMENTS: &str = include_str!(
    "../../../../../platform-core/test/fixtures/enrollment/user-key-machine-attestation-document.json"
);
const CERTS: &str =
    include_str!("../../../../../platform-core/test/fixtures/enrollment/user-key-device-cert.json");

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct ValidCase {
    name: String,
    value: Value,
    expected: Option<Value>,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct InvalidCase {
    name: String,
    value: Value,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct FixtureFile {
    valid: Vec<ValidCase>,
    invalid: Vec<InvalidCase>,
}

fn assert_golden<T: DeserializeOwned + Serialize>(raw: &str) -> usize {
    let fixtures: FixtureFile = serde_json::from_str(raw).expect("fixture file parses");
    assert!(!fixtures.valid.is_empty() && !fixtures.invalid.is_empty());
    let count = fixtures.valid.len() + fixtures.invalid.len();
    for case in fixtures.valid {
        let parsed: T = serde_json::from_value(case.value.clone())
            .unwrap_or_else(|error| panic!("{} should parse: {error}", case.name));
        let round_trip = serde_json::to_value(&parsed).expect("serialises");
        assert_eq!(
            round_trip,
            case.expected.unwrap_or(case.value),
            "{}",
            case.name
        );
    }
    for case in fixtures.invalid {
        assert!(
            serde_json::from_value::<T>(case.value).is_err(),
            "{} should be rejected",
            case.name
        );
    }
    count
}

pub(super) fn vectors() -> Value {
    serde_json::from_str(VECTORS).expect("vectors parse")
}

pub(super) fn text<'a>(value: &'a Value, path: &[&str]) -> &'a str {
    path.iter()
        .fold(value, |node, key| &node[*key])
        .as_str()
        .unwrap_or_else(|| panic!("{path:?} is a string"))
}

pub(super) fn number(value: &Value, path: &[&str]) -> u64 {
    path.iter()
        .fold(value, |node, key| &node[*key])
        .as_u64()
        .unwrap_or_else(|| panic!("{path:?} is a number"))
}

pub(super) fn seed(value: &Value, path: &[&str]) -> [u8; 32] {
    hex::decode(text(value, path))
        .expect("hex")
        .try_into()
        .expect("32 bytes")
}

pub(super) fn mak_key(value: &Value, path: &[&str]) -> MakPublicKey {
    let node = path.iter().fold(value, |node, key| &node[*key]);
    serde_json::from_value(node.clone()).expect("MAK public key")
}

pub(super) fn sign_ed25519(seed: [u8; 32], message: &str) -> String {
    use ed25519_dalek::Signer;
    crate::enrollment::schema::protocol::encode(
        &ed25519_dalek::SigningKey::from_bytes(&seed)
            .sign(message.as_bytes())
            .to_bytes(),
    )
}

#[test]
fn every_user_key_schema_fixture_is_accepted_or_rejected_like_platform_core() {
    let total = assert_golden::<EnrollRequestV2>(ENROLL_REQUESTS)
        + assert_golden::<EnrollResponseV2>(ENROLL_RESPONSES)
        + assert_golden::<MachineAttestationRequest>(ATTEST_REQUESTS)
        + assert_golden::<MachineAttestationResponse>(ATTEST_RESPONSES)
        + assert_golden::<RegisterRequest>(REGISTER_REQUESTS)
        + assert_golden::<RegisterResponse>(REGISTER_RESPONSES)
        + assert_golden::<UserKeyProof>(PROOFS)
        + assert_golden::<RelinquishRequest>(RELINQUISH_REQUESTS)
        + assert_golden::<RelinquishResponse>(RELINQUISH_RESPONSES)
        + assert_golden::<RevocationNoticeV2>(NOTICES)
        + assert_golden::<RevocationFeedV2>(FEEDS)
        + assert_golden::<DeviceCert>(CERTS)
        + assert_golden::<MachineUserKeysDocument>(MACHINE_DOCUMENTS)
        + assert_golden::<MachineAttestationDocument>(ATTESTATION_DOCUMENTS);
    assert!(total >= 130, "only {total} cases were checked");
}

#[test]
fn the_mak_thumbprint_and_curve_check_match_the_vectors() {
    let vectors = vectors();
    let key = mak_key(&vectors, &["mak", "pub"]);
    assert_eq!(
        key.thumbprint_input(),
        text(&vectors, &["mak", "thumbprintInput"])
    );
    assert_eq!(key.thumbprint(), text(&vectors, &["mak", "thumbprint"]));
    assert_eq!(
        mak_key(&vectors, &["otherMak", "pub"]).thumbprint(),
        text(&vectors, &["otherMak", "thumbprint"])
    );
    let x = text(&vectors, &["mak", "pub", "x"]);
    let y = text(&vectors, &["mak", "pub", "y"]);
    assert!(mak::is_on_curve(x, y));
    assert!(!mak::is_on_curve(y, x));
    assert!(!mak::is_on_curve("short", y));
}

#[test]
fn every_es256_case_verifies_exactly_like_platform_core() {
    let file: Value = serde_json::from_str(ECDSA).expect("ecdsa");
    let key: MakPublicKey = serde_json::from_value(file["publicKey"].clone()).expect("key");
    let cases = file["cases"].as_array().expect("cases");
    assert!(cases.len() >= 10);
    for case in cases {
        let expected = case["valid"].as_bool().expect("valid");
        assert_eq!(
            key.verify(
                text(case, &["signature"]),
                text(case, &["message"]).as_bytes()
            ),
            expected,
            "{}",
            text(case, &["name"])
        );
    }
}

#[test]
fn a_mak_signature_is_p1363_and_bound_to_its_message() {
    let vectors = vectors();
    let signer = MakSigner::from_test_scalar(seed(&vectors, &["mak", "dHex"]));
    let key = mak_key(&vectors, &["mak", "pub"]);
    assert_eq!(signer.public_key(), Some(key.clone()));
    let message = text(&vectors, &["registration", "makCosign", "message"]);
    let signature = signer.sign(message.as_bytes());
    assert_eq!(signature.len(), 86);
    assert!(key.verify(&signature, message.as_bytes()));
    assert!(!key.verify(&signature, format!("{message}x").as_bytes()));
    assert_eq!(
        signature,
        text(&vectors, &["registration", "makCosign", "signature"]),
        "RFC 6979 signatures are reproduced byte for byte"
    );
}

#[test]
fn ath_and_the_os_account_hash_match_the_vectors() {
    let vectors = vectors();
    assert_eq!(
        ath(text(&vectors, &["bearer", "value"])).as_deref(),
        Some(text(&vectors, &["bearer", "ath"]))
    );
    assert_eq!(
        ath(text(&vectors, &["bearer", "otherValue"])).as_deref(),
        Some(text(&vectors, &["bearer", "otherAth"]))
    );
    assert_eq!(ath(""), None);
    assert_eq!(ath("bearer with space"), None);
    assert_eq!(ath("bearér"), None);
    let salt = text(&vectors, &["osAccount", "salt"]);
    let enrollment = text(&vectors, &["osAccount", "enrollmentId"]);
    let principal = text(&vectors, &["osAccount", "osPrincipal"]);
    assert_eq!(
        os_account_input(enrollment, principal).as_deref(),
        Some(text(&vectors, &["osAccount", "input"]))
    );
    assert_eq!(
        os_account(salt, enrollment, principal).as_deref(),
        Some(text(&vectors, &["osAccount", "value"]))
    );
    assert_eq!(os_account(salt, enrollment, ""), None);
    assert_eq!(os_account("short", enrollment, principal), None);
    assert_ne!(
        os_account(&encode(&[7u8; 32]), enrollment, principal).as_deref(),
        Some(text(&vectors, &["osAccount", "value"]))
    );
}

fn enrollment_key() -> crate::enrollment::protocol::EnrollmentKey {
    let v1: Value = serde_json::from_str(V1_VECTORS).expect("v1 vectors");
    let token = parse_token(text(&v1, &["token", "raw"])).expect("token");
    derive_enrollment_key(&token).expect("key")
}

#[test]
fn the_v2_enrolment_proofs_match_the_vectors() {
    let vectors = vectors();
    let key = enrollment_key();
    let with_mak = ClientProofV2Input {
        console_url: text(&vectors, &["fixed", "consoleUrl"]),
        nonce: text(&vectors, &["fixed", "enrollNonce"]),
        device_key_pub: text(&vectors, &["deviceKey", "publicKey"]),
        mak_thumbprint: Some(text(&vectors, &["mak", "thumbprint"])),
        mak_protection: Some(MakProtection::Tpm.as_str()),
    };
    assert_eq!(
        client_proof_v2_message(&with_mak).as_deref(),
        Some(text(
            &vectors,
            &["enrollV2", "clientProofWithMak", "message"]
        ))
    );
    assert_eq!(
        compute_client_proof_v2(&key, &with_mak).as_deref(),
        Some(text(&vectors, &["enrollV2", "clientProofWithMak", "proof"]))
    );
    let without = ClientProofV2Input {
        mak_thumbprint: None,
        mak_protection: None,
        ..with_mak
    };
    assert_eq!(
        compute_client_proof_v2(&key, &without).as_deref(),
        Some(text(
            &vectors,
            &["enrollV2", "clientProofWithoutMak", "proof"]
        ))
    );
    let server = ServerProofV2Input {
        enrollment_id: text(&vectors, &["fixed", "enrollmentId"]),
        deployment_id: text(&vectors, &["fixed", "deploymentId"]),
        kid: text(&vectors, &["configSigningKey", "kid"]),
        nonce: text(&vectors, &["fixed", "enrollNonce"]),
        console_url: text(&vectors, &["fixed", "consoleUrl"]),
        mak_thumbprint: Some(text(&vectors, &["mak", "thumbprint"])),
    };
    assert_eq!(
        server_proof_v2_message(&server).as_deref(),
        Some(text(
            &vectors,
            &["enrollV2", "serverProofWithMak", "message"]
        ))
    );
    let proof = text(&vectors, &["enrollV2", "serverProofWithMak", "proof"]);
    assert!(verify_server_proof_v2(&key, &server, proof));
    assert!(!verify_server_proof_v2(
        &key,
        &ServerProofV2Input {
            mak_thumbprint: None,
            ..server
        },
        proof
    ));
    assert!(verify_server_proof_v2(
        &key,
        &ServerProofV2Input {
            mak_thumbprint: None,
            ..server
        },
        text(&vectors, &["enrollV2", "serverProofWithoutMak", "proof"])
    ));
}

#[test]
fn the_mak_possession_binds_the_console_nonce_and_device_key() {
    let vectors = vectors();
    let request: EnrollRequestV2 =
        serde_json::from_value(vectors["enrollV2"]["request"].clone()).expect("request");
    let thumbprint = request
        .mak
        .as_ref()
        .map(|mak| mak.public_key.thumbprint())
        .expect("mak");
    let input = MakPossessionInput {
        console_url: request.console_url.as_ref(),
        nonce: request.nonce.as_ref(),
        device_key_pub: request.device_key_pub.as_ref(),
        mak_thumbprint: &thumbprint,
    };
    assert_eq!(
        mak_possession_message(&input).as_deref(),
        Some(text(&vectors, &["enrollV2", "possession", "message"]))
    );
    assert!(verify_mak_possession(&request));
    let mut relayed = vectors["enrollV2"]["request"].clone();
    relayed["consoleUrl"] = Value::from("https://console.example.com.phish.test");
    let relayed: EnrollRequestV2 = serde_json::from_value(relayed).expect("relayed");
    assert!(!verify_mak_possession(&relayed));
}

#[test]
fn the_machine_attestation_possession_matches_the_vector() {
    let vectors = vectors();
    let request: MachineAttestationRequest =
        serde_json::from_value(vectors["machineAttestation"]["request"].clone()).expect("request");
    let input = MakAttestInput {
        console_url: text(&vectors, &["fixed", "consoleUrl"]),
        enrollment_id: text(&vectors, &["fixed", "enrollmentId"]),
        proof_nonce: text(&vectors, &["fixed", "proofNonce"]),
        device_key_thumbprint: text(&vectors, &["deviceKey", "thumbprint"]),
        mak_thumbprint: text(&vectors, &["mak", "thumbprint"]),
    };
    assert_eq!(
        mak_attest_message(&input).as_deref(),
        Some(text(
            &vectors,
            &["machineAttestation", "possession", "message"]
        ))
    );
    assert!(verify_mak_attest(&request, &input));
    assert!(!verify_mak_attest(
        &request,
        &MakAttestInput {
            proof_nonce: text(&vectors, &["fixed", "registerNonce"]),
            ..input
        }
    ));
    assert!(!verify_mak_attest(
        &request,
        &MakAttestInput {
            mak_thumbprint: text(&vectors, &["otherMak", "thumbprint"]),
            ..input
        }
    ));
}

#[test]
fn the_registration_proof_and_co_signature_match_the_vectors() {
    let vectors = vectors();
    let request: RegisterRequest =
        serde_json::from_value(vectors["registration"]["request"].clone()).expect("request");
    let bearer = text(&vectors, &["bearer", "ath"]);
    let other = text(&vectors, &["bearer", "otherAth"]);
    let message = register_proof_message(&RegisterFields::of(&request), bearer).expect("message");
    assert_eq!(
        message,
        text(&vectors, &["registration", "proof", "message"])
    );
    assert_eq!(
        sign_ed25519(seed(&vectors, &["userKey", "seedHex"]), &message),
        text(&vectors, &["registration", "proof", "signature"])
    );
    assert!(verify_register_proof(&request, bearer));
    assert!(!verify_register_proof(&request, other));
    let mak = mak_key(&vectors, &["mak", "pub"]);
    assert_eq!(
        mak_cosign_message(&RegisterFields::of(&request), bearer).as_deref(),
        Some(text(&vectors, &["registration", "makCosign", "message"]))
    );
    assert!(verify_mak_cosign(&mak, &request, bearer));
    assert!(!verify_mak_cosign(&mak, &request, other));
    assert!(!verify_mak_cosign(
        &mak_key(&vectors, &["otherMak", "pub"]),
        &request,
        bearer
    ));
    let mut asserted = vectors["registration"]["request"].clone();
    if let Some(object) = asserted.as_object_mut() {
        object.remove("makCosign");
    }
    let asserted: RegisterRequest = serde_json::from_value(asserted).expect("asserted");
    assert!(!verify_mak_cosign(&mak, &asserted, bearer));
}

#[test]
fn user_key_proofs_match_the_vectors_for_every_purpose() {
    let vectors = vectors();
    let user_seed = seed(&vectors, &["userKey", "seedHex"]);
    let public_key = text(&vectors, &["userKey", "publicKey"]);
    let unsigned = UnsignedUserKeyProof {
        enrollment_id: text(&vectors, &["fixed", "enrollmentId"]),
        user_key_id: text(&vectors, &["fixed", "userKeyId"]),
        ts: number(&vectors, &["fixed", "ts"]),
        nonce: text(&vectors, &["fixed", "proofNonce"]),
    };
    for purpose in [
        ProofPurpose::Heartbeat,
        ProofPurpose::Bootstrap,
        ProofPurpose::Config,
        ProofPurpose::Audit,
        ProofPurpose::Logs,
        ProofPurpose::Packs,
        ProofPurpose::Relinquish,
    ] {
        let vector = &vectors["userKeyProof"]["proofs"][purpose.as_str()];
        let bearer = text(vector, &["ath"]);
        let message = user_key_proof_message(purpose, &unsigned, bearer).expect("message");
        assert_eq!(message, text(vector, &["message"]));
        let signature = sign_ed25519(user_seed, &message);
        assert_eq!(signature, text(vector, &["signature"]));
        assert!(verify_user_key_proof(
            public_key, purpose, &unsigned, bearer, &signature
        ));
    }
    let heartbeat = text(
        &vectors,
        &["userKeyProof", "proofs", "heartbeat", "signature"],
    );
    let bearer = text(&vectors, &["bearer", "ath"]);
    assert!(!verify_user_key_proof(
        public_key,
        ProofPurpose::Config,
        &unsigned,
        bearer,
        heartbeat
    ));
    assert!(!verify_user_key_proof(
        public_key,
        ProofPurpose::Heartbeat,
        &unsigned,
        text(&vectors, &["bearer", "otherAth"]),
        heartbeat
    ));
    assert!(!verify_user_key_proof(
        public_key,
        ProofPurpose::Unenroll,
        &unsigned,
        bearer,
        heartbeat
    ));
    let mak = mak_key(&vectors, &["mak", "pub"]);
    let attestation = text(
        &vectors,
        &["userKeyProof", "machineAttestation", "signature"],
    );
    assert_eq!(
        mak_heartbeat_message(&unsigned, bearer).as_deref(),
        Some(text(
            &vectors,
            &["userKeyProof", "machineAttestation", "message"]
        ))
    );
    assert!(verify_mak_heartbeat(&mak, &unsigned, bearer, attestation));
    assert!(!verify_mak_heartbeat(
        &mak,
        &unsigned,
        text(&vectors, &["bearer", "otherAth"]),
        attestation
    ));
}

#[test]
fn every_proof_header_combination_is_classified_like_platform_core() {
    let file: Value = serde_json::from_str(HEADERS).expect("headers");
    let cases = file["cases"].as_array().expect("cases");
    assert!(cases.len() >= 25);
    for case in cases {
        let headers: HashMap<String, String> = case["headers"]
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
        let purpose = ProofPurpose::parse(text(case, &["purpose"])).expect("purpose");
        let result = read_proof_headers(
            |name| headers.get(&name.to_ascii_lowercase()).map(String::as_str),
            purpose,
        );
        assert_eq!(
            result.kind(),
            text(case, &["expected"]),
            "{}",
            text(case, &["name"])
        );
        if let ProofHeaders::Device(proof) = &result {
            assert_eq!(
                proof.enrollment_id.as_ref(),
                headers["x-ellmgate-enrollment-id"]
            );
        }
    }
    for pairing in file["pairings"].as_array().expect("pairings") {
        let kind = match text(pairing, &["kind"]) {
            "device" => ProofKind::Device,
            _ => ProofKind::UserKey,
        };
        let purpose = ProofPurpose::parse(text(pairing, &["purpose"])).expect("purpose");
        assert_eq!(
            accepts_purpose(kind, purpose),
            pairing["accepted"].as_bool().expect("accepted"),
            "{kind:?} {purpose:?}"
        );
    }
}

#[test]
fn a_parsed_user_key_header_set_carries_the_proof_and_attestation() {
    let vectors = vectors();
    let headers: HashMap<String, String> = vectors["userKeyProof"]["headers"]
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
    let result = read_proof_headers(
        |name| headers.get(&name.to_ascii_lowercase()).map(String::as_str),
        ProofPurpose::Heartbeat,
    );
    let ProofHeaders::UserKey {
        proof,
        machine_attestation,
    } = result
    else {
        panic!("expected a user-key header set");
    };
    assert_eq!(
        proof.user_key_id.as_ref(),
        text(&vectors, &["fixed", "userKeyId"])
    );
    assert_eq!(
        machine_attestation.as_ref().map(AsRef::as_ref),
        Some(text(
            &vectors,
            &["userKeyProof", "machineAttestation", "signature"]
        ))
    );
    let built = user_key_proof_headers(&proof, machine_attestation.as_ref());
    for (name, value) in built {
        assert_eq!(
            headers.get(name).map(String::as_str),
            Some(value.as_str()),
            "{name}"
        );
    }
}

#[test]
fn relinquish_bodies_parse_exactly_like_platform_core() {
    assert_eq!(
        parse_relinquish_body(""),
        Some(RelinquishRequest::default())
    );
    assert_eq!(
        parse_relinquish_body("{}"),
        Some(RelinquishRequest::default())
    );
    assert!(
        parse_relinquish_body(r#"{"reason":"idp_refused"}"#)
            .is_some_and(|body| body.is_idp_refusal())
    );
    for raw in [
        " ",
        "null",
        "[]",
        r#"{"reason":"admin"}"#,
        "{",
        r#"{"reason":"idp_refused","x":1}"#,
        r#"{"reason":"idp_refused","reason":"idp_refused"}"#,
    ] {
        assert!(parse_relinquish_body(raw).is_none(), "{raw}");
    }
    let padded = format!("{{}}{}", " ".repeat(MAX_RELINQUISH_BYTES));
    assert!(parse_relinquish_body(&padded).is_none());
}

#[test]
fn device_assertions_match_the_vectors_and_canonicalise_like_dpop() {
    let vectors = vectors();
    let file: Value = serde_json::from_str(ASSERTIONS).expect("assertions");
    for pair in file["htu"].as_array().expect("htu") {
        assert_eq!(
            canonical_htu(text(pair, &["input"])),
            text(pair, &["canonical"]),
            "{}",
            text(pair, &["input"])
        );
    }
    for case in file["headers"].as_array().expect("headers") {
        assert_eq!(
            parse_assertion_header(text(case, &["value"])).is_some(),
            case["valid"].as_bool().expect("valid"),
            "{}",
            text(case, &["name"])
        );
    }
    let header = text(&vectors, &["deviceAssertion", "header"]);
    let parsed = parse_assertion_header(header).expect("vector header");
    let public_key = text(&vectors, &["userKey", "publicKey"]);
    for case in file["verification"].as_array().expect("verification") {
        let input = AssertionInput {
            htm: text(case, &["htm"]),
            htu: text(case, &["htu"]),
            ath: text(case, &["ath"]),
        };
        assert_eq!(
            verify_assertion(public_key, &parsed, &input),
            case["valid"].as_bool().expect("valid"),
            "{}",
            text(case, &["name"])
        );
    }
    let input = AssertionInput {
        htm: text(&vectors, &["deviceAssertion", "htm"]),
        htu: text(&vectors, &["deviceAssertion", "htu"]),
        ath: text(&vectors, &["bearer", "ath"]),
    };
    let ts = number(&vectors, &["deviceAssertion", "ts"]);
    let nonce = text(&vectors, &["deviceAssertion", "nonce"]);
    let message = assertion_message(&input, ts, nonce).expect("message");
    assert_eq!(message, text(&vectors, &["deviceAssertion", "message"]));
    assert_eq!(
        format!(
            "{ts}.{nonce}.{}",
            sign_ed25519(seed(&vectors, &["userKey", "seedHex"]), &message)
        ),
        header
    );
    assert!(!verify_assertion(
        text(&vectors, &["otherUserKey", "publicKey"]),
        &parsed,
        &input
    ));
}

#[test]
fn constants_are_those_of_the_design() {
    assert_eq!(USER_KEY_PROOF_DOMAIN, "ellmgate-user-key-proof-v1");
    assert_eq!(USER_KEY_REGISTER_DOMAIN, "ellmgate-user-key-register-v1");
    assert_eq!(MAK_POSSESSION_DOMAIN, "ellmgate-mak-possession-v1");
    assert_eq!(MAK_COSIGN_DOMAIN, "ellmgate-mak-cosign-v1");
    assert_eq!(MAK_HEARTBEAT_DOMAIN, "ellmgate-mak-heartbeat-v1");
    assert_eq!(MAK_ATTEST_DOMAIN, "ellmgate-mak-attest-v1");
    assert_eq!(OS_ACCOUNT_DOMAIN, "ellmgate-os-account-v1");
    assert_eq!(DEVICE_ASSERTION_DOMAIN, "ellmgate-device-assertion-v1");
    assert_eq!(USER_KEY_ID_HEADER, "x-ellmgate-user-key-id");
    assert_eq!(MACHINE_ATTESTATION_HEADER, "x-ellmgate-machine-attestation");
}
