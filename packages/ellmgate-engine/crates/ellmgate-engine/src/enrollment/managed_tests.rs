use std::sync::Mutex;

use serde_json::json;

use super::*;
use crate::config_signature::{PublicKey, sha256_hex};
use crate::config_trust::ANCHOR_NAMESPACES;
use crate::enrollment::anchor::TrustAnchor;
use crate::enrollment::client::{EnrollAttempt, enroll, http_client};
use crate::enrollment::console_scoped::write_console_scoped;
use crate::enrollment::local_state::save_device_key;
use crate::enrollment::protocol::{DeviceSigningKey, parse_token};
use crate::enrollment::test_console::{self, DEPLOYMENT, ENROLLMENT, Mode, TOKEN};

fn plan_device(
    store: &SecureStore,
    console: &AdminConsole,
    purpose: ProofPurpose,
    expected_enrollment: Option<&str>,
    now_seconds: u64,
) -> ProofPlan {
    plan_with(
        store,
        console,
        &PlanRequest {
            purpose,
            expected_enrollment,
            bearer: None,
            identity_hash: None,
            now_seconds,
        },
        None,
    )
}

fn clean_store() -> SecureStore {
    let store = crate::test_store::thread_store("enrollment-managed", "managed-test", [0x46; 32])
        .expect("store");
    for entry in store.list_all().expect("list") {
        let key: Vec<&str> = entry.iter().map(String::as_str).collect();
        store.remove(&key).expect("remove");
    }
    store
}

fn pin_anchor(store: &SecureStore, console: &AdminConsole) -> TrustAnchor {
    let (kid, public_key) = test_console::signing_public_key();
    let anchor = TrustAnchor {
        deployment_id: Some(String::from(DEPLOYMENT)),
        ..TrustAnchor::from_key(PublicKey { kid, public_key })
    };
    write_console_scoped(store, ANCHOR_NAMESPACES, console, &anchor).expect("anchor");
    anchor
}

#[derive(Default)]
struct Effects(Mutex<Vec<&'static str>>);

impl RerootEffects for Effects {
    fn drop_bearer(&self) {
        if let Ok(mut steps) = self.0.lock() {
            steps.push("bearer");
        }
    }

    fn clear_config_etag(&self) {
        if let Ok(mut steps) = self.0.lock() {
            steps.push("etag");
        }
    }

    fn forget_device_credential(&self, _: &AdminConsole) -> anyhow::Result<()> {
        anyhow::bail!("a revocation must never forget the device credential")
    }

    fn clear_identity_cache(&self) -> anyhow::Result<()> {
        anyhow::bail!("a revocation must never clear trust")
    }

    fn remove_cached_config(&self) -> anyhow::Result<()> {
        if let Ok(mut steps) = self.0.lock() {
            steps.push("cached_config");
        }
        Ok(())
    }
}

fn notice_for(proof: &AttachedProof) -> (String, String) {
    let body = json!({
        "v": 1,
        "code": "enrollment_revoked",
        "enrollment": {"state": "revoked", "enrollmentId": proof.enrollment_id},
        "revokedAt": "2027-01-15T07:00:00.000Z",
    })
    .to_string();
    let now = crate::clock::now_ms() / 1000;
    let (kid, _) = test_console::signing_public_key();
    let header = test_console::sign_envelope(&json!({
        "v": 2,
        "alg": "Ed25519",
        "typ": "revocation",
        "kid": kid,
        "tenantId": DEPLOYMENT,
        "userId": proof.enrollment_id,
        "version": "revocation-v1",
        "iat": now,
        "exp": now + 300,
        "nonce": proof.nonce,
        "aud": proof.thumbprint,
        "bodySha256": sha256_hex(&body),
    }));
    (
        header,
        crate::enrollment::verify::signed_refusal_body(&body),
    )
}

#[test]
fn proofs_are_attached_only_for_the_applied_user_enrolment() {
    let store = clean_store();
    let console = AdminConsole::parse("https://console.example.com").expect("console");
    assert!(matches!(
        plan_device(
            &store,
            &console,
            ProofPurpose::Bootstrap,
            None,
            1_800_000_000
        ),
        ProofPlan::Unsigned
    ));
    let device = DeviceSigningKey::from_test_seed([3; 32]);
    save_device_key(&store, &console, ENROLLMENT, &device).expect("save");
    let ProofPlan::Attach(proof) = plan_device(
        &store,
        &console,
        ProofPurpose::Config,
        Some(ENROLLMENT),
        1_800_000_000,
    ) else {
        panic!("a proof should be attached");
    };
    let names: Vec<&str> = proof.headers.iter().map(|(name, _)| *name).collect();
    assert_eq!(
        names,
        vec![
            "x-ellmgate-enrollment-id",
            "x-ellmgate-device-timestamp",
            "x-ellmgate-device-nonce",
            "x-ellmgate-device-signature"
        ]
    );
    assert_eq!(proof.headers[1].1, "1800000000");
    assert!(matches!(
        plan_device(
            &store,
            &console,
            ProofPurpose::Config,
            Some("44444444-4444-4444-8444-444444444444"),
            1
        ),
        ProofPlan::Unsigned
    ));
}

#[test]
fn a_verified_revocation_blocks_managed_operation_and_keeps_the_anchor() {
    let store = clean_store();
    let console = AdminConsole::parse("https://console.example.com").expect("console");
    let anchor = pin_anchor(&store, &console);
    let device = DeviceSigningKey::from_test_seed([4; 32]);
    save_device_key(&store, &console, ENROLLMENT, &device).expect("save");
    let now = crate::clock::now_ms() / 1000;
    let proof = plan_device(&store, &console, ProofPurpose::Heartbeat, None, now)
        .into_proof()
        .expect("proof");
    let (header, body) = notice_for(&proof);
    let effects = Effects::default();
    assert_eq!(
        confirm_revocation_with(
            &store,
            &proof,
            Some(&header),
            &body.replace("07:00", "06:00"),
            &effects,
            now
        ),
        Revocation::None
    );
    assert!(effects.0.lock().expect("steps").is_empty());
    assert_eq!(
        confirm_revocation_with(&store, &proof, Some(&header), &body, &effects, now),
        Revocation::Revoked
    );
    assert_eq!(
        *effects.0.lock().expect("steps"),
        vec!["bearer", "etag", "cached_config"]
    );
    assert!(matches!(
        plan_device(&store, &console, ProofPurpose::Bootstrap, None, now),
        ProofPlan::Revoked
    ));
    assert_eq!(
        revocation_state_with(&store, &console),
        RevocationState::Revoked
    );
    let other = AdminConsole::parse("https://other.example.com").expect("console");
    assert_eq!(
        revocation_state_with(&store, &other),
        RevocationState::Clear
    );
    assert_eq!(
        revoked_response(&console).status(),
        axum::http::StatusCode::FORBIDDEN
    );
    assert_eq!(
        crate::enrollment::local_state::read_anchor(&store, &console).expect("anchor"),
        Some(anchor)
    );
}

#[test]
fn a_revocation_without_a_pinned_anchor_is_ignored() {
    let store = clean_store();
    let console = AdminConsole::parse("https://console.example.com").expect("console");
    let device = DeviceSigningKey::from_test_seed([6; 32]);
    save_device_key(&store, &console, ENROLLMENT, &device).expect("save");
    let now = crate::clock::now_ms() / 1000;
    let proof = plan_device(&store, &console, ProofPurpose::Heartbeat, None, now)
        .into_proof()
        .expect("proof");
    let (header, body) = notice_for(&proof);
    assert_eq!(
        confirm_revocation_with(
            &store,
            &proof,
            Some(&header),
            &body,
            &Effects::default(),
            now
        ),
        Revocation::None
    );
}

#[tokio::test]
async fn the_console_revocation_notice_is_verified_end_to_end() {
    let store = clean_store();
    let mock = test_console::start(Mode::Accept).await;
    let console = AdminConsole::parse(&mock.url).expect("console");
    let http = http_client().expect("client");
    let device = DeviceSigningKey::generate().expect("device");
    let token = parse_token(TOKEN).expect("token");
    enroll(
        &http,
        &EnrollAttempt {
            console_url: console.url(),
            token: &token,
            device: &device,
            pinned_keys: &[],
            expected_deployment: None,
            reported: None,
        },
    )
    .await
    .expect("enrolled");
    save_device_key(&store, &console, ENROLLMENT, &device).expect("save");
    pin_anchor(&store, &console);
    if let Ok(mut mode) = mock.mode.lock() {
        *mode = Mode::Revoked;
    }
    let now = crate::clock::now_ms() / 1000;
    let proof = plan_device(&store, &console, ProofPurpose::Bootstrap, None, now)
        .into_proof()
        .expect("proof");
    let response = proof
        .apply(http.post(format!("{}/api/v1/device/bootstrap", mock.url)))
        .send()
        .await
        .expect("response");
    assert_eq!(response.status(), reqwest::StatusCode::FORBIDDEN);
    let (header, body) = read_notice(response).await;
    assert_eq!(
        confirm_revocation_with(
            &store,
            &proof,
            header.as_deref(),
            &body,
            &Effects::default(),
            now
        ),
        Revocation::Revoked
    );
    assert_eq!(REVOKED_REASON, "enrollment-revoked");
}

#[test]
fn an_unreadable_device_key_or_revocation_marker_fails_closed() {
    let store = clean_store();
    let console = AdminConsole::parse("https://console.example.com").expect("console");
    let key = crate::enrollment::console_scoped::console_key(&console);
    store
        .write_json(
            &["enrollment-device-key-v1", &key],
            &json!({ "broken": true }),
        )
        .expect("seed");
    assert!(matches!(
        plan_device(&store, &console, ProofPurpose::Bootstrap, None, 1),
        ProofPlan::Unavailable
    ));
    assert_eq!(
        revocation_state_with(&store, &console),
        RevocationState::Unreadable
    );
    let store = clean_store();
    let device = DeviceSigningKey::from_test_seed([7; 32]);
    save_device_key(&store, &console, ENROLLMENT, &device).expect("save");
    store
        .write_json(&["enrollment-revoked-v1", &key], &json!({ "broken": true }))
        .expect("seed");
    assert!(matches!(
        plan_device(&store, &console, ProofPurpose::Heartbeat, None, 1),
        ProofPlan::Unavailable
    ));
    assert_eq!(
        revocation_state_with(&store, &console),
        RevocationState::Unreadable
    );
    assert_eq!(
        blocked_message(Blocked::Unavailable),
        (STATE_UNAVAILABLE_MESSAGE, "integrity")
    );
    assert_eq!(
        state_unavailable_response().status(),
        axum::http::StatusCode::SERVICE_UNAVAILABLE
    );
}

#[tokio::test]
async fn blocking_work_runs_on_the_blocking_pool_and_a_panic_is_mapped_to_none() {
    let caller = std::thread::current().id();
    let worker = run_blocking(|| std::thread::current().id())
        .await
        .expect("ran");
    assert_ne!(worker, caller);
    let panicked: Option<()> = run_blocking(|| std::panic::panic_any("isolated")).await;
    assert_eq!(panicked, None);
}

fn identity_request<'a>(
    expected_enrollment: Option<&'a str>,
    now_seconds: u64,
) -> IdentityProofRequest<'a> {
    IdentityProofRequest {
        expected_enrollment,
        bearer: "header.payload.signature",
        identity_hash: None,
        now_seconds,
    }
}

fn header_of<'a>(proof: &'a AttachedProof, name: &str) -> &'a str {
    proof
        .headers
        .iter()
        .find(|(header, _)| *header == name)
        .map(|(_, value)| value.as_str())
        .unwrap_or_default()
}

fn verifies_as_bootstrap(proof: &AttachedProof, device: &DeviceSigningKey) -> bool {
    use ed25519_dalek::Verifier;
    let protocol = crate::enrollment::protocol::UnsignedDeviceProof {
        enrollment_id: header_of(proof, crate::enrollment::protocol::ENROLLMENT_ID_HEADER),
        ts: header_of(proof, crate::enrollment::protocol::TIMESTAMP_HEADER)
            .parse()
            .unwrap_or_default(),
        nonce: header_of(proof, crate::enrollment::protocol::NONCE_HEADER),
    };
    let Some(message) =
        crate::enrollment::protocol::device_proof_message(ProofPurpose::Bootstrap, &protocol)
    else {
        return false;
    };
    let decode = crate::enrollment::schema::protocol::decode_fixed;
    let (Some(signature), Some(key)) = (
        decode(
            header_of(proof, crate::enrollment::protocol::SIGNATURE_HEADER),
            64,
        ),
        decode(&device.public_key(), 32),
    ) else {
        return false;
    };
    let (Ok(signature), Ok(key)) = (<[u8; 64]>::try_from(signature), <[u8; 32]>::try_from(key))
    else {
        return false;
    };
    ed25519_dalek::VerifyingKey::from_bytes(&key).is_ok_and(|key| {
        key.verify(
            message.as_bytes(),
            &ed25519_dalek::Signature::from_bytes(&signature),
        )
        .is_ok()
    })
}

#[test]
fn the_sign_in_bootstrap_carries_the_device_proof_of_a_user_scope_enrolment() {
    let store = clean_store();
    let console = AdminConsole::parse("https://console.example.com").expect("console");
    let device = DeviceSigningKey::from_test_seed([5; 32]);
    save_device_key(&store, &console, ENROLLMENT, &device).expect("save");
    let proof = identity_proof_with(
        &store,
        &console,
        &identity_request(Some(ENROLLMENT), 1_800_000_000),
    )
    .expect("the enrolled device's proof is attached to the sign-in bootstrap");
    assert_eq!(proof.enrollment_id, ENROLLMENT);
    assert!(proof.user_key_id.is_none());
    assert_eq!(
        header_of(&proof, crate::enrollment::protocol::ENROLLMENT_ID_HEADER),
        ENROLLMENT
    );
    assert_eq!(
        header_of(&proof, crate::enrollment::protocol::TIMESTAMP_HEADER),
        "1800000000"
    );
    assert!(verifies_as_bootstrap(&proof, &device));
}

#[test]
fn the_sign_in_bootstrap_sends_no_proof_without_an_enrolment_or_for_another_enrolment() {
    let store = clean_store();
    let console = AdminConsole::parse("https://console.example.com").expect("console");
    assert!(identity_proof_with(&store, &console, &identity_request(None, 1)).is_none());
    let device = DeviceSigningKey::from_test_seed([6; 32]);
    save_device_key(&store, &console, ENROLLMENT, &device).expect("save");
    assert!(
        identity_proof_with(
            &store,
            &console,
            &identity_request(Some("44444444-4444-4444-8444-444444444444"), 1),
        )
        .is_none()
    );
}

#[test]
fn the_sign_in_bootstrap_sends_no_proof_for_a_revoked_or_unreadable_enrolment() {
    let console = AdminConsole::parse("https://console.example.com").expect("console");
    let revoked = clean_store();
    crate::enrollment::managed::seed_revoked_for_tests(&revoked, &console).expect("seed");
    assert!(identity_proof_with(&revoked, &console, &identity_request(None, 1)).is_none());
    let unreadable = clean_store();
    let key = crate::enrollment::console_scoped::console_key(&console);
    unreadable
        .write_json(
            &["enrollment-device-key-v1", &key],
            &json!({ "broken": true }),
        )
        .expect("seed");
    assert!(identity_proof_with(&unreadable, &console, &identity_request(None, 1)).is_none());
}

#[test]
fn the_runtime_identity_bootstrap_takes_the_enrolment_proof() {
    let source = include_str!("../deployment_binding.rs");
    assert!(source.contains("crate::enrollment::managed::identity_proof("));
    assert!(!source.contains("user_key_identity_proof"));
}

#[test]
fn the_live_key_thumbprint_is_the_key_in_the_store_now() {
    let store = clean_store();
    let console = AdminConsole::parse("https://console.example.com").expect("console");
    assert_eq!(live_key_thumbprint_with(&store, &console), None);
    let device = DeviceSigningKey::from_test_seed([5; 32]);
    save_device_key(&store, &console, ENROLLMENT, &device).expect("save");
    let expected = thumbprint(&device.public_key()).expect("thumbprint");
    assert_eq!(
        live_key_thumbprint_with(&store, &console),
        Some(expected.clone())
    );
    let replaced = DeviceSigningKey::from_test_seed([6; 32]);
    save_device_key(&store, &console, ENROLLMENT, &replaced).expect("save");
    let live = live_key_thumbprint_with(&store, &console).expect("live");
    assert_ne!(live, expected);
    assert_eq!(Some(live), thumbprint(&replaced.public_key()));
}

#[test]
fn a_revoked_or_unreadable_enrolment_has_no_live_key_thumbprint() {
    let console = AdminConsole::parse("https://console.example.com").expect("console");
    let revoked = clean_store();
    let device = DeviceSigningKey::from_test_seed([7; 32]);
    save_device_key(&revoked, &console, ENROLLMENT, &device).expect("save");
    crate::enrollment::managed::seed_revoked_for_tests(&revoked, &console).expect("seed");
    assert_eq!(live_key_thumbprint_with(&revoked, &console), None);
    let unreadable = clean_store();
    let key = crate::enrollment::console_scoped::console_key(&console);
    unreadable
        .write_json(
            &["enrollment-device-key-v1", &key],
            &json!({ "broken": true }),
        )
        .expect("seed");
    assert_eq!(live_key_thumbprint_with(&unreadable, &console), None);
}
