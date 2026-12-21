use std::sync::Mutex;

use ellmgate_local_storage::SecureStore;

use super::client::{body_code, body_detail};
use super::console::AdminConsole;
use super::local_state::{load_revoked, read_anchor};
use super::managed::{AttachedProof, ProofPlan, apply_machine_revocation};
use super::protocol::{ProofPurpose, new_nonce, thumbprint};
use super::reroot::RerootEffects;
use super::schema::user_key::{Binding, EcdsaSignature};
use super::schema::wire::Uuid;
use super::user_key_headers::{UnsignedUserKeyProof, user_key_proof_headers};
use super::user_key_protocol::ath;
use super::user_key_sign::sign_user_key_proof;
use super::user_key_store::{Backoff, BackoffState, UserKey, forget, load, save_backoff};
use super::user_key_verify::{RevocationV2Context, verify_revocation_v2};

pub(crate) const ENROLLED_DEVICE_REQUIRED: &str = "enrolled_device_required";
pub(crate) const ENROLLED_DEVICE_REQUIRED_REASON: &str = "enrolled-device-required";
pub(crate) const ENROLLED_DEVICE_REQUIRED_MESSAGE: &str =
    "This organisation requires an enrolled device. Ask IT to enrol this device.";
const DEVICE_PROOF_FAILED: &str = "device_proof_failed";
const DEFINITIVE_PROOF_REASONS: [&str; 3] = ["unknown_key", "bad_signature", "revoked"];
const REREGISTER_INTERVAL_SECONDS: u64 = 10 * 60;

pub(in crate::enrollment) type HeartbeatAttester<'a> =
    &'a dyn Fn(&str, &UnsignedUserKeyProof<'_>, &str) -> Option<EcdsaSignature>;

fn unavailable(reason: &'static str) -> ProofPlan {
    tracing::warn!(
        event = "user_key_proof",
        reason,
        "the user key state could not be read; the request is not sent"
    );
    ProofPlan::Unavailable
}

fn attestation(
    key: &UserKey,
    purpose: ProofPurpose,
    unsigned: &UnsignedUserKeyProof<'_>,
    bearer_hash: &str,
    attester: Option<HeartbeatAttester<'_>>,
) -> Option<EcdsaSignature> {
    if purpose != ProofPurpose::Heartbeat || key.binding != Binding::MachineAttested {
        return None;
    }
    let signature = attester.and_then(|attest| attest(&key.enrollment_id, unsigned, bearer_hash));
    if signature.is_none() {
        tracing::warn!(
            event = "user_key",
            outcome = "attestation_skipped",
            "the machine attestation key could not co-sign this heartbeat; attestation goes stale"
        );
    }
    signature
}

pub(in crate::enrollment) struct Presenter<'a> {
    pub(in crate::enrollment) bearer: Option<&'a str>,
    pub(in crate::enrollment) identity_hash: Option<&'a str>,
}

impl Presenter<'_> {
    pub(in crate::enrollment) const NONE: Presenter<'static> = Presenter {
        bearer: None,
        identity_hash: None,
    };
}

pub(in crate::enrollment) fn live_key(
    store: &SecureStore,
    console: &AdminConsole,
) -> Option<(String, String)> {
    let key = load(store, console).ok()??;
    Some((key.enrollment_id, key.key.public_key()))
}

pub(in crate::enrollment) fn plan_with(
    store: &SecureStore,
    console: &AdminConsole,
    purpose: ProofPurpose,
    presenter: Presenter<'_>,
    now_seconds: u64,
    attester: Option<HeartbeatAttester<'_>>,
) -> ProofPlan {
    let key = match load(store, console) {
        Ok(Some(key)) => key,
        Ok(None) => return ProofPlan::Unsigned,
        Err(_) => return unavailable("user_key_unreadable"),
    };
    match load_revoked(store, console) {
        Ok(Some(marker)) if marker.enrollment_id.as_ref() == key.enrollment_id => {
            return ProofPlan::Revoked;
        }
        Ok(_) => {}
        Err(_) => return unavailable("revocation_unreadable"),
    }
    let bearer_hash = match purpose {
        ProofPurpose::Relinquish => String::new(),
        _ => {
            let Some(bearer) = presenter.bearer else {
                return ProofPlan::Unsigned;
            };
            if presenter
                .identity_hash
                .is_some_and(|identity| identity != key.subject_hash)
            {
                return ProofPlan::Unsigned;
            }
            let Some(hash) = ath(bearer) else {
                return ProofPlan::Unsigned;
            };
            hash
        }
    };
    let (Some(nonce), Some(key_thumbprint)) = (new_nonce(), thumbprint(&key.key.public_key()))
    else {
        return unavailable("user_key_malformed");
    };
    let unsigned = UnsignedUserKeyProof {
        enrollment_id: &key.enrollment_id,
        user_key_id: &key.user_key_id,
        ts: now_seconds,
        nonce: &nonce,
    };
    let Some(proof) = sign_user_key_proof(&key.key, purpose, &unsigned, &bearer_hash) else {
        return unavailable("signing_failed");
    };
    let machine_attestation = attestation(&key, purpose, &unsigned, &bearer_hash, attester);
    ProofPlan::Attach(Box::new(AttachedProof::user_key(
        console.clone(),
        key.enrollment_id.clone(),
        key.user_key_id.clone(),
        nonce.clone(),
        key_thumbprint,
        user_key_proof_headers(&proof, machine_attestation.as_ref()),
    )))
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum UserKeyRevocation {
    None,
    Machine,
    UserKey { reregister: bool },
}

pub(crate) fn confirm_with(
    store: &SecureStore,
    proof: &AttachedProof,
    header: Option<&str>,
    body: &str,
    effects: &dyn RerootEffects,
    now_seconds: u64,
) -> UserKeyRevocation {
    let Some(user_key_id) = proof.user_key_id() else {
        return UserKeyRevocation::None;
    };
    let Ok(Some(anchor)) = read_anchor(store, proof.console()) else {
        return UserKeyRevocation::None;
    };
    let Some(notice) = verify_revocation_v2(
        header,
        body,
        &RevocationV2Context {
            anchor: &anchor,
            proof_nonce: proof.nonce(),
            user_key_thumbprint: proof.thumbprint(),
            user_key_id,
            enrollment_id: proof.enrollment_id(),
            now_seconds,
        },
    ) else {
        tracing::warn!(
            event = "enrollment_revocation",
            outcome = "unverified",
            "a user key revocation notice could not be verified against the pinned signing key and was ignored"
        );
        return UserKeyRevocation::None;
    };
    if !notice.is_user_key_scope() {
        apply_machine_revocation(
            store,
            proof.console(),
            proof.enrollment_id(),
            notice.revoked_at(),
            effects,
        );
        return UserKeyRevocation::Machine;
    }
    let reregister = notice.reregister();
    forget_revoked_key(store, proof.console(), reregister, now_seconds);
    UserKeyRevocation::UserKey { reregister }
}

fn forget_revoked_key(
    store: &SecureStore,
    console: &AdminConsole,
    reregister: bool,
    now_seconds: u64,
) {
    let previous = load(store, console).ok().flatten();
    if forget(store, console).is_err() {
        tracing::warn!(
            event = "user_key",
            outcome = "unforgettable",
            "a revoked user key could not be removed from this device"
        );
    }
    super::device_cert::forget();
    match previous {
        Some(key) if !reregister => {
            if let Ok(enrollment_id) = Uuid::try_from(key.enrollment_id) {
                let backoff = Backoff {
                    state: BackoffState::Blocked,
                    enrollment_id,
                    subject_hash: key.subject_hash,
                    until: now_seconds.saturating_add(BackoffState::Blocked.seconds()),
                };
                if save_backoff(store, console, &backoff).is_err() {
                    tracing::warn!(
                        event = "user_key",
                        outcome = "backoff_unstored",
                        "the back-off after a user key revocation could not be stored"
                    );
                }
            }
        }
        Some(_) => request_reregistration(),
        None => {}
    }
    tracing::warn!(
        event = "user_key",
        outcome = "revoked",
        reregister,
        "the admin console revoked this device's key for the signed-in user"
    );
}

#[derive(Clone, Copy)]
struct Reregistration {
    pending: bool,
    last_forget: Option<u64>,
    last_attempt: Option<u64>,
}

const REREGISTRATION_IDLE: Reregistration = Reregistration {
    pending: false,
    last_forget: None,
    last_attempt: None,
};

#[cfg(not(test))]
fn reregistration_slot() -> &'static Mutex<Reregistration> {
    static SLOT: Mutex<Reregistration> = Mutex::new(REREGISTRATION_IDLE);
    &SLOT
}

#[cfg(test)]
mod reregistration_scope {
    use std::cell::Cell;
    use std::sync::Mutex;

    use super::{REREGISTRATION_IDLE, Reregistration};

    thread_local! {
        static SCOPED: Cell<Option<&'static Mutex<Reregistration>>> = const { Cell::new(None) };
    }

    pub(super) fn reregistration_slot() -> &'static Mutex<Reregistration> {
        SCOPED.with(|cell| {
            cell.get().unwrap_or_else(|| {
                let fresh: &'static Mutex<Reregistration> =
                    Box::leak(Box::new(Mutex::new(REREGISTRATION_IDLE)));
                cell.set(Some(fresh));
                fresh
            })
        })
    }

    struct Entered(Option<&'static Mutex<Reregistration>>);

    impl Drop for Entered {
        fn drop(&mut self) {
            SCOPED.with(|cell| cell.set(self.0));
        }
    }

    pub(crate) fn carried<F, T>(work: F) -> impl FnOnce() -> T + Send + 'static
    where
        F: FnOnce() -> T + Send + 'static,
    {
        let scoped = reregistration_slot();
        move || {
            let _entered = Entered(SCOPED.with(|cell| cell.replace(Some(scoped))));
            work()
        }
    }
}

#[cfg(test)]
pub(crate) use reregistration_scope::carried;
#[cfg(test)]
use reregistration_scope::reregistration_slot;

fn within_window(last: Option<u64>, now_seconds: u64) -> bool {
    last.is_some_and(|last| now_seconds < last.saturating_add(REREGISTER_INTERVAL_SECONDS))
}

pub(crate) fn request_reregistration() {
    if let Ok(mut slot) = reregistration_slot().lock() {
        *slot = Reregistration {
            pending: true,
            last_attempt: None,
            ..*slot
        };
    }
}

#[cfg(test)]
pub(crate) fn reregistration_pending() -> bool {
    reregistration_slot()
        .lock()
        .map(|slot| slot.pending)
        .unwrap_or(false)
}

pub(crate) fn reregistration_attempt_due(now_seconds: u64) -> bool {
    let Ok(mut slot) = reregistration_slot().lock() else {
        return false;
    };
    if !slot.pending || within_window(slot.last_attempt, now_seconds) {
        return false;
    }
    *slot = Reregistration {
        last_attempt: Some(now_seconds),
        ..*slot
    };
    true
}

pub(crate) fn clear_reregistration() {
    if let Ok(mut slot) = reregistration_slot().lock() {
        *slot = Reregistration {
            pending: false,
            ..*slot
        };
    }
}

fn reregistration_window_open(now_seconds: u64) -> bool {
    reregistration_slot()
        .lock()
        .is_ok_and(|slot| !within_window(slot.last_forget, now_seconds))
}

fn note_forget(now_seconds: u64) {
    if let Ok(mut slot) = reregistration_slot().lock() {
        *slot = Reregistration {
            last_forget: Some(now_seconds),
            ..*slot
        };
    }
}

fn definitive_proof_refusal(body: &str) -> bool {
    body_code(body).as_deref() == Some(DEVICE_PROOF_FAILED)
        && body_detail(body, "reason")
            .is_some_and(|reason| DEFINITIVE_PROOF_REASONS.contains(&reason.as_str()))
}

pub(crate) fn proof_rejected_with(
    store: &SecureStore,
    proof: &AttachedProof,
    body: &str,
    now_seconds: u64,
) -> bool {
    if proof.user_key_id().is_none() || !definitive_proof_refusal(body) {
        return false;
    }
    if !reregistration_window_open(now_seconds) {
        tracing::warn!(
            event = "user_key",
            outcome = "reregister_suppressed",
            "the admin console refused this device's user key again; waiting before another registration"
        );
        return false;
    }
    if forget(store, proof.console()).is_err() {
        return false;
    }
    note_forget(now_seconds);
    super::device_cert::forget();
    request_reregistration();
    tracing::warn!(
        event = "user_key",
        outcome = "proof_refused",
        "the admin console no longer accepts this device's user key; it is registered again"
    );
    true
}

const TRANSIENT_PROOF_REASON: &str = "retry";
const ENROLLMENT_REVOKED: &str = "enrollment_revoked";

pub(crate) fn device_not_recognised(status: u16, body: &str) -> bool {
    match status {
        401 => {
            body_code(body).as_deref() == Some(DEVICE_PROOF_FAILED)
                && body_detail(body, "reason").as_deref() != Some(TRANSIENT_PROOF_REASON)
        }
        403 => body_code(body).as_deref() == Some(ENROLLMENT_REVOKED),
        _ => false,
    }
}

pub(crate) fn enrolled_device_required(status: u16, body: &str) -> bool {
    status == 403 && body_code(body).as_deref() == Some(ENROLLED_DEVICE_REQUIRED)
}

#[cfg(test)]
pub(crate) fn state_test_lock() -> (
    std::sync::MutexGuard<'static, ()>,
    std::sync::MutexGuard<'static, ()>,
) {
    static LOCK: Mutex<()> = Mutex::new(());
    let state = LOCK
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let cache = super::device_cert::cache_test_lock();
    if let Ok(mut slot) = reregistration_slot().lock() {
        *slot = REREGISTRATION_IDLE;
    }
    super::device_cert::forget();
    (state, cache)
}

#[cfg(test)]
#[path = "managed_user_key_tests.rs"]
mod tests;
