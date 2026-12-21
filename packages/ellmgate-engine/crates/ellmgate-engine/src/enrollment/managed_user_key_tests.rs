use std::collections::HashMap;
use std::sync::Mutex;

use serde_json::json;

use super::*;
use crate::config_signature::PublicKey;
use crate::config_trust::ANCHOR_NAMESPACES;
use crate::enrollment::anchor::TrustAnchor;
use crate::enrollment::console_scoped::{console_key, write_console_scoped};
use crate::enrollment::mak::MakSigner;
use crate::enrollment::protocol::DeviceSigningKey;
use crate::enrollment::schema::user_key::OsAccount;
use crate::enrollment::test_console::{self, DEPLOYMENT, ENROLLMENT, Envelope};
use crate::enrollment::user_key_headers::{
    MACHINE_ATTESTATION_HEADER, ProofHeaders, read_proof_headers, verify_mak_heartbeat,
    verify_user_key_proof,
};
use crate::enrollment::user_key_store::{USER_KEY_NAMESPACE, load_backoff, save, subject_hash};

const USER_KEY_ID: &str = "7a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d";
const OS_ACCOUNT: &str = "NmCc1lqna059FA8dJkG5VaH_7A9UtQbt_RDIu8e6ePE";

fn guard() -> (
    std::sync::MutexGuard<'static, ()>,
    std::sync::MutexGuard<'static, ()>,
) {
    state_test_lock()
}

fn console() -> AdminConsole {
    AdminConsole::parse("https://console.example.com").expect("console")
}

fn clean_store() -> SecureStore {
    let store = crate::test_store::thread_store("managed-user-key", "managed-user-key", [0x47; 32])
        .expect("store");
    for entry in store.list_all().expect("list") {
        let key: Vec<&str> = entry.iter().map(String::as_str).collect();
        store.remove(&key).expect("remove");
    }
    store
}

fn pin_anchor(store: &SecureStore) {
    let (kid, public_key) = test_console::signing_public_key();
    let anchor = TrustAnchor {
        deployment_id: Some(String::from(DEPLOYMENT)),
        ..TrustAnchor::from_key(PublicKey { kid, public_key })
    };
    write_console_scoped(store, ANCHOR_NAMESPACES, &console(), &anchor).expect("anchor");
}

fn bearer(subject: &str) -> String {
    let payload = crate::enrollment::schema::protocol::encode(
        json!({ "iss": "https://idp.example.com", "sub": subject, "exp": 4_102_444_800_u64 })
            .to_string()
            .as_bytes(),
    );
    format!("eyJhbGciOiJub25lIn0.{payload}.c2ln")
}

fn identity(subject: &str) -> crate::storage::StorageBinding {
    crate::storage::StorageBinding {
        tenant_id: String::from("tenant-1"),
        issuer: String::from("https://idp.example.com"),
        subject: subject.to_string(),
    }
}

fn identity_hash(subject: &str) -> String {
    subject_hash(&identity(subject)).expect("hash")
}

struct Presenting {
    bearer: String,
    identity_hash: String,
}

impl Presenting {
    fn presenter(&self) -> Presenter<'_> {
        Presenter {
            bearer: Some(&self.bearer),
            identity_hash: Some(&self.identity_hash),
        }
    }
}

fn presenting(subject: &str) -> Presenting {
    Presenting {
        bearer: bearer(subject),
        identity_hash: identity_hash(subject),
    }
}

fn store_key(store: &SecureStore, subject: &str, binding: Binding) -> DeviceSigningKey {
    let key = UserKey {
        enrollment_id: String::from(ENROLLMENT),
        user_key_id: String::from(USER_KEY_ID),
        subject_hash: identity_hash(subject),
        os_account: OsAccount::try_from(String::from(OS_ACCOUNT)).expect("os account"),
        binding,
        attested_at: None,
        key: DeviceSigningKey::from_test_seed([31; 32]),
    };
    save(store, &console(), &key).expect("save");
    DeviceSigningKey::from_test_seed([31; 32])
}

fn headers_of(proof: &AttachedProof) -> HashMap<String, String> {
    proof
        .headers()
        .iter()
        .map(|(name, value)| (name.to_string(), value.clone()))
        .collect()
}

fn verified(
    proof: &AttachedProof,
    public_key: &str,
    purpose: ProofPurpose,
    bearer_hash: &str,
) -> bool {
    let headers = headers_of(proof);
    let ProofHeaders::UserKey { proof: parsed, .. } =
        read_proof_headers(|name| headers.get(name).map(String::as_str), purpose)
    else {
        return false;
    };
    verify_user_key_proof(
        public_key,
        purpose,
        &UnsignedUserKeyProof {
            enrollment_id: parsed.enrollment_id.as_ref(),
            user_key_id: parsed.user_key_id.as_ref(),
            ts: u64::from(parsed.ts),
            nonce: parsed.nonce.as_ref(),
        },
        bearer_hash,
        parsed.signature.as_ref(),
    )
}

#[test]
fn a_heartbeat_proof_is_bound_to_the_bearer_and_co_signed_by_the_mak() {
    let _guard = guard();
    let store = clean_store();
    let key = store_key(&store, "user-a", Binding::MachineAttested);
    let bearer = bearer("user-a");
    let signer = MakSigner::from_test_scalar([0x52; 32]);
    let mak = signer.public_key().expect("mak");
    let attest = |enrollment_id: &str, unsigned: &UnsignedUserKeyProof<'_>, hash: &str| {
        assert_eq!(enrollment_id, ENROLLMENT);
        crate::enrollment::user_key_sign::sign_heartbeat_attestation(unsigned, hash, &|message| {
            Some(signer.sign_signature(message))
        })
    };
    let ProofPlan::Attach(proof) = plan_with(
        &store,
        &console(),
        ProofPurpose::Heartbeat,
        presenting("user-a").presenter(),
        1_800_000_000,
        Some(&attest),
    ) else {
        panic!("a user-key proof is attached");
    };
    let hash = ath(&bearer).expect("ath");
    assert!(verified(
        &proof,
        &key.public_key(),
        ProofPurpose::Heartbeat,
        &hash
    ));
    assert!(!verified(
        &proof,
        &key.public_key(),
        ProofPurpose::Heartbeat,
        &ath("another-bearer").expect("ath")
    ));
    let headers = headers_of(&proof);
    let ProofHeaders::UserKey {
        proof: parsed,
        machine_attestation: Some(attestation),
    } = read_proof_headers(
        |name| headers.get(name).map(String::as_str),
        ProofPurpose::Heartbeat,
    )
    else {
        panic!("the heartbeat carries a MAK attestation");
    };
    assert!(verify_mak_heartbeat(
        &mak,
        &UnsignedUserKeyProof {
            enrollment_id: parsed.enrollment_id.as_ref(),
            user_key_id: parsed.user_key_id.as_ref(),
            ts: u64::from(parsed.ts),
            nonce: parsed.nonce.as_ref(),
        },
        &hash,
        attestation.as_ref()
    ));
    assert_eq!(proof.user_key_id(), Some(USER_KEY_ID));
    let ProofPlan::Attach(config) = plan_with(
        &store,
        &console(),
        ProofPurpose::Config,
        presenting("user-a").presenter(),
        1_800_000_000,
        Some(&attest),
    ) else {
        panic!("a config proof is attached");
    };
    assert!(!headers_of(&config).contains_key(MACHINE_ATTESTATION_HEADER));
}

#[test]
fn an_asserted_key_or_a_failing_mak_sends_the_proof_without_an_attestation() {
    let _guard = guard();
    let store = clean_store();
    store_key(&store, "user-a", Binding::Asserted);
    let refuse = |_: &str, _: &UnsignedUserKeyProof<'_>, _: &str| None;
    let ProofPlan::Attach(proof) = plan_with(
        &store,
        &console(),
        ProofPurpose::Heartbeat,
        presenting("user-a").presenter(),
        1_800_000_000,
        Some(&refuse),
    ) else {
        panic!("attached");
    };
    assert!(!headers_of(&proof).contains_key(MACHINE_ATTESTATION_HEADER));
    let store = clean_store();
    store_key(&store, "user-a", Binding::MachineAttested);
    let ProofPlan::Attach(proof) = plan_with(
        &store,
        &console(),
        ProofPurpose::Heartbeat,
        presenting("user-a").presenter(),
        1_800_000_000,
        Some(&refuse),
    ) else {
        panic!("attached");
    };
    assert!(!headers_of(&proof).contains_key(MACHINE_ATTESTATION_HEADER));
}

#[test]
fn another_subject_no_key_a_revoked_machine_and_an_unreadable_store_are_handled() {
    let _guard = guard();
    let store = clean_store();
    assert!(matches!(
        plan_with(
            &store,
            &console(),
            ProofPurpose::Bootstrap,
            presenting("user-a").presenter(),
            1,
            None
        ),
        ProofPlan::Unsigned
    ));
    store_key(&store, "user-a", Binding::Asserted);
    assert!(matches!(
        plan_with(
            &store,
            &console(),
            ProofPurpose::Bootstrap,
            presenting("user-b").presenter(),
            1,
            None
        ),
        ProofPlan::Unsigned
    ));
    assert!(matches!(
        plan_with(
            &store,
            &console(),
            ProofPurpose::Bootstrap,
            Presenter::NONE,
            1,
            None
        ),
        ProofPlan::Unsigned
    ));
    let key = console_key(&console());
    store
        .write_json(
            &["enrollment-revoked-v1", &key],
            &json!({"enrollmentId": ENROLLMENT, "revokedAt": "2027-01-15T07:00:00.000Z"}),
        )
        .expect("marker");
    assert!(matches!(
        plan_with(
            &store,
            &console(),
            ProofPurpose::Bootstrap,
            presenting("user-a").presenter(),
            1,
            None
        ),
        ProofPlan::Revoked
    ));
    let store = clean_store();
    store
        .write_json(&[USER_KEY_NAMESPACE, &key], &json!({"broken": true}))
        .expect("seed");
    assert!(matches!(
        plan_with(
            &store,
            &console(),
            ProofPurpose::Bootstrap,
            presenting("user-a").presenter(),
            1,
            None
        ),
        ProofPlan::Unavailable
    ));
}

#[test]
fn a_relinquish_proof_uses_the_empty_bearer_hash() {
    let _guard = guard();
    let store = clean_store();
    let key = store_key(&store, "user-a", Binding::Asserted);
    let ProofPlan::Attach(proof) = plan_with(
        &store,
        &console(),
        ProofPurpose::Relinquish,
        Presenter::NONE,
        1_800_000_000,
        None,
    ) else {
        panic!("a relinquish proof is attached");
    };
    assert!(verified(
        &proof,
        &key.public_key(),
        ProofPurpose::Relinquish,
        ""
    ));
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

fn notice(proof: &AttachedProof, scope: &str, reregister: bool) -> (String, String) {
    let body = json!({
        "v": 2,
        "code": "enrollment_revoked",
        "scope": scope,
        "enrollment": {"state": "revoked", "enrollmentId": ENROLLMENT},
        "userKeyId": USER_KEY_ID,
        "reregister": reregister,
        "revokedAt": "2027-01-15T07:00:00.000Z",
    })
    .to_string();
    let envelope = test_console::envelope_for(
        &Envelope {
            typ: "revocation",
            version: "revocation-v2",
            user_id: USER_KEY_ID,
            nonce: Some(proof.nonce()),
            audience: proof.thumbprint(),
            ttl: 300,
        },
        &body,
    );
    (test_console::sign_envelope(&envelope), body)
}

fn attached(store: &SecureStore) -> AttachedProof {
    plan_with(
        store,
        &console(),
        ProofPurpose::Config,
        presenting("user-a").presenter(),
        crate::clock::now_ms() / 1000,
        None,
    )
    .into_proof()
    .expect("proof")
}

#[test]
fn a_user_key_notice_forgets_the_key_and_either_reregisters_or_backs_off() {
    let _guard = guard();
    let store = clean_store();
    pin_anchor(&store);
    store_key(&store, "user-a", Binding::Asserted);
    let proof = attached(&store);
    let now = crate::clock::now_ms() / 1000;
    let effects = Effects::default();
    let (header, body) = notice(&proof, "user_key", true);
    assert_eq!(
        confirm_with(
            &store,
            &proof,
            Some(&header),
            &body.replace("07:00", "06:00"),
            &effects,
            now
        ),
        UserKeyRevocation::None
    );
    assert_eq!(
        confirm_with(&store, &proof, Some(&header), &body, &effects, now),
        UserKeyRevocation::UserKey { reregister: true }
    );
    assert!(load(&store, &console()).expect("load").is_none());
    assert!(reregistration_pending());
    assert!(effects.0.lock().expect("steps").is_empty());

    clear_reregistration();
    store_key(&store, "user-a", Binding::Asserted);
    let proof = attached(&store);
    let (header, body) = notice(&proof, "user_key", false);
    assert_eq!(
        confirm_with(&store, &proof, Some(&header), &body, &effects, now),
        UserKeyRevocation::UserKey { reregister: false }
    );
    assert!(!reregistration_pending());
    let backoff = load_backoff(&store, &console())
        .expect("load")
        .expect("blocked");
    assert_eq!(backoff.state, BackoffState::Blocked);
    assert!(backoff.applies(ENROLLMENT, &identity_hash("user-a"), now));
}

#[test]
fn a_machine_scope_notice_marks_the_machine_enrolment_revoked() {
    let _guard = guard();
    let store = clean_store();
    pin_anchor(&store);
    store_key(&store, "user-a", Binding::MachineAttested);
    let proof = attached(&store);
    let now = crate::clock::now_ms() / 1000;
    let effects = Effects::default();
    let (header, body) = notice(&proof, "machine", false);
    assert_eq!(
        confirm_with(&store, &proof, Some(&header), &body, &effects, now),
        UserKeyRevocation::Machine
    );
    assert_eq!(
        *effects.0.lock().expect("steps"),
        vec!["bearer", "etag", "cached_config"]
    );
    assert!(matches!(
        plan_with(
            &store,
            &console(),
            ProofPurpose::Bootstrap,
            presenting("user-a").presenter(),
            now,
            None
        ),
        ProofPlan::Revoked
    ));
}

#[test]
fn a_rejected_user_key_is_forgotten_and_registered_again_at_most_once_per_window() {
    let _guard = guard();
    let store = clean_store();
    store_key(&store, "user-a", Binding::Asserted);
    let proof = attached(&store);
    let body = json!({"error": {"code": "device_proof_failed", "message": "x", "status": 401, "details": {"reason": "unknown_key"}}}).to_string();
    assert!(!proof_rejected_with(
        &store,
        &proof,
        r#"{"error":{"code":"authentication_failed","message":"x","status":403}}"#,
        100
    ));
    assert!(load(&store, &console()).expect("load").is_some());
    assert!(proof_rejected_with(&store, &proof, &body, 100));
    assert!(load(&store, &console()).expect("load").is_none());
    assert!(reregistration_pending());
    store_key(&store, "user-a", Binding::Asserted);
    assert!(!proof_rejected_with(&store, &proof, &body, 200));
    assert!(load(&store, &console()).expect("load").is_some());
    assert!(proof_rejected_with(
        &store,
        &proof,
        &body,
        100 + REREGISTER_INTERVAL_SECONDS
    ));
}

#[test]
fn only_the_fixed_enrolled_device_refusal_is_recognised() {
    assert!(enrolled_device_required(
        403,
        r#"{"error":{"code":"enrolled_device_required","message":"x","status":403}}"#
    ));
    assert!(!enrolled_device_required(
        401,
        r#"{"error":{"code":"enrolled_device_required","message":"x","status":403}}"#
    ));
    assert!(!enrolled_device_required(
        403,
        r#"{"error":{"code":"account_suspended","message":"x","status":403}}"#
    ));
    assert!(!enrolled_device_required(403, "not json"));
    assert_eq!(
        ENROLLED_DEVICE_REQUIRED_MESSAGE,
        "This organisation requires an enrolled device. Ask IT to enrol this device."
    );
}

#[test]
fn only_a_definitive_proof_refusal_forgets_the_user_key() {
    let _guard = guard();
    let store = clean_store();
    store_key(&store, "user-a", Binding::Asserted);
    let proof = attached(&store);
    for body in [
        json!({"error": {"code": "device_proof_failed", "message": "x", "status": 401}}),
        json!({"error": {"code": "device_proof_failed", "message": "x", "status": 401, "details": {"reason": "retry"}}}),
        json!({"error": {"code": "device_proof_failed", "message": "x", "status": 401, "details": {"reason": "stale"}}}),
        json!({"error": {"code": "device_proof_failed", "message": "x", "status": 401, "details": {"reason": 7}}}),
    ] {
        assert!(!proof_rejected_with(&store, &proof, &body.to_string(), 100));
        assert!(load(&store, &console()).expect("load").is_some());
        assert!(!reregistration_pending());
    }
    for (offset, reason) in ["unknown_key", "bad_signature", "revoked"]
        .into_iter()
        .enumerate()
    {
        store_key(&store, "user-a", Binding::Asserted);
        let body = json!({"error": {"code": "device_proof_failed", "message": "x", "status": 401, "details": {"reason": reason}}}).to_string();
        let now = 1_000 + REREGISTER_INTERVAL_SECONDS * (offset as u64 + 1);
        assert!(proof_rejected_with(&store, &proof, &body, now), "{reason}");
        assert!(load(&store, &console()).expect("load").is_none());
    }
}

#[test]
fn heartbeat_reregistration_is_attempted_at_most_once_per_window() {
    let _guard = guard();
    assert!(!reregistration_attempt_due(50));
    request_reregistration();
    assert!(reregistration_attempt_due(100));
    assert!(!reregistration_attempt_due(
        100 + REREGISTER_INTERVAL_SECONDS - 1
    ));
    assert!(reregistration_attempt_due(
        100 + REREGISTER_INTERVAL_SECONDS
    ));
    clear_reregistration();
    assert!(!reregistration_attempt_due(
        100 + 3 * REREGISTER_INTERVAL_SECONDS
    ));
}

#[test]
fn a_forgotten_key_is_registered_again_on_the_next_heartbeat() {
    let _guard = guard();
    let store = clean_store();
    store_key(&store, "user-a", Binding::Asserted);
    let proof = attached(&store);
    let body = json!({"error": {"code": "device_proof_failed", "message": "x", "status": 401, "details": {"reason": "revoked"}}}).to_string();
    assert!(proof_rejected_with(&store, &proof, &body, 100));
    assert!(reregistration_attempt_due(100));
}

#[test]
fn only_a_successful_forget_starts_the_reregistration_window() {
    let _guard = guard();
    assert!(reregistration_window_open(100));
    assert!(
        reregistration_window_open(100),
        "checking does not consume the window"
    );
    note_forget(100);
    assert!(!reregistration_window_open(
        100 + REREGISTER_INTERVAL_SECONDS - 1
    ));
    assert!(reregistration_window_open(
        100 + REREGISTER_INTERVAL_SECONDS
    ));
}

#[test]
fn another_threads_registration_leaves_this_threads_pending_reregistration_alone() {
    let _guard = guard();
    request_reregistration();
    std::thread::spawn(clear_reregistration)
        .join()
        .expect("other thread");
    assert!(reregistration_pending());
    clear_reregistration();
}

#[tokio::test]
async fn blocking_work_shares_the_reregistration_state_of_the_task_that_started_it() {
    let _guard = guard();
    crate::blocking::spawn_blocking(request_reregistration)
        .await
        .expect("blocking work");
    assert!(reregistration_pending());
    clear_reregistration();
}

#[test]
fn a_console_that_does_not_know_the_device_is_told_apart_from_a_transient_refusal() {
    assert!(device_not_recognised(
        401,
        r#"{"error":{"code":"device_proof_failed","message":"x","status":401}}"#
    ));
    assert!(device_not_recognised(
        401,
        r#"{"error":{"code":"device_proof_failed","message":"x","status":401,"details":{"reason":"unknown_key"}}}"#
    ));
    assert!(!device_not_recognised(
        401,
        r#"{"error":{"code":"device_proof_failed","message":"x","status":401,"details":{"reason":"retry"}}}"#
    ));
    assert!(!device_not_recognised(
        401,
        r#"{"error":{"code":"unauthorized","message":"x","status":401}}"#
    ));
    assert!(device_not_recognised(
        403,
        r#"{"error":{"code":"enrollment_revoked","message":"x","status":403}}"#
    ));
    assert!(!device_not_recognised(
        403,
        r#"{"error":{"code":"enrolled_device_required","message":"x","status":403}}"#
    ));
    assert!(!device_not_recognised(500, "not json"));
}
