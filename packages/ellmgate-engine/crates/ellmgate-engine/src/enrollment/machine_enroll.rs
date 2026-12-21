use std::path::Path;

use serde_json::Value;

use super::acl::MACHINE_RECORD_FILE;
use super::client::{
    EnrollAttempt, EnrollError, MakAttempt, enroll, enroll_v2, http_client, notify_unenroll,
    reported_device,
};
use super::console::AdminConsole;
use super::local_state::DeviceKey;
use super::machine::{MachineEnv, MachineError, Target, machine_target, status_of, with_field};
use super::machine_docs::{
    MACHINE_ATTESTATION_FILE, MACHINE_USER_KEYS_FILE, document_bytes, new_attestation,
    new_user_keys,
};
use super::mak_keys::{CreatedMak, MakFailure, new_key_name};
use super::protocol::DeviceSigningKey;
use super::record::MachineRecord;
use super::schema::record::{EnrollmentRecordV2, RecordVersion2};
use super::schema::user_key::{MakKeyName, MakKeyProvider};
use super::schema::wire::{EnrollmentSource, ServerProof};
use super::verify::VerifiedEnrollment;

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(in crate::enrollment) struct EnrollOptions {
    pub(in crate::enrollment) require_tpm: bool,
    pub(in crate::enrollment) require_mak: bool,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(in crate::enrollment) enum Attestation {
    Tpm,
    Software,
    None,
    Already,
}

impl Attestation {
    pub(in crate::enrollment) fn as_str(self) -> &'static str {
        match self {
            Self::Tpm => "tpm",
            Self::Software => "software",
            Self::None => "none",
            Self::Already => "already",
        }
    }

    pub(in crate::enrollment) fn of(provider: MakKeyProvider) -> Self {
        match provider {
            MakKeyProvider::Platform => Self::Tpm,
            MakKeyProvider::Software => Self::Software,
        }
    }
}

pub(in crate::enrollment) struct PreparedMak {
    pub(in crate::enrollment) name: MakKeyName,
    pub(in crate::enrollment) created: CreatedMak,
}

pub(in crate::enrollment) fn create_mak(
    env: &dyn MachineEnv,
    expected_deployment: &str,
    require_tpm: bool,
) -> Result<PreparedMak, MakFailure> {
    let name = new_key_name(expected_deployment).ok_or(MakFailure::Unavailable)?;
    let created = env.mak().create(&name, require_tpm)?;
    Ok(PreparedMak { name, created })
}

pub(in crate::enrollment) fn discard_mak(env: &dyn MachineEnv, prepared: &PreparedMak) {
    if env
        .mak()
        .delete(&prepared.name, prepared.created.provider)
        .is_err()
    {
        tracing::warn!(
            event = "machine_attestation",
            outcome = "orphaned_key",
            "a machine attestation key that is not recorded on this machine could not be deleted"
        );
    }
}

fn prepare_mak(
    env: &dyn MachineEnv,
    target: &Target,
    options: EnrollOptions,
) -> Result<Option<PreparedMak>, MachineError> {
    if !env.mak().supported() {
        if options.require_tpm {
            return Err(MachineError::TpmRequired);
        }
        if options.require_mak {
            return Err(MachineError::AttestUnsupported);
        }
        return Ok(None);
    }
    match create_mak(env, &target.expected_deployment, options.require_tpm) {
        Ok(prepared) => Ok(Some(prepared)),
        Err(MakFailure::TpmUnavailable) => Err(MachineError::TpmRequired),
        Err(MakFailure::AccessMismatch) => Err(MachineError::MachineTrust),
        Err(failure) => {
            tracing::warn!(
                event = "machine_attestation",
                outcome = "not_created",
                reason = failure.reason(),
                "no machine attestation key could be created"
            );
            if options.require_mak {
                Err(MachineError::MakRequired)
            } else {
                Ok(None)
            }
        }
    }
}

fn machine_record_bytes(verified: &VerifiedEnrollment) -> Option<Vec<u8>> {
    let response = &verified.response;
    let record = EnrollmentRecordV2 {
        v: RecordVersion2,
        enrollment_id: response.enrollment_id.clone(),
        deployment_id: response.deployment_id.clone(),
        console_url: response.console_url.clone(),
        signing_key: response.signing_key.clone(),
        enrolled_at: response.issued_at.clone(),
        source: EnrollmentSource::Mdm,
        server_proof: ServerProof::try_from(String::from(response.server_proof.clone())).ok()?,
    };
    document_bytes(&record)
}

fn log_failure(error: EnrollError) -> MachineError {
    tracing::warn!(
        event = "enrollment",
        outcome = "failed",
        scope = "machine",
        reason = error.reason(),
        "a machine enrolment attempt failed"
    );
    MachineError::from_enroll(error)
}

async fn redeem(
    env: &dyn MachineEnv,
    http: &reqwest::Client,
    attempt: &EnrollAttempt<'_>,
    mak: Option<&PreparedMak>,
) -> Result<(VerifiedEnrollment, Attestation), MachineError> {
    let Some(prepared) = mak else {
        let verified = enroll(http, attempt).await.map_err(log_failure)?;
        return Ok((verified, Attestation::None));
    };
    let provider = prepared.created.provider;
    let thumbprint = prepared.created.public.thumbprint();
    let sign = |message: &[u8]| {
        env.mak()
            .sign(&prepared.name, provider, &thumbprint, message)
            .ok()
    };
    let offer = MakAttempt {
        public: &prepared.created.public,
        protection: provider.protection(),
        sign: &sign,
    };
    match enroll_v2(http, attempt, &offer).await {
        Ok(verified) => Ok((verified, Attestation::of(provider))),
        Err(error) => {
            discard_mak(env, prepared);
            Err(log_failure(error))
        }
    }
}

fn write_user_keys(
    env: &dyn MachineEnv,
    verified: &VerifiedEnrollment,
) -> Result<(), MachineError> {
    let user_keys = new_user_keys(verified.enrollment_id())
        .and_then(|document| document_bytes(&document))
        .ok_or(MachineError::Unavailable)?;
    env.write_document(MACHINE_USER_KEYS_FILE, &user_keys)
        .map_err(|_| MachineError::MachineTrust)
}

fn write_attestation(
    env: &dyn MachineEnv,
    verified: &VerifiedEnrollment,
    prepared: &PreparedMak,
) -> Result<(), MachineError> {
    let recorded = verified.mak_thumbprint.as_deref().and_then(|accepted| {
        let created_at = verified.response.issued_at.as_ref().to_string();
        let document = new_attestation(
            verified.enrollment_id(),
            &prepared.name,
            prepared.created.provider,
            accepted,
            &created_at,
        )
        .and_then(|document| document_bytes(&document))?;
        env.write_document(MACHINE_ATTESTATION_FILE, &document).ok()
    });
    if recorded.is_some() {
        return Ok(());
    }
    discard_mak(env, prepared);
    tracing::warn!(
        event = "machine_attestation",
        outcome = "incomplete",
        "the accepted machine attestation key could not be recorded and was deleted"
    );
    Err(MachineError::AttestationIncomplete)
}

pub(in crate::enrollment) struct PreviousMachine {
    console: AdminConsole,
    device: DeviceKey,
}

pub(in crate::enrollment) fn previous_machine_enrolment(
    env: &dyn MachineEnv,
) -> Option<PreviousMachine> {
    let bytes = env.read_document(MACHINE_RECORD_FILE).ok().flatten()?;
    let record = serde_json::from_slice::<EnrollmentRecordV2>(&bytes).ok()?;
    let console = AdminConsole::parse(record.console_url.as_ref()).ok()?;
    let device = env
        .load_device_key(&console)
        .filter(|device| device.enrollment_id == record.enrollment_id.as_ref())?;
    Some(PreviousMachine { console, device })
}

pub(in crate::enrollment) async fn retire_previous(
    env: &dyn MachineEnv,
    http: &reqwest::Client,
    previous: PreviousMachine,
    current: &AdminConsole,
) {
    let console_notified = notify_unenroll(
        http,
        previous.console.url(),
        &previous.device.key,
        &previous.device.enrollment_id,
    )
    .await
    .is_ok();
    let other_console = previous.console.url() != current.url();
    if other_console {
        env.forget_device_key(&previous.console);
    }
    tracing::info!(
        event = "enrollment",
        outcome = "replaced_previous_enrollment",
        scope = "machine",
        other_console,
        console_notified,
        "the previous machine enrolment was replaced and its admin console was told"
    );
}

fn write_record(
    env: &dyn MachineEnv,
    target: &Target,
    verified: &VerifiedEnrollment,
    device: &DeviceSigningKey,
) -> Result<(), MachineError> {
    let bytes = machine_record_bytes(verified).ok_or(MachineError::Unverified)?;
    env.write_document(MACHINE_RECORD_FILE, &bytes)
        .map_err(|_| MachineError::MachineTrust)?;
    if env
        .save_device_key(&target.console, verified.enrollment_id(), device)
        .is_err()
    {
        tracing::warn!(
            event = "enrollment",
            outcome = "device_key_unstored",
            scope = "machine",
            "the machine device key could not be stored; unenrolment will not notify the console"
        );
    }
    Ok(())
}

pub(in crate::enrollment) async fn enroll_machine(
    env: &dyn MachineEnv,
    token_path: &Path,
    options: EnrollOptions,
) -> Result<Value, MachineError> {
    if !env.elevated() {
        return Err(MachineError::NotElevated);
    }
    let target = machine_target(env)?;
    let previous = previous_machine_enrolment(env);
    let existing = env.record(&target.console);
    if let MachineRecord::Verified(record) = &existing
        && record.deployment_id == target.expected_deployment
    {
        let _ = env.take_token(token_path);
        return Ok(status_of(Some(&target.console), Some(record)));
    }
    if existing == MachineRecord::Rejected {
        let _ = env.take_token(token_path);
        return Err(MachineError::MachineTrust);
    }
    let mak = prepare_mak(env, &target, options)?;
    let discard = |error: MachineError| {
        if let Some(prepared) = mak.as_ref() {
            discard_mak(env, prepared);
        }
        error
    };
    let taken = env
        .take_token(token_path)
        .map_err(|_| discard(MachineError::TokenFile))?;
    let token = super::machine::parse_token_file(taken.bytes())
        .ok_or_else(|| discard(MachineError::TokenFile))?;
    drop(taken);
    let device = DeviceSigningKey::generate().ok_or_else(|| discard(MachineError::Unavailable))?;
    let http = http_client().ok_or_else(|| discard(MachineError::Unavailable))?;
    let attempt = EnrollAttempt {
        console_url: target.console.url(),
        token: &token,
        device: &device,
        pinned_keys: &target.pinned_keys,
        expected_deployment: Some(&target.expected_deployment),
        reported: reported_device(),
    };
    let (verified, attestation) = redeem(env, &http, &attempt, mak.as_ref()).await?;
    let accepted_mak = mak
        .as_ref()
        .filter(|_| matches!(attestation, Attestation::Tpm | Attestation::Software));
    write_record(env, &target, &verified, &device).map_err(|error| match accepted_mak {
        Some(prepared) => {
            discard_mak(env, prepared);
            error
        }
        None => error,
    })?;
    let recorded = accepted_mak.map_or(Ok(()), |prepared| {
        write_attestation(env, &verified, prepared)
    });
    write_user_keys(env, &verified)?;
    recorded?;
    if let Some(previous) =
        previous.filter(|previous| previous.device.enrollment_id != verified.enrollment_id())
    {
        retire_previous(env, &http, previous, &target.console).await;
    }
    tracing::info!(
        event = "enrollment",
        outcome = "enrolled",
        scope = "machine",
        attestation = attestation.as_str(),
        "this machine was enrolled to its policy deployment"
    );
    match env.record(&target.console) {
        MachineRecord::Verified(record) => Ok(with_field(
            status_of(Some(&target.console), Some(&record)),
            "attestation",
            attestation.as_str(),
        )),
        MachineRecord::Absent | MachineRecord::Rejected => Err(MachineError::MachineTrust),
    }
}
