use std::path::Path;

use ellmgate_local_storage::machine_trust::{TakenToken, TokenFileError};
use serde_json::Value;

use super::acl::MACHINE_RECORD_FILE;
use super::client::{EnrollError, http_client, notify_unenroll};
use super::console::AdminConsole;
use super::local_state::{DeviceKey, KeyScope};
use super::machine_docs::{
    MACHINE_ATTESTATION_FILE, MACHINE_ATTESTATION_PENDING_FILE, MACHINE_USER_KEYS_FILE,
    parse_attestation,
};
use super::machine_status::machine_overview;
use super::mak_keys::{MakProvider, SystemMakProvider};
use super::policy::MachinePolicy;
use super::protocol::{DeviceSigningKey, EnrollmentToken, parse_token};
use super::record::{MachineRecord, RecordSource, VerifiedRecord};
use super::report::{StatusInputs, build_status, to_value};
use super::schema::record::EnrollmentRecordV2;
use super::schema::status::EnrollmentStatus;

pub(crate) const MAX_TOKEN_FILE_BYTES: u64 = 4096;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum MachineError {
    NoPolicy,
    MissingExpectedDeployment,
    MissingPinnedKeys,
    TokenFile,
    Refused,
    Unverified,
    MakRequired,
    MakAlreadyRegistered,
    Unavailable,
    Mismatch,
    MachineTrust,
    RemoveFailed,
    AttestUnsupported,
    TpmRequired,
    NoDeviceKey,
    NotEnrolled,
    AttestationIncomplete,
    AttestationPending,
    NotElevated,
}

impl MachineError {
    pub(crate) fn exit_code(self) -> i32 {
        match self {
            Self::NoPolicy | Self::MissingExpectedDeployment | Self::MissingPinnedKeys => 3,
            Self::TokenFile => 4,
            Self::Refused | Self::Unverified | Self::MakRequired | Self::MakAlreadyRegistered => 5,
            Self::Unavailable => 6,
            Self::Mismatch => 7,
            Self::MachineTrust => 8,
            Self::RemoveFailed => 9,
            Self::AttestUnsupported => 10,
            Self::TpmRequired => 11,
            Self::NoDeviceKey | Self::NotEnrolled => 12,
            Self::AttestationIncomplete => 13,
            Self::AttestationPending => 14,
            Self::NotElevated => 77,
        }
    }

    pub(crate) fn message(self) -> &'static str {
        match self {
            Self::NoPolicy => "No usable machine enrolment policy was found.",
            Self::MissingPinnedKeys => {
                "Machine policy must set PinnedKeys (the configuration-signing key shown on the admin console Downloads page) before a machine can be enrolled."
            }
            Self::MissingExpectedDeployment => {
                "Machine policy must set ExpectedDeploymentId before a machine can be enrolled."
            }
            Self::TokenFile => {
                "The token file was rejected (type, ownership, permissions, size or format)."
            }
            Self::Refused => "The admin console refused the enrolment token.",
            Self::Unverified => "The admin console response could not be verified.",
            Self::MakRequired => {
                "A machine attestation key was required but this console or machine cannot register one."
            }
            Self::MakAlreadyRegistered => {
                "The admin console already holds another machine attestation key for this enrolment; run again with --replace."
            }
            Self::Unavailable => {
                "The admin console could not be reached or is busy; retry with a new token file."
            }
            Self::Mismatch => {
                "The admin console does not match the deployment or pinned keys in machine policy."
            }
            Self::MachineTrust => {
                "The machine directory, record or attestation key failed the machine-trust checks."
            }
            Self::RemoveFailed => {
                "The machine enrolment record or attestation key could not be removed."
            }
            Self::AttestUnsupported => "Machine attestation is not supported on this platform.",
            Self::TpmRequired => "A TPM was required (--require-tpm) but is not usable.",
            Self::NoDeviceKey => {
                "This machine enrolment predates device keys; enrol the machine again to attest it."
            }
            Self::NotEnrolled => "This machine is not enrolled; enrol it first.",
            Self::AttestationPending => {
                "The admin console's answer to the machine attestation key registration was lost; the key is kept and the next enrollment attest --machine finishes the registration."
            }
            Self::AttestationIncomplete => {
                "The admin console accepted the machine attestation key but it could not be recorded on this machine, so it was deleted; run enrollment attest --machine --replace."
            }
            Self::NotElevated => {
                "Machine enrolment needs SYSTEM, root or an elevated administrator."
            }
        }
    }

    pub(in crate::enrollment) fn from_enroll(error: EnrollError) -> Self {
        match error {
            EnrollError::Refused => Self::Refused,
            EnrollError::Unavailable { .. } | EnrollError::Internal => Self::Unavailable,
            EnrollError::Verification(failure) if failure.is_policy_mismatch() => Self::Mismatch,
            EnrollError::Verification(_) => Self::Unverified,
            EnrollError::InsecureConsole => Self::NoPolicy,
        }
    }
}

pub(in crate::enrollment) trait MachineEnv: Send + Sync {
    fn elevated(&self) -> bool;
    fn policy(&self) -> Option<MachinePolicy>;
    fn record(&self, console: &AdminConsole) -> MachineRecord;
    fn read_document(&self, file: &str) -> Result<Option<Vec<u8>>, ()>;
    fn write_document(&self, file: &str, bytes: &[u8]) -> anyhow::Result<()>;
    fn remove_document(&self, file: &str) -> anyhow::Result<bool>;
    fn take_token(&self, path: &Path) -> Result<TakenToken, TokenFileError>;
    fn save_device_key(
        &self,
        console: &AdminConsole,
        enrollment_id: &str,
        key: &DeviceSigningKey,
    ) -> anyhow::Result<()>;
    fn load_device_key(&self, console: &AdminConsole) -> Option<DeviceKey>;
    fn machine_device_key(&self, console: &AdminConsole) -> Result<Option<DeviceKey>, ()> {
        Ok(self.load_device_key(console))
    }
    fn forget_device_key(&self, console: &AdminConsole);
    fn mak(&self) -> &dyn MakProvider;
}

pub(in crate::enrollment) struct SystemEnv;

pub(in crate::enrollment) fn now_seconds() -> u64 {
    crate::clock::now_ms() / 1000
}

fn machine_path(file: &str) -> anyhow::Result<std::path::PathBuf> {
    if super::acl::ISOLATED_MACHINE {
        anyhow::bail!("an isolated test engine cannot modify machine enrolment");
    }
    super::acl::machine_path(file).map_err(|error| anyhow::anyhow!("{error}"))
}

impl MachineEnv for SystemEnv {
    fn elevated(&self) -> bool {
        !super::acl::ISOLATED_MACHINE
            && ellmgate_local_storage::machine_trust::is_elevated().unwrap_or(false)
    }

    fn policy(&self) -> Option<MachinePolicy> {
        super::policy::read_unscoped_machine_policy().ok().flatten()
    }

    fn record(&self, console: &AdminConsole) -> MachineRecord {
        super::record::load_machine_record(console, now_seconds())
    }

    fn read_document(&self, file: &str) -> Result<Option<Vec<u8>>, ()> {
        super::acl::read_machine_document(file).map_err(|_| ())
    }

    fn write_document(&self, file: &str, bytes: &[u8]) -> anyhow::Result<()> {
        ellmgate_local_storage::machine_trust::write_protected_file(&machine_path(file)?, bytes)
    }

    fn remove_document(&self, file: &str) -> anyhow::Result<bool> {
        ellmgate_local_storage::machine_trust::remove_protected_file(&machine_path(file)?)
    }

    fn take_token(&self, path: &Path) -> Result<TakenToken, TokenFileError> {
        ellmgate_local_storage::machine_trust::take_token_file(path, MAX_TOKEN_FILE_BYTES)
    }

    fn save_device_key(
        &self,
        console: &AdminConsole,
        enrollment_id: &str,
        key: &DeviceSigningKey,
    ) -> anyhow::Result<()> {
        let store = crate::config_trust::trust_store()?;
        super::local_state::save_scoped_device_key(
            &store,
            KeyScope::Machine,
            console,
            enrollment_id,
            key,
        )
    }

    fn load_device_key(&self, console: &AdminConsole) -> Option<DeviceKey> {
        let store = crate::config_trust::trust_store().ok()?;
        super::local_state::load_scoped_device_key(&store, KeyScope::Machine, console)
            .ok()
            .flatten()
    }

    fn machine_device_key(&self, console: &AdminConsole) -> Result<Option<DeviceKey>, ()> {
        let store = crate::config_trust::trust_store().map_err(|_| ())?;
        super::local_state::load_scoped_device_key(&store, KeyScope::Machine, console)
            .map_err(|_| ())
    }

    fn forget_device_key(&self, console: &AdminConsole) {
        if let Ok(store) = crate::config_trust::trust_store() {
            let _ =
                super::local_state::forget_scoped_device_key(&store, KeyScope::Machine, console);
        }
    }

    fn mak(&self) -> &dyn MakProvider {
        &SystemMakProvider
    }
}

pub(crate) fn parse_token_file(bytes: &[u8]) -> Option<EnrollmentToken> {
    let text = std::str::from_utf8(bytes).ok()?;
    let line = text
        .strip_suffix("\r\n")
        .or_else(|| text.strip_suffix('\n'))
        .unwrap_or(text);
    if line.contains(['\r', '\n']) {
        return None;
    }
    parse_token(line)
}

pub(in crate::enrollment) struct Target {
    pub(in crate::enrollment) console: AdminConsole,
    pub(in crate::enrollment) expected_deployment: String,
    pub(in crate::enrollment) pinned_keys: Vec<crate::config_signature::PublicKey>,
}

pub(in crate::enrollment) fn machine_target(env: &dyn MachineEnv) -> Result<Target, MachineError> {
    let policy = env.policy().ok_or(MachineError::NoPolicy)?;
    let console = AdminConsole::parse(&policy.console_url).map_err(|_| MachineError::NoPolicy)?;
    let expected_deployment = policy
        .expected_deployment_id
        .ok_or(MachineError::MissingExpectedDeployment)?;
    if policy.pinned_keys.is_empty() {
        return Err(MachineError::MissingPinnedKeys);
    }
    Ok(Target {
        console,
        expected_deployment,
        pinned_keys: policy.pinned_keys,
    })
}

pub(in crate::enrollment) fn status_of(
    console: Option<&AdminConsole>,
    record: Option<&VerifiedRecord>,
) -> Value {
    to_value(&build_status(&StatusInputs {
        console,
        record,
        ..StatusInputs::default()
    }))
}

pub(in crate::enrollment) fn with_field(mut status: Value, name: &str, value: &str) -> Value {
    if let Value::Object(map) = &mut status {
        map.insert(name.to_string(), Value::from(value));
    }
    status
}

fn remove_attestation(env: &dyn MachineEnv, enrollment_id: Option<&str>) -> Result<(), ()> {
    let pending = remove_attestation_file(env, MACHINE_ATTESTATION_PENDING_FILE, enrollment_id);
    remove_attestation_file(env, MACHINE_ATTESTATION_FILE, enrollment_id).and(pending)
}

fn remove_attestation_file(
    env: &dyn MachineEnv,
    file: &str,
    enrollment_id: Option<&str>,
) -> Result<(), ()> {
    let document = match env.read_document(file) {
        Ok(Some(bytes)) => enrollment_id.and_then(|id| parse_attestation(&bytes, id)),
        Ok(None) => return Ok(()),
        Err(()) => None,
    };
    if let Some(document) = document
        && env
            .mak()
            .delete(&document.key_name, document.provider)
            .is_err()
    {
        return Err(());
    }
    env.remove_document(file).map(|_| ()).map_err(|_| ())
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct MachineUnenrolled {
    pub(crate) removed: bool,
    pub(crate) console_notified: bool,
}

pub(in crate::enrollment) async fn unenroll_machine(
    env: &dyn MachineEnv,
) -> Result<MachineUnenrolled, MachineError> {
    if !env.elevated() {
        return Err(MachineError::NotElevated);
    }
    let record = match env.read_document(MACHINE_RECORD_FILE) {
        Ok(Some(bytes)) => serde_json::from_slice::<EnrollmentRecordV2>(&bytes).ok(),
        Ok(None) => {
            return Ok(MachineUnenrolled {
                removed: false,
                console_notified: true,
            });
        }
        Err(()) => None,
    };
    let console = record
        .as_ref()
        .and_then(|record| AdminConsole::parse(record.console_url.as_ref()).ok());
    let mut console_notified = false;
    if let (Some(record), Some(console)) = (record.as_ref(), console.as_ref())
        && let Some(device) = env.load_device_key(console)
        && device.enrollment_id == record.enrollment_id.as_ref()
        && let Some(http) = http_client()
    {
        console_notified =
            notify_unenroll(&http, console.url(), &device.key, &device.enrollment_id)
                .await
                .is_ok();
    }
    let removed = env
        .remove_document(MACHINE_RECORD_FILE)
        .map_err(|_| MachineError::RemoveFailed)?;
    if let Some(console) = console.as_ref() {
        env.forget_device_key(console);
    }
    let enrollment_id = record.as_ref().map(|record| record.enrollment_id.as_ref());
    let attestation_removed = remove_attestation(env, enrollment_id);
    let user_keys_removed = env.remove_document(MACHINE_USER_KEYS_FILE);
    tracing::info!(
        event = "enrollment",
        outcome = "unenrolled",
        scope = "machine",
        console_notified,
        "the machine enrolment record was removed"
    );
    if attestation_removed.is_err() || user_keys_removed.is_err() {
        tracing::warn!(
            event = "enrollment",
            outcome = "attestation_kept",
            scope = "machine",
            "the machine attestation key or its documents could not be removed"
        );
        return Err(MachineError::RemoveFailed);
    }
    Ok(MachineUnenrolled {
        removed,
        console_notified,
    })
}

fn machine_report(env: &dyn MachineEnv) -> EnrollmentStatus {
    let console = env
        .policy()
        .and_then(|policy| AdminConsole::parse(&policy.console_url).ok())
        .or_else(|| {
            env.read_document(MACHINE_RECORD_FILE)
                .ok()
                .flatten()
                .and_then(|bytes| serde_json::from_slice::<EnrollmentRecordV2>(&bytes).ok())
                .and_then(|record| AdminConsole::parse(record.console_url.as_ref()).ok())
        });
    let record = console.as_ref().and_then(|console| {
        env.record(console)
            .verified()
            .filter(|record| record.source == RecordSource::Machine)
    });
    let mut status = build_status(&StatusInputs {
        console: console.as_ref(),
        record: record.as_ref(),
        ..StatusInputs::default()
    });
    status.machine = Some(machine_overview(env, console.as_ref(), record.as_ref()));
    status
}

pub(in crate::enrollment) fn machine_status(env: &dyn MachineEnv) -> Value {
    to_value(&machine_report(env))
}

pub(in crate::enrollment) fn machine_enrollment(
    env: &dyn MachineEnv,
) -> ellmgate_engine_api::enrollment::EnrollmentStatus {
    super::api_status::api_status(machine_report(env))
}

#[cfg(test)]
#[path = "machine_tests.rs"]
pub(in crate::enrollment) mod tests;
