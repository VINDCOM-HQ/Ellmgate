use serde_json::Value;

use super::anchor::TrustAnchor;
use super::client::{
    ConsoleReply, ConsoleRequest, EnrollError, MACHINE_ATTESTATION_PATH, http_client, post_json,
};
use super::local_state::DeviceKey;
use super::machine::{
    MachineEnv, MachineError, machine_target, now_seconds, status_of, with_field,
};
use super::machine_docs::{
    MACHINE_ATTESTATION_FILE, MACHINE_ATTESTATION_PENDING_FILE, MACHINE_USER_KEYS_FILE,
    document_bytes, new_attestation, new_user_keys, parse_attestation, parse_user_keys,
};
use super::machine_enroll::{Attestation, PreparedMak, create_mak, discard_mak};
use super::mak_keys::{CreatedMak, MakFailure};
use super::protocol::{ProofPurpose, proof_headers, thumbprint};
use super::record::{MachineRecord, RecordSource, VerifiedRecord};
use super::schema::user_key::MachineAttestationDocument;
use super::user_key_sign::{MachineAttestationBuild, build_machine_attestation_request};
use super::user_key_verify::{MachineAttestationContext, verify_machine_attestation_response};
use crate::config_signature::PublicKey;

const MAX_ANCHOR_KEYS: usize = 4;

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(in crate::enrollment) struct AttestOptions {
    pub(in crate::enrollment) replace: bool,
    pub(in crate::enrollment) require_tpm: bool,
}

pub(in crate::enrollment) struct Enrolled {
    pub(in crate::enrollment) console: super::console::AdminConsole,
    expected_deployment: String,
    pub(in crate::enrollment) pinned_keys: Vec<PublicKey>,
    pub(in crate::enrollment) record: VerifiedRecord,
}

pub(in crate::enrollment) fn enrolled(env: &dyn MachineEnv) -> Result<Enrolled, MachineError> {
    let target = machine_target(env)?;
    let record = match env.record(&target.console) {
        MachineRecord::Verified(record) if record.source == RecordSource::Machine => record,
        MachineRecord::Rejected => return Err(MachineError::MachineTrust),
        MachineRecord::Verified(_) | MachineRecord::Absent => {
            return Err(MachineError::NotEnrolled);
        }
    };
    if record.deployment_id != target.expected_deployment {
        return Err(MachineError::Mismatch);
    }
    Ok(Enrolled {
        console: target.console,
        expected_deployment: target.expected_deployment,
        pinned_keys: target.pinned_keys,
        record,
    })
}

pub(in crate::enrollment) fn machine_anchor(
    record: &VerifiedRecord,
    pinned: &[PublicKey],
) -> TrustAnchor {
    let mut anchor = TrustAnchor::from_record(record, None);
    for key in pinned {
        if anchor.keys.len() < MAX_ANCHOR_KEYS && !anchor.keys.iter().any(|k| k.kid == key.kid) {
            anchor.keys.push(key.clone());
        }
    }
    anchor
}

fn attestation_document(
    env: &dyn MachineEnv,
    file: &str,
    enrollment_id: &str,
) -> Option<MachineAttestationDocument> {
    let bytes = env.read_document(file).ok()??;
    parse_attestation(&bytes, enrollment_id)
}

fn still_usable(env: &dyn MachineEnv, document: &MachineAttestationDocument) -> bool {
    env.mak()
        .public(&document.key_name, document.provider)
        .is_ok_and(|public| public.thumbprint() == document.mak_thumbprint.as_ref())
}

fn creation_error(failure: MakFailure) -> MachineError {
    match failure {
        MakFailure::Unsupported => MachineError::AttestUnsupported,
        MakFailure::TpmUnavailable => MachineError::TpmRequired,
        MakFailure::AccessMismatch => MachineError::MachineTrust,
        MakFailure::Exists
        | MakFailure::NotFound
        | MakFailure::KeyMismatch
        | MakFailure::Unavailable => MachineError::Unavailable,
    }
}

enum Unregistered {
    Refused(MachineError),
    Ambiguous(MachineError),
}

fn reply_error(reply: &ConsoleReply) -> Unregistered {
    match reply.status {
        409 => Unregistered::Refused(MachineError::MakAlreadyRegistered),
        429 => Unregistered::Refused(MachineError::Unavailable),
        500..=599 => Unregistered::Ambiguous(MachineError::Unavailable),
        _ => Unregistered::Refused(MachineError::Refused),
    }
}

async fn register(
    env: &dyn MachineEnv,
    enrolled: &Enrolled,
    device: &DeviceKey,
    prepared: &PreparedMak,
    replace: bool,
) -> Result<(), Unregistered> {
    let refused = Unregistered::Refused;
    let http = http_client().ok_or(refused(MachineError::Unavailable))?;
    let enrollment_id = enrolled.record.enrollment_id.as_str();
    let proof = device
        .key
        .sign_fresh(ProofPurpose::Attest, enrollment_id, now_seconds())
        .ok_or(refused(MachineError::Unavailable))?;
    let mak_thumbprint = prepared.created.public.thumbprint();
    let sign = |message: &[u8]| {
        env.mak()
            .sign(
                &prepared.name,
                prepared.created.provider,
                &mak_thumbprint,
                message,
            )
            .ok()
    };
    let request = build_machine_attestation_request(
        &MachineAttestationBuild {
            console_url: enrolled.console.url(),
            enrollment_id,
            proof_nonce: &proof.nonce,
            device: &device.key,
            mak: &prepared.created.public,
            protection: prepared.created.provider.protection(),
            replace,
        },
        &sign,
    )
    .ok_or(refused(MachineError::Unavailable))?;
    let body = serde_json::to_vec(&request).map_err(|_| refused(MachineError::Unavailable))?;
    let headers = proof_headers(&proof);
    let reply = post_json(
        &http,
        ConsoleRequest {
            console_url: enrolled.console.url(),
            path: MACHINE_ATTESTATION_PATH,
            headers: &headers,
            bearer: None,
            body,
        },
    )
    .await
    .map_err(|error| match error {
        EnrollError::InsecureConsole => refused(MachineError::NoPolicy),
        EnrollError::Internal => refused(MachineError::Unavailable),
        _ => Unregistered::Ambiguous(MachineError::Unavailable),
    })?;
    if reply.status != 200 {
        return Err(reply_error(&reply));
    }
    let anchor = machine_anchor(&enrolled.record, &enrolled.pinned_keys);
    let device_thumbprint = thumbprint(&device.key.public_key())
        .ok_or(Unregistered::Ambiguous(MachineError::Unverified))?;
    verify_machine_attestation_response(
        reply.header.as_deref(),
        &reply.body,
        &MachineAttestationContext {
            anchor: &anchor,
            proof_nonce: &proof.nonce,
            device_thumbprint: &device_thumbprint,
            enrollment_id,
            mak_thumbprint: &mak_thumbprint,
            now_seconds: now_seconds(),
        },
    )
    .ok_or(Unregistered::Ambiguous(MachineError::Unverified))?;
    Ok(())
}

fn record_attestation(
    env: &dyn MachineEnv,
    file: &str,
    enrolled: &Enrolled,
    prepared: &PreparedMak,
) -> Result<(), MachineError> {
    let created_at = chrono::DateTime::from_timestamp(
        i64::try_from(now_seconds()).map_err(|_| MachineError::Unavailable)?,
        0,
    )
    .map(|time| time.to_rfc3339_opts(chrono::SecondsFormat::Secs, true))
    .ok_or(MachineError::Unavailable)?;
    let bytes = new_attestation(
        &enrolled.record.enrollment_id,
        &prepared.name,
        prepared.created.provider,
        &prepared.created.public.thumbprint(),
        &created_at,
    )
    .and_then(|document| document_bytes(&document))
    .ok_or(MachineError::Unavailable)?;
    env.write_document(file, &bytes)
        .map_err(|_| MachineError::MachineTrust)
}

fn reusable_pending(
    env: &dyn MachineEnv,
    pending: &MachineAttestationDocument,
) -> Option<PreparedMak> {
    let public = env
        .mak()
        .public(&pending.key_name, pending.provider)
        .ok()
        .filter(|public| public.thumbprint() == pending.mak_thumbprint.as_ref())?;
    Some(PreparedMak {
        name: pending.key_name.clone(),
        created: CreatedMak {
            provider: pending.provider,
            public,
        },
    })
}

fn incomplete(env: &dyn MachineEnv, prepared: &PreparedMak) -> MachineError {
    discard_mak(env, prepared);
    tracing::warn!(
        event = "machine_attestation",
        outcome = "incomplete",
        "the accepted machine attestation key could not be recorded and was deleted"
    );
    MachineError::AttestationIncomplete
}

fn unregistered(
    env: &dyn MachineEnv,
    enrolled: &Enrolled,
    prepared: &PreparedMak,
    outcome: Unregistered,
) -> MachineError {
    match outcome {
        Unregistered::Refused(error) => {
            discard_mak(env, prepared);
            if env
                .remove_document(MACHINE_ATTESTATION_PENDING_FILE)
                .is_err()
            {
                tracing::warn!(
                    event = "machine_attestation",
                    outcome = "pending_kept",
                    "the pending machine attestation document could not be removed"
                );
            }
            tracing::warn!(
                event = "machine_attestation",
                outcome = "refused",
                exit_code = error.exit_code(),
                "the admin console did not accept the machine attestation key"
            );
            error
        }
        Unregistered::Ambiguous(error) => {
            if record_attestation(env, MACHINE_ATTESTATION_PENDING_FILE, enrolled, prepared)
                .is_err()
            {
                return incomplete(env, prepared);
            }
            tracing::warn!(
                event = "machine_attestation",
                outcome = "pending",
                exit_code = error.exit_code(),
                "the admin console's answer was lost; the key is kept for the next attempt"
            );
            MachineError::AttestationPending
        }
    }
}

fn retire(env: &dyn MachineEnv, previous: Option<MachineAttestationDocument>) {
    let Some(previous) = previous else {
        return;
    };
    if env
        .mak()
        .delete(&previous.key_name, previous.provider)
        .is_err()
    {
        tracing::warn!(
            event = "machine_attestation",
            outcome = "previous_key_kept",
            "the replaced machine attestation key could not be deleted"
        );
    }
}

pub(in crate::enrollment) async fn attest_machine(
    env: &dyn MachineEnv,
    options: AttestOptions,
) -> Result<Value, MachineError> {
    if !env.elevated() {
        return Err(MachineError::NotElevated);
    }
    if !env.mak().supported() {
        return Err(MachineError::AttestUnsupported);
    }
    let enrolled = enrolled(env)?;
    let device = env
        .load_device_key(&enrolled.console)
        .filter(|device| device.enrollment_id == enrolled.record.enrollment_id)
        .ok_or(MachineError::NoDeviceKey)?;
    ensure_user_keys(env, &enrolled.record.enrollment_id)?;
    let status = status_of(Some(&enrolled.console), Some(&enrolled.record));
    let enrollment_id = enrolled.record.enrollment_id.as_str();
    let previous = attestation_document(env, MACHINE_ATTESTATION_FILE, enrollment_id);
    let pending = attestation_document(env, MACHINE_ATTESTATION_PENDING_FILE, enrollment_id);
    if !options.replace
        && pending.is_none()
        && let Some(document) = previous.as_ref()
        && still_usable(env, document)
    {
        return Ok(with_field(
            status,
            "attestation",
            Attestation::Already.as_str(),
        ));
    }
    let replace = options.replace || pending.is_some();
    let prepared = match pending
        .as_ref()
        .and_then(|pending| reusable_pending(env, pending))
    {
        Some(prepared) => prepared,
        None => create_mak(env, &enrolled.expected_deployment, options.require_tpm)
            .map_err(creation_error)?,
    };
    if let Err(outcome) = register(env, &enrolled, &device, &prepared, replace).await {
        return Err(unregistered(env, &enrolled, &prepared, outcome));
    }
    if record_attestation(env, MACHINE_ATTESTATION_FILE, &enrolled, &prepared).is_err() {
        return Err(incomplete(env, &prepared));
    }
    if pending.is_some()
        && env
            .remove_document(MACHINE_ATTESTATION_PENDING_FILE)
            .is_err()
    {
        tracing::warn!(
            event = "machine_attestation",
            outcome = "pending_kept",
            "the pending machine attestation document could not be removed"
        );
    }
    retire(
        env,
        previous.filter(|document| document.key_name != prepared.name),
    );
    tracing::info!(
        event = "machine_attestation",
        outcome = "registered",
        replace = options.replace,
        "the machine attestation key was registered with the admin console"
    );
    Ok(with_field(
        status,
        "attestation",
        Attestation::of(prepared.created.provider).as_str(),
    ))
}

fn ensure_user_keys(env: &dyn MachineEnv, enrollment_id: &str) -> Result<bool, MachineError> {
    let existing = env
        .read_document(MACHINE_USER_KEYS_FILE)
        .ok()
        .flatten()
        .and_then(|bytes| parse_user_keys(&bytes, enrollment_id));
    if existing.is_some() {
        return Ok(false);
    }
    let bytes = new_user_keys(enrollment_id)
        .and_then(|document| document_bytes(&document))
        .ok_or(MachineError::Unavailable)?;
    env.write_document(MACHINE_USER_KEYS_FILE, &bytes)
        .map_err(|_| MachineError::MachineTrust)?;
    tracing::info!(
        event = "machine_user_keys",
        outcome = "written",
        "the machine user-keys document was written"
    );
    Ok(true)
}

pub(in crate::enrollment) fn write_machine_user_keys(
    env: &dyn MachineEnv,
) -> Result<Value, MachineError> {
    if !env.elevated() {
        return Err(MachineError::NotElevated);
    }
    let enrolled = enrolled(env)?;
    let status = status_of(Some(&enrolled.console), Some(&enrolled.record));
    let written = ensure_user_keys(env, &enrolled.record.enrollment_id)?;
    Ok(with_field(
        status,
        "userKeys",
        if written { "written" } else { "already" },
    ))
}

#[cfg(test)]
#[path = "machine_attest_tests.rs"]
mod tests;
