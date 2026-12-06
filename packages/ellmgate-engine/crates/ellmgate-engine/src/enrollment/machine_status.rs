use super::console::AdminConsole;
use super::machine::MachineEnv;
use super::machine_docs::{
    MACHINE_ATTESTATION_FILE, MACHINE_ATTESTATION_PENDING_FILE, MACHINE_USER_KEYS_FILE,
    parse_attestation, parse_user_keys,
};
use super::record::VerifiedRecord;
use super::schema::status::{
    MachineAttestationStatus, MachineDeviceKeyState, MachineStatus, MachineUserKeysState,
};
use super::schema::user_key::MachineAttestationDocument;

fn attestation_document(
    env: &dyn MachineEnv,
    file: &str,
    enrollment_id: &str,
) -> Option<MachineAttestationDocument> {
    let bytes = env.read_document(file).ok()??;
    parse_attestation(&bytes, enrollment_id)
}

fn opens_with_recorded_thumbprint(
    env: &dyn MachineEnv,
    document: &MachineAttestationDocument,
) -> bool {
    env.mak()
        .public(&document.key_name, document.provider)
        .is_ok_and(|public| public.thumbprint() == document.mak_thumbprint.as_ref())
}

fn attestation(env: &dyn MachineEnv, enrollment_id: Option<&str>) -> MachineAttestationStatus {
    if !env.mak().supported() {
        return MachineAttestationStatus::unsupported();
    }
    let Some(enrollment_id) = enrollment_id else {
        return MachineAttestationStatus::none();
    };
    if let Some(pending) =
        attestation_document(env, MACHINE_ATTESTATION_PENDING_FILE, enrollment_id)
    {
        return MachineAttestationStatus::pending(pending.provider.protection());
    }
    match attestation_document(env, MACHINE_ATTESTATION_FILE, enrollment_id) {
        Some(document) if opens_with_recorded_thumbprint(env, &document) => {
            MachineAttestationStatus::registered(document.provider.protection())
        }
        Some(_) | None => MachineAttestationStatus::none(),
    }
}

fn device_key(
    env: &dyn MachineEnv,
    console: Option<&AdminConsole>,
    enrollment_id: Option<&str>,
) -> MachineDeviceKeyState {
    let (Some(console), Some(enrollment_id)) = (console, enrollment_id) else {
        return MachineDeviceKeyState::Absent;
    };
    if !env.elevated() {
        return MachineDeviceKeyState::Unavailable;
    }
    match env.machine_device_key(console) {
        Err(()) => MachineDeviceKeyState::Unavailable,
        Ok(Some(device)) if device.enrollment_id == enrollment_id => MachineDeviceKeyState::Present,
        Ok(Some(_) | None) => MachineDeviceKeyState::Absent,
    }
}

fn user_keys(env: &dyn MachineEnv, enrollment_id: Option<&str>) -> MachineUserKeysState {
    let present = enrollment_id.is_some_and(|enrollment_id| {
        env.read_document(MACHINE_USER_KEYS_FILE)
            .ok()
            .flatten()
            .and_then(|bytes| parse_user_keys(&bytes, enrollment_id))
            .is_some()
    });
    if present {
        MachineUserKeysState::Present
    } else {
        MachineUserKeysState::Absent
    }
}

pub(in crate::enrollment) fn machine_overview(
    env: &dyn MachineEnv,
    console: Option<&AdminConsole>,
    record: Option<&VerifiedRecord>,
) -> MachineStatus {
    let enrollment_id = record.map(|record| record.enrollment_id.as_str());
    MachineStatus {
        device_key: device_key(env, console, enrollment_id),
        attestation: attestation(env, enrollment_id),
        user_keys: user_keys(env, enrollment_id),
    }
}

#[cfg(test)]
#[path = "machine_status_tests.rs"]
mod tests;
