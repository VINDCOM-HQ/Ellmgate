use ellmgate_local_storage::SecureStore;

use super::console::AdminConsole;
use super::local_state::{RevokedMarker, load_device_key, load_revoked, mark_revoked, read_anchor};
use super::managed_user_key::{HeartbeatAttester, UserKeyRevocation};
use super::protocol::{ProofPurpose, proof_headers, thumbprint};
use super::reroot::RerootEffects;
use super::schema::wire::{Rfc3339Timestamp, Uuid};
use super::user_key_env::{heartbeat_attestation, system_env};
use super::verify::{RevocationContext, verify_revocation};

pub(crate) const REVOKED_REASON: &str = "enrollment-revoked";
pub(crate) const DEVICE_NOT_RECOGNISED_REASON: &str = "device-not-recognised";
pub(crate) const DEVICE_NOT_RECOGNISED_MESSAGE: &str = "The admin console does not recognise this device's enrolment. It may be a different Ellmgate deployment, or the device was unenrolled there.";
pub(crate) const REVOKED_MESSAGE: &str =
    "This device's enrolment was revoked by your administrator. Ask IT to re-enrol it.";
pub(crate) const STATE_UNAVAILABLE_MESSAGE: &str =
    "The enrolment state on this device could not be read; managed operation is paused.";
const MAX_NOTICE_BYTES: usize = 16 * 1024;

pub(crate) async fn run_blocking<T: Send + 'static>(
    operation: impl FnOnce() -> T + Send + 'static,
) -> Option<T> {
    crate::blocking::spawn_blocking(operation).await.ok()
}

pub(crate) struct AttachedProof {
    console: AdminConsole,
    enrollment_id: String,
    user_key_id: Option<String>,
    nonce: String,
    thumbprint: String,
    headers: Vec<(&'static str, String)>,
}

impl AttachedProof {
    pub(in crate::enrollment) fn user_key(
        console: AdminConsole,
        enrollment_id: String,
        user_key_id: String,
        nonce: String,
        thumbprint: String,
        headers: Vec<(&'static str, String)>,
    ) -> Self {
        Self {
            console,
            enrollment_id,
            user_key_id: Some(user_key_id),
            nonce,
            thumbprint,
            headers,
        }
    }

    pub(crate) fn apply(&self, mut request: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
        for (name, value) in &self.headers {
            request = request.header(*name, value);
        }
        request
    }

    pub(crate) fn console(&self) -> &AdminConsole {
        &self.console
    }

    pub(crate) fn enrollment_id(&self) -> &str {
        &self.enrollment_id
    }

    pub(crate) fn user_key_id(&self) -> Option<&str> {
        self.user_key_id.as_deref()
    }

    pub(crate) fn nonce(&self) -> &str {
        &self.nonce
    }

    pub(crate) fn thumbprint(&self) -> &str {
        &self.thumbprint
    }

    pub(crate) fn headers(&self) -> &[(&'static str, String)] {
        &self.headers
    }
}

pub(crate) enum ProofPlan {
    Unsigned,
    Revoked,
    Unavailable,
    Attach(Box<AttachedProof>),
}

impl ProofPlan {
    pub(crate) fn into_proof(self) -> Option<AttachedProof> {
        match self {
            Self::Attach(proof) => Some(*proof),
            Self::Unsigned | Self::Revoked | Self::Unavailable => None,
        }
    }
}

fn unavailable(reason: &'static str) -> ProofPlan {
    tracing::warn!(
        event = "device_proof",
        reason,
        "the enrolment state could not be read; the request is not sent"
    );
    ProofPlan::Unavailable
}

pub(in crate::enrollment) struct PlanRequest<'a> {
    pub(in crate::enrollment) purpose: ProofPurpose,
    pub(in crate::enrollment) expected_enrollment: Option<&'a str>,
    pub(in crate::enrollment) bearer: Option<&'a str>,
    pub(in crate::enrollment) identity_hash: Option<&'a str>,
    pub(in crate::enrollment) now_seconds: u64,
}

pub(in crate::enrollment) fn plan_with(
    store: &SecureStore,
    console: &AdminConsole,
    request: &PlanRequest<'_>,
    attester: Option<HeartbeatAttester<'_>>,
) -> ProofPlan {
    let (purpose, expected_enrollment, now_seconds) = (
        request.purpose,
        request.expected_enrollment,
        request.now_seconds,
    );
    let device = match load_device_key(store, console) {
        Ok(Some(device)) => device,
        Ok(None) => {
            return match super::managed_user_key::plan_with(
                store,
                console,
                purpose,
                super::managed_user_key::Presenter {
                    bearer: request.bearer,
                    identity_hash: request.identity_hash,
                },
                now_seconds,
                attester,
            ) {
                ProofPlan::Attach(proof)
                    if expected_enrollment
                        .is_some_and(|expected| expected != proof.enrollment_id) =>
                {
                    ProofPlan::Unsigned
                }
                plan => plan,
            };
        }
        Err(_) => return unavailable("device_key_unreadable"),
    };
    if expected_enrollment.is_some_and(|expected| expected != device.enrollment_id) {
        return ProofPlan::Unsigned;
    }
    match load_revoked(store, console) {
        Ok(Some(marker)) if marker.enrollment_id.as_ref() == device.enrollment_id => {
            return ProofPlan::Revoked;
        }
        Ok(_) => {}
        Err(_) => return unavailable("revocation_unreadable"),
    }
    let Some(thumbprint) = thumbprint(&device.key.public_key()) else {
        return unavailable("device_key_malformed");
    };
    let Some(signed) = device
        .key
        .sign_fresh(purpose, &device.enrollment_id, now_seconds)
    else {
        return unavailable("signing_failed");
    };
    ProofPlan::Attach(Box::new(AttachedProof {
        console: console.clone(),
        enrollment_id: device.enrollment_id,
        user_key_id: None,
        nonce: signed.nonce.clone(),
        thumbprint,
        headers: proof_headers(&signed).to_vec(),
    }))
}

pub(in crate::enrollment) fn live_key_thumbprint_with(
    store: &SecureStore,
    console: &AdminConsole,
) -> Option<String> {
    let (enrollment_id, public_key) = match load_device_key(store, console) {
        Ok(Some(device)) => (device.enrollment_id, device.key.public_key()),
        Ok(None) => super::managed_user_key::live_key(store, console)?,
        Err(_) => return None,
    };
    match load_revoked(store, console) {
        Ok(Some(marker)) if marker.enrollment_id.as_ref() == enrollment_id => None,
        Ok(_) => thumbprint(&public_key),
        Err(_) => None,
    }
}

pub(crate) fn live_key_thumbprint(console: &AdminConsole) -> Option<String> {
    let store = crate::config_trust::trust_store().ok()?;
    live_key_thumbprint_with(&store, console)
}

fn now_seconds() -> u64 {
    crate::clock::now_ms() / 1000
}

pub(crate) async fn plan(
    console: &AdminConsole,
    purpose: ProofPurpose,
    expected_enrollment: Option<String>,
    bearer: Option<String>,
) -> ProofPlan {
    let Ok(store) = crate::config_trust::trust_store() else {
        return unavailable("store_unavailable");
    };
    let console = console.clone();
    let env = system_env();
    let identity_hash = super::user_key_store::bound_subject_hash();
    run_blocking(move || {
        let attest = |enrollment_id: &str,
                      unsigned: &super::user_key_headers::UnsignedUserKeyProof<'_>,
                      bearer_hash: &str| {
            heartbeat_attestation(env.as_ref(), enrollment_id, unsigned, bearer_hash)
        };
        plan_with(
            &store,
            &console,
            &PlanRequest {
                purpose,
                expected_enrollment: expected_enrollment.as_deref(),
                bearer: bearer.as_deref(),
                identity_hash: identity_hash.as_deref(),
                now_seconds: now_seconds(),
            },
            Some(&attest),
        )
    })
    .await
    .unwrap_or(ProofPlan::Unavailable)
}

pub(crate) async fn read_notice(mut response: reqwest::Response) -> (Option<String>, String) {
    let header = response
        .headers()
        .get(crate::config_signature::SIGNATURE_HEADER)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    let mut body = Vec::new();
    while let Ok(Some(chunk)) = response.chunk().await {
        body.extend_from_slice(&chunk);
        if body.len() > MAX_NOTICE_BYTES {
            return (header, String::new());
        }
    }
    (header, String::from_utf8(body).unwrap_or_default())
}

pub(in crate::enrollment) fn apply_machine_revocation(
    store: &SecureStore,
    console: &AdminConsole,
    enrollment_id: &str,
    revoked_at: &Rfc3339Timestamp,
    effects: &dyn RerootEffects,
) -> bool {
    let Ok(enrollment_id) = Uuid::try_from(enrollment_id.to_string()) else {
        return false;
    };
    let marker = RevokedMarker {
        enrollment_id,
        revoked_at: revoked_at.clone(),
    };
    if mark_revoked(store, console, &marker).is_err() {
        tracing::warn!(
            event = "enrollment_revocation",
            outcome = "unstorable",
            "a verified revocation could not be recorded; managed operation stops for this run"
        );
    }
    super::device_cert::forget();
    effects.drop_bearer();
    effects.clear_config_etag();
    if effects.remove_cached_config().is_err() {
        tracing::warn!(
            event = "enrollment_revocation",
            outcome = "cached_config_kept",
            "the cached managed configuration could not be removed after a revocation"
        );
    }
    tracing::warn!(
        event = "enrollment_revocation",
        outcome = "revoked",
        "the admin console revoked this device's enrolment; managed operation is blocked"
    );
    true
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Revocation {
    None,
    Revoked,
    UserKeyRevoked,
}

pub(crate) fn confirm_revocation_with(
    store: &SecureStore,
    proof: &AttachedProof,
    header: Option<&str>,
    body: &str,
    effects: &dyn RerootEffects,
    now_seconds: u64,
) -> Revocation {
    let Some(notice) = super::verify::signed_notice_of(body) else {
        return Revocation::None;
    };
    let body = notice.as_str();
    if proof.user_key_id.is_some() {
        return match super::managed_user_key::confirm_with(
            store,
            proof,
            header,
            body,
            effects,
            now_seconds,
        ) {
            UserKeyRevocation::None => Revocation::None,
            UserKeyRevocation::Machine => Revocation::Revoked,
            UserKeyRevocation::UserKey { .. } => Revocation::UserKeyRevoked,
        };
    }
    let Ok(Some(anchor)) = read_anchor(store, &proof.console) else {
        return Revocation::None;
    };
    let Some(notice) = verify_revocation(
        header,
        body,
        &RevocationContext {
            anchor: &anchor,
            enrollment_id: &proof.enrollment_id,
            proof_nonce: &proof.nonce,
            device_thumbprint: &proof.thumbprint,
            now_seconds,
        },
    ) else {
        tracing::warn!(
            event = "enrollment_revocation",
            outcome = "unverified",
            "a revocation notice could not be verified against the pinned signing key and was ignored"
        );
        return Revocation::None;
    };
    if apply_machine_revocation(
        store,
        &proof.console,
        &proof.enrollment_id,
        &notice.revoked_at,
        effects,
    ) {
        Revocation::Revoked
    } else {
        Revocation::None
    }
}

pub(crate) async fn confirm_revocation(
    proof: AttachedProof,
    header: Option<String>,
    body: String,
) -> Revocation {
    let Ok(store) = crate::config_trust::trust_store() else {
        return Revocation::None;
    };
    run_blocking(move || {
        confirm_revocation_with(
            &store,
            &proof,
            header.as_deref(),
            &body,
            &super::reroot::EngineEffects,
            now_seconds(),
        )
    })
    .await
    .unwrap_or(Revocation::None)
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum RevocationState {
    Clear,
    Revoked,
    Unreadable,
}

fn proof_enrollment(store: &SecureStore, console: &AdminConsole) -> Result<Option<String>, ()> {
    match load_device_key(store, console) {
        Ok(Some(device)) => return Ok(Some(device.enrollment_id)),
        Ok(None) => {}
        Err(_) => return Err(()),
    }
    match super::user_key_store::load(store, console) {
        Ok(key) => Ok(key.map(|key| key.enrollment_id)),
        Err(_) => Err(()),
    }
}

pub(crate) fn revocation_state_with(
    store: &SecureStore,
    console: &AdminConsole,
) -> RevocationState {
    let enrollment_id = match proof_enrollment(store, console) {
        Ok(Some(enrollment_id)) => enrollment_id,
        Ok(None) => return RevocationState::Clear,
        Err(()) => return RevocationState::Unreadable,
    };
    match load_revoked(store, console) {
        Ok(Some(marker)) if marker.enrollment_id.as_ref() == enrollment_id => {
            RevocationState::Revoked
        }
        Ok(_) => RevocationState::Clear,
        Err(_) => RevocationState::Unreadable,
    }
}

pub(crate) async fn revocation_state(console: &AdminConsole) -> RevocationState {
    let Ok(store) = crate::config_trust::trust_store() else {
        return RevocationState::Unreadable;
    };
    let console = console.clone();
    run_blocking(move || revocation_state_with(&store, &console))
        .await
        .unwrap_or(RevocationState::Unreadable)
}

pub(crate) async fn sign_in_refusal(console: &AdminConsole) -> Option<axum::response::Response> {
    match revocation_state(console).await {
        RevocationState::Clear => None,
        RevocationState::Revoked => {
            tracing::warn!(
                event = "enrollment_revocation",
                outcome = "sign_in_refused",
                "sign-in was refused because this device's enrolment was revoked"
            );
            Some(revoked_response(console))
        }
        RevocationState::Unreadable => {
            tracing::warn!(
                event = "enrollment_revocation",
                outcome = "state_unreadable",
                "sign-in was refused because the enrolment state could not be read"
            );
            Some(state_unavailable_response())
        }
    }
}

pub(crate) fn revoked_response(console: &AdminConsole) -> axum::response::Response {
    use axum::response::IntoResponse;
    crate::api_errors::ApiError::new(crate::api_errors::ErrorCode::EnrollmentRevoked)
        .with_message(REVOKED_MESSAGE)
        .with_detail("consoleHost", serde_json::Value::String(console.host()))
        .into_response()
}

pub(crate) fn state_unavailable_response() -> axum::response::Response {
    use axum::response::IntoResponse;
    crate::api_errors::ApiError::new(crate::api_errors::ErrorCode::EnrollmentStateUnavailable)
        .with_message(STATE_UNAVAILABLE_MESSAGE)
        .into_response()
}

#[cfg(test)]
pub(crate) fn seed_revoked_for_tests(
    store: &SecureStore,
    console: &AdminConsole,
) -> anyhow::Result<()> {
    let enrollment = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f";
    super::local_state::save_device_key(
        store,
        console,
        enrollment,
        &super::protocol::DeviceSigningKey::from_test_seed([8; 32]),
    )?;
    let marker = RevokedMarker {
        enrollment_id: Uuid::try_from(enrollment.to_string())
            .map_err(|_| anyhow::anyhow!("uuid"))?,
        revoked_at: super::schema::wire::Rfc3339Timestamp::try_from(String::from(
            "2027-01-15T07:00:00Z",
        ))
        .map_err(|_| anyhow::anyhow!("timestamp"))?,
    };
    mark_revoked(store, console, &marker)
}

#[cfg(test)]
pub(crate) fn clear_seeded_for_tests(
    store: &SecureStore,
    console: &AdminConsole,
) -> anyhow::Result<()> {
    super::local_state::forget_scoped_device_key(
        store,
        super::local_state::KeyScope::User,
        console,
    )?;
    super::local_state::clear_revoked(store, console)
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Blocked {
    Revoked,
    Unavailable,
}

pub(crate) async fn request_proof(
    console: &AdminConsole,
    purpose: ProofPurpose,
    anchor: Option<&crate::config_signature::TrustAnchor>,
    bearer: Option<&str>,
) -> Result<Option<AttachedProof>, Blocked> {
    let expected = anchor.and_then(|anchor| anchor.enrollment_id().map(str::to_string));
    match plan(console, purpose, expected, bearer.map(str::to_string)).await {
        ProofPlan::Revoked => Err(Blocked::Revoked),
        ProofPlan::Unavailable => Err(Blocked::Unavailable),
        plan => Ok(plan.into_proof()),
    }
}

pub(in crate::enrollment) struct IdentityProofRequest<'a> {
    pub(in crate::enrollment) expected_enrollment: Option<&'a str>,
    pub(in crate::enrollment) bearer: &'a str,
    pub(in crate::enrollment) identity_hash: Option<&'a str>,
    pub(in crate::enrollment) now_seconds: u64,
}

pub(in crate::enrollment) fn identity_proof_with(
    store: &SecureStore,
    console: &AdminConsole,
    request: &IdentityProofRequest<'_>,
) -> Option<AttachedProof> {
    plan_with(
        store,
        console,
        &PlanRequest {
            purpose: ProofPurpose::Bootstrap,
            expected_enrollment: request.expected_enrollment,
            bearer: Some(request.bearer),
            identity_hash: request.identity_hash,
            now_seconds: request.now_seconds,
        },
        None,
    )
    .into_proof()
}

pub(crate) async fn identity_proof(
    console: &AdminConsole,
    anchor: Option<&crate::config_signature::TrustAnchor>,
    bearer: &str,
) -> Option<AttachedProof> {
    let store = crate::config_trust::trust_store().ok()?;
    let console = console.clone();
    let expected = anchor.and_then(|anchor| anchor.enrollment_id().map(str::to_string));
    let bearer = bearer.to_string();
    let identity_hash = super::user_key_store::bound_subject_hash();
    run_blocking(move || {
        identity_proof_with(
            &store,
            &console,
            &IdentityProofRequest {
                expected_enrollment: expected.as_deref(),
                bearer: &bearer,
                identity_hash: identity_hash.as_deref(),
                now_seconds: now_seconds(),
            },
        )
    })
    .await
    .flatten()
}

pub(crate) fn blocked_message(blocked: Blocked) -> (&'static str, &'static str) {
    match blocked {
        Blocked::Revoked => (REVOKED_MESSAGE, REVOKED_REASON),
        Blocked::Unavailable => (STATE_UNAVAILABLE_MESSAGE, "integrity"),
    }
}

pub(crate) fn attach(
    request: reqwest::RequestBuilder,
    proof: Option<&AttachedProof>,
) -> reqwest::RequestBuilder {
    match proof {
        Some(proof) => proof.apply(request),
        None => request,
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Refusal {
    Other,
    Revoked,
    UserKeyRevoked,
    UserKeyRejected,
    EnrolledDeviceRequired,
    DeviceNotRecognised,
}

pub(crate) async fn refusal(response: reqwest::Response, proof: Option<AttachedProof>) -> Refusal {
    let status = response.status().as_u16();
    if status != 401 && status != 403 {
        return Refusal::Other;
    }
    let (header, body) = read_notice(response).await;
    if super::managed_user_key::enrolled_device_required(status, &body) {
        return Refusal::EnrolledDeviceRequired;
    }
    let Some(proof) = proof else {
        return Refusal::Other;
    };
    let not_recognised = super::managed_user_key::device_not_recognised(status, &body);
    if status == 401 {
        let Ok(store) = crate::config_trust::trust_store() else {
            return unrecognised_or_other(not_recognised);
        };
        let rejected = run_blocking(move || {
            super::managed_user_key::proof_rejected_with(&store, &proof, &body, now_seconds())
        })
        .await
        .unwrap_or(false);
        return if rejected {
            Refusal::UserKeyRejected
        } else {
            unrecognised_or_other(not_recognised)
        };
    }
    match confirm_revocation(proof, header, body).await {
        Revocation::Revoked => Refusal::Revoked,
        Revocation::UserKeyRevoked => Refusal::UserKeyRevoked,
        Revocation::None => unrecognised_or_other(not_recognised),
    }
}

fn unrecognised_or_other(not_recognised: bool) -> Refusal {
    if not_recognised {
        tracing::warn!(
            event = "enrollment_refusal",
            outcome = "device_not_recognised",
            "the admin console does not recognise this device's enrolment"
        );
        Refusal::DeviceNotRecognised
    } else {
        Refusal::Other
    }
}

#[cfg(test)]
#[path = "managed_tests.rs"]
mod tests;
