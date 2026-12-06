use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::Value;

use super::*;
use crate::enrollment::schema::protocol::{
    DeviceProof, EnrollRequest, EnrollResponse, RevocationNotice, decode_fixed,
};

const VECTORS: &str =
    include_str!("../../../../../platform-core/test/fixtures/enrollment/protocol-vectors.json");
const TOKENS: &str =
    include_str!("../../../../../platform-core/test/fixtures/enrollment/protocol-tokens.json");
const REQUESTS: &str = include_str!(
    "../../../../../platform-core/test/fixtures/enrollment/protocol-enroll-request.json"
);
const RESPONSES: &str = include_str!(
    "../../../../../platform-core/test/fixtures/enrollment/protocol-enroll-response.json"
);
const DEVICE_PROOFS: &str = include_str!(
    "../../../../../platform-core/test/fixtures/enrollment/protocol-device-proof.json"
);
const REVOCATIONS: &str =
    include_str!("../../../../../platform-core/test/fixtures/enrollment/protocol-revocation.json");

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
        assert_eq!(round_trip, case.value, "{}", case.name);
        assert!(case.expected.is_none(), "{}", case.name);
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

fn vectors() -> Value {
    serde_json::from_str(VECTORS).expect("vectors parse")
}

fn text<'a>(value: &'a Value, path: &[&str]) -> &'a str {
    path.iter()
        .fold(value, |node, key| &node[*key])
        .as_str()
        .unwrap_or_else(|| panic!("{path:?} is a string"))
}

fn seed(value: &Value, path: &[&str]) -> [u8; 32] {
    hex::decode(text(value, path))
        .expect("hex")
        .try_into()
        .expect("32 bytes")
}

#[test]
fn every_wire_fixture_case_is_accepted_or_rejected_like_the_console() {
    let total = assert_golden::<EnrollRequest>(REQUESTS)
        + assert_golden::<EnrollResponse>(RESPONSES)
        + assert_golden::<DeviceProof>(DEVICE_PROOFS)
        + assert_golden::<RevocationNotice>(REVOCATIONS);
    assert!(total >= 50, "only {total} cases were checked");
}

#[test]
fn tokens_parse_exactly_like_the_console() {
    let fixtures: Value = serde_json::from_str(TOKENS).expect("tokens parse");
    for case in fixtures["valid"].as_array().expect("valid") {
        let token = parse_token(text(case, &["value"])).expect("valid token");
        assert_eq!(token.token_id(), text(case, &["expected", "tokenId"]));
        assert_eq!(
            encode_secret(&token),
            text(case, &["expected", "secret"]),
            "{}",
            text(case, &["name"])
        );
    }
    for case in fixtures["invalid"].as_array().expect("invalid") {
        assert!(
            parse_token(text(case, &["value"])).is_none(),
            "{} should be rejected",
            text(case, &["name"])
        );
    }
}

fn encode_secret(token: &EnrollmentToken) -> String {
    crate::enrollment::schema::protocol::encode(token.secret())
}

#[test]
fn a_parsed_token_never_prints_its_secret() {
    let vectors = vectors();
    let token = parse_token(text(&vectors, &["token", "raw"])).expect("token");
    let shown = format!("{token:?}");
    assert!(!shown.contains(text(&vectors, &["token", "secret"])));
    assert!(shown.contains(text(&vectors, &["token", "tokenId"])));
}

#[test]
fn the_enrolment_key_and_both_proofs_match_the_vectors() {
    let vectors = vectors();
    let token = parse_token(text(&vectors, &["token", "raw"])).expect("token");
    let key = derive_enrollment_key(&token).expect("key");
    assert_eq!(
        hex::encode(key.as_bytes()),
        text(&vectors, &["token", "enrollmentKeyHex"])
    );
    let client = ClientProofInput {
        console_url: text(&vectors, &["clientProof", "consoleUrl"]),
        nonce: text(&vectors, &["clientProof", "nonce"]),
        device_key_pub: text(&vectors, &["clientProof", "deviceKeyPub"]),
    };
    assert_eq!(
        client_proof_message(&client).as_deref(),
        Some(text(&vectors, &["clientProof", "message"]))
    );
    assert_eq!(
        compute_client_proof(&key, &client).as_deref(),
        Some(text(&vectors, &["clientProof", "proof"]))
    );
    let server = ServerProofInput {
        enrollment_id: text(&vectors, &["serverProof", "enrollmentId"]),
        deployment_id: text(&vectors, &["serverProof", "deploymentId"]),
        kid: text(&vectors, &["serverProof", "kid"]),
        nonce: text(&vectors, &["serverProof", "nonce"]),
        console_url: text(&vectors, &["serverProof", "consoleUrl"]),
    };
    assert_eq!(
        server_proof_message(&server).as_deref(),
        Some(text(&vectors, &["serverProof", "message"]))
    );
    assert!(verify_server_proof(
        &key,
        &server,
        text(&vectors, &["serverProof", "proof"])
    ));
    assert!(!verify_server_proof(
        &key,
        &ServerProofInput {
            console_url: "https://phish.example.com",
            ..server
        },
        text(&vectors, &["serverProof", "proof"])
    ));
    assert!(!verify_server_proof(&key, &server, "not-a-mac"));
}

#[test]
fn proof_fields_containing_a_line_feed_are_refused() {
    let input = ClientProofInput {
        console_url: "https://console.example.com\nx",
        nonce: "YGFiY2RlZmdoaWprbG1ubw",
        device_key_pub: "Kay64UG8yvCyLhqU000LxzYeUm0L_hLIl5S8kyKWbdc",
    };
    assert_eq!(client_proof_message(&input), None);
}

#[test]
fn the_device_key_thumbprint_fingerprint_and_device_proof_match_the_vectors() {
    let vectors = vectors();
    let device = DeviceSigningKey::from_test_seed(seed(&vectors, &["deviceKey", "seedHex"]));
    assert_eq!(
        device.public_key(),
        text(&vectors, &["deviceKey", "publicKey"])
    );
    assert_eq!(
        thumbprint(&device.public_key()).as_deref(),
        Some(text(&vectors, &["deviceKey", "thumbprint"]))
    );
    assert_eq!(thumbprint("short"), None);
    assert_eq!(
        deployment_fingerprint(
            text(&vectors, &["serverProof", "deploymentId"]),
            text(&vectors, &["configSigningKey", "kid"]),
            text(&vectors, &["configSigningKey", "publicKey"]),
        )
        .as_deref(),
        Some(text(&vectors, &["deploymentFingerprint", "fingerprint"]))
    );
    let ts = vectors["deviceProof"]["ts"].as_u64().expect("ts");
    let unsigned = UnsignedDeviceProof {
        enrollment_id: text(&vectors, &["deviceProof", "enrollmentId"]),
        ts,
        nonce: text(&vectors, &["deviceProof", "nonce"]),
    };
    assert_eq!(
        device_proof_message(ProofPurpose::Heartbeat, &unsigned).as_deref(),
        Some(text(&vectors, &["deviceProof", "message"]))
    );
    let signed = device
        .sign_proof(ProofPurpose::Heartbeat, &unsigned)
        .expect("signed");
    assert_eq!(
        signed.signature.as_ref(),
        text(&vectors, &["deviceProof", "signature"])
    );
    let headers = proof_headers(&signed);
    assert_eq!(
        headers,
        [
            (ENROLLMENT_ID_HEADER, unsigned.enrollment_id.to_string()),
            (TIMESTAMP_HEADER, String::from("1800000000")),
            (NONCE_HEADER, unsigned.nonce.to_string()),
            (SIGNATURE_HEADER, signed.signature.as_ref().to_string()),
        ]
    );
}

#[test]
fn the_config_signing_key_id_is_derived_from_its_public_key() {
    let vectors = vectors();
    let signing =
        DeviceSigningKey::from_test_seed(seed(&vectors, &["configSigningKey", "seedHex"]));
    assert_eq!(
        signing.public_key(),
        text(&vectors, &["configSigningKey", "publicKey"])
    );
    assert_eq!(
        crate::config_signature::derive_kid(&signing.public_key()).as_deref(),
        Some(text(&vectors, &["configSigningKey", "kid"]))
    );
}

#[test]
fn fixed_length_base64url_must_be_canonical_and_exact() {
    assert!(decode_fixed("YGFiY2RlZmdoaWprbG1ubw", 16).is_some());
    assert!(decode_fixed("YGFiY2RlZmdoaWprbG1ubx", 16).is_none());
    assert!(decode_fixed("YGFiY2RlZmdoaWprbG1ubw==", 16).is_none());
    assert!(decode_fixed("YGFiY2RlZmdoaWprbG1u", 16).is_none());
    assert!(decode_fixed("", 0).is_none());
    assert_eq!(new_nonce().map(|nonce| nonce.len()), Some(22));
}

#[test]
fn links_carry_the_console_and_the_token_only_in_the_fragment() {
    let vectors = vectors();
    let raw = text(&vectors, &["token", "raw"]);
    let link = format!("ellmgate://enroll?console=https%3A%2F%2Fconsole.example.com#token={raw}");
    let (console, token) = parse_link(&link).expect("link");
    assert_eq!(console, "https://console.example.com");
    assert_eq!(token.token_id(), text(&vectors, &["token", "tokenId"]));
    for invalid in [
        format!("ellmgate://enroll?console=https%3A%2F%2Fconsole.example.com&token={raw}"),
        format!("ellmgate://enroll?console=https%3A%2F%2Fconsole.example.com&x=1#token={raw}"),
        format!("ellmgate://other?console=https%3A%2F%2Fconsole.example.com#token={raw}"),
        format!("https://enroll?console=https%3A%2F%2Fconsole.example.com#token={raw}"),
        format!("ellmgate://enroll?console=https%3A%2F%2Fconsole.example.com#token={raw}&x"),
        format!("ellmgate://enroll?console=ftp%3A%2F%2Fconsole.example.com#token={raw}"),
        format!("ellmgate://enroll/path?console=https%3A%2F%2Fconsole.example.com#token={raw}"),
        String::from("ellmgate://enroll?console=https%3A%2F%2Fconsole.example.com#token=egt_bad"),
        format!(" ellmgate://enroll?console=https%3A%2F%2Fconsole.example.com#token={raw}"),
    ] {
        assert!(
            parse_link(&invalid).is_none(),
            "{invalid} should be rejected"
        );
    }
}
