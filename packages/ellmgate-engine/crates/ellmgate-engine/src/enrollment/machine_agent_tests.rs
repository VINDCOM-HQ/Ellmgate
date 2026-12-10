use ed25519_dalek::Verifier;

use super::*;
use crate::enrollment::machine::tests::{FakeEnv, token_path};
use crate::enrollment::machine_enroll::{EnrollOptions, enroll_machine};
use crate::enrollment::protocol::{
    NONCE_HEADER, SIGNATURE_HEADER, UnsignedDeviceProof, device_proof_message,
};
use crate::enrollment::test_console::{self, ENROLLMENT, Envelope, Mode};

const POLICY: &str = r#"{"schemaVersion":1,"heartbeatSeconds":300}"#;

async fn enrolled_identity() -> (test_console::Console, MachineIdentity) {
    let mock = test_console::start(Mode::Accept).await;
    let env = FakeEnv::new(&mock.url);
    enroll_machine(&env, token_path(), EnrollOptions::default())
        .await
        .expect("enrolled");
    let identity = load_from(&env).expect("identity");
    (mock, identity)
}

fn signed(identity: &MachineIdentity, typ: &str, version: &str, nonce: &str, body: &str) -> String {
    test_console::sign_envelope(&test_console::envelope_for(
        &Envelope {
            typ,
            version,
            user_id: &identity.enrollment_id,
            nonce: Some(nonce),
            audience: &identity.device_thumbprint,
            ttl: 300,
        },
        body,
    ))
}

fn header<'a>(proof: &'a AgentProof, name: &str) -> &'a str {
    proof
        .headers()
        .iter()
        .find(|(key, _)| *key == name)
        .map(|(_, value)| value.as_str())
        .expect("header")
}

fn decode(value: &str) -> Vec<u8> {
    use base64::Engine;
    base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(value)
        .expect("base64url")
}

#[tokio::test]
async fn an_enrolled_machine_loads_its_identity() {
    let (mock, identity) = enrolled_identity().await;
    assert_eq!(identity.enrollment_id(), ENROLLMENT);
    assert_eq!(identity.console_url(), mock.url);
}

#[tokio::test]
async fn a_machine_without_an_enrolment_has_no_identity() {
    let mock = test_console::start(Mode::Accept).await;
    let env = FakeEnv::new(&mock.url);
    assert_eq!(load_from(&env).err(), Some(IdentityError::NotEnrolled));
}

#[tokio::test]
async fn each_agent_purpose_is_signed_by_the_machine_device_key() {
    let (_mock, identity) = enrolled_identity().await;
    let key_bytes: [u8; 32] = decode(&identity.device.key.public_key())
        .try_into()
        .expect("key length");
    let key = ed25519_dalek::VerifyingKey::from_bytes(&key_bytes).expect("key");
    for (purpose, wire) in [
        (AgentPurpose::Heartbeat, "agent_heartbeat"),
        (AgentPurpose::Policy, "agent_policy"),
        (AgentPurpose::Inventory, "agent_inventory"),
    ] {
        let proof = identity.proof(purpose).expect("proof");
        assert_eq!(header(&proof, NONCE_HEADER), proof.nonce());
        let ts = header(&proof, crate::enrollment::protocol::TIMESTAMP_HEADER)
            .parse::<u64>()
            .expect("timestamp");
        let message = device_proof_message(
            ProofPurpose::parse(wire).expect("purpose"),
            &UnsignedDeviceProof {
                enrollment_id: ENROLLMENT,
                ts,
                nonce: proof.nonce(),
            },
        )
        .expect("message");
        let signature: [u8; 64] = decode(header(&proof, SIGNATURE_HEADER))
            .try_into()
            .expect("signature length");
        assert!(
            key.verify(
                message.as_bytes(),
                &ed25519_dalek::Signature::from_bytes(&signature)
            )
            .is_ok()
        );
        assert_ne!(
            identity.proof(purpose).expect("fresh").nonce(),
            proof.nonce()
        );
    }
}

#[tokio::test]
async fn a_policy_signed_for_this_machine_and_request_is_accepted() {
    let (_mock, identity) = enrolled_identity().await;
    let proof = identity.proof(AgentPurpose::Policy).expect("proof");
    let signature = signed(
        &identity,
        "agent_policy",
        "agent-policy-v1",
        proof.nonce(),
        POLICY,
    );
    assert!(identity.verified_policy(Some(&signature), POLICY, &proof));
}

#[tokio::test]
async fn a_policy_that_does_not_match_the_request_is_refused() {
    let (_mock, identity) = enrolled_identity().await;
    let proof = identity.proof(AgentPurpose::Policy).expect("proof");
    let other = identity.proof(AgentPurpose::Policy).expect("other");
    let good = signed(
        &identity,
        "agent_policy",
        "agent-policy-v1",
        proof.nonce(),
        POLICY,
    );
    assert!(!identity.verified_policy(None, POLICY, &proof));
    assert!(!identity.verified_policy(Some(&good), r#"{"schemaVersion":2}"#, &proof));
    assert!(!identity.verified_policy(Some(&good), POLICY, &other));
    let wrong_typ = signed(
        &identity,
        "enrollment",
        "agent-policy-v1",
        proof.nonce(),
        POLICY,
    );
    assert!(!identity.verified_policy(Some(&wrong_typ), POLICY, &proof));
    let wrong_version = signed(
        &identity,
        "agent_policy",
        "machine-attestation-v1",
        proof.nonce(),
        POLICY,
    );
    assert!(!identity.verified_policy(Some(&wrong_version), POLICY, &proof));
    let not_object = signed(
        &identity,
        "agent_policy",
        "agent-policy-v1",
        proof.nonce(),
        "[]",
    );
    assert!(!identity.verified_policy(Some(&not_object), "[]", &proof));
}

#[tokio::test]
async fn a_policy_bound_to_another_device_is_refused() {
    let (_mock, identity) = enrolled_identity().await;
    let proof = identity.proof(AgentPurpose::Policy).expect("proof");
    let header = test_console::sign_envelope(&test_console::envelope_for(
        &Envelope {
            typ: "agent_policy",
            version: "agent-policy-v1",
            user_id: &identity.enrollment_id,
            nonce: Some(proof.nonce()),
            audience: "another-device",
            ttl: 300,
        },
        POLICY,
    ));
    assert!(!identity.verified_policy(Some(&header), POLICY, &proof));
}

#[tokio::test]
async fn os_accounts_are_hashed_with_the_machine_salt_per_principal() {
    let (_mock, identity) = enrolled_identity().await;
    let first = identity.os_account("S-1-5-21-1-2-3-1001").expect("account");
    assert_eq!(
        identity.os_account("S-1-5-21-1-2-3-1001"),
        Some(first.clone())
    );
    assert_ne!(identity.os_account("S-1-5-21-1-2-3-1002"), Some(first));
    assert_eq!(identity.os_account(""), None);
}
