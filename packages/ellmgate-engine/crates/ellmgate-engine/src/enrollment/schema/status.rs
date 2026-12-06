use serde::{Deserialize, Serialize};

use super::user_key::MakProtection;

use super::wire::{
    CanonicalConsoleUrl, ConsoleHost, DeploymentFingerprint, EnrollmentSource, Kid,
    Rfc3339Timestamp, Uuid, WireError, present,
};

const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(in crate::enrollment) enum UserKeyState {
    None,
    Active,
    Blocked,
    CapReached,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(in crate::enrollment) enum UserKeyBinding {
    MachineAttested,
    Asserted,
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(in crate::enrollment) struct RawUserKeyStatus {
    pub(in crate::enrollment) state: UserKeyState,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub(in crate::enrollment) binding: Option<UserKeyBinding>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub(in crate::enrollment) attested_age_seconds: Option<u64>,
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(try_from = "RawUserKeyStatus", into = "RawUserKeyStatus")]
pub(in crate::enrollment) struct UserKeyStatus(RawUserKeyStatus);

impl TryFrom<RawUserKeyStatus> for UserKeyStatus {
    type Error = WireError;

    fn try_from(raw: RawUserKeyStatus) -> Result<Self, Self::Error> {
        let binding_fits = (raw.state == UserKeyState::Active) == raw.binding.is_some();
        let age_fits = raw.attested_age_seconds.is_none_or(|age| {
            raw.binding == Some(UserKeyBinding::MachineAttested) && age <= MAX_SAFE_INTEGER
        });
        if binding_fits && age_fits {
            Ok(Self(raw))
        } else {
            Err(WireError::from_static(
                "a user key binding is reported exactly for an active key, and an attestation age only for a machine-attested key",
            ))
        }
    }
}

impl From<UserKeyStatus> for RawUserKeyStatus {
    fn from(status: UserKeyStatus) -> Self {
        status.0
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(in crate::enrollment) enum MachineDeviceKeyState {
    Present,
    Absent,
    Unavailable,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(in crate::enrollment) enum MachineAttestationState {
    None,
    Registered,
    Pending,
    Unsupported,
}

impl MachineAttestationState {
    fn names_a_key(self) -> bool {
        matches!(self, Self::Registered | Self::Pending)
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(in crate::enrollment) enum MachineUserKeysState {
    Present,
    Absent,
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(in crate::enrollment) struct RawMachineAttestationStatus {
    pub(in crate::enrollment) state: MachineAttestationState,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub(in crate::enrollment) protection: Option<MakProtection>,
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(
    try_from = "RawMachineAttestationStatus",
    into = "RawMachineAttestationStatus"
)]
pub(in crate::enrollment) struct MachineAttestationStatus(RawMachineAttestationStatus);

impl MachineAttestationStatus {
    pub(in crate::enrollment) fn none() -> Self {
        Self::bare(MachineAttestationState::None)
    }

    pub(in crate::enrollment) fn unsupported() -> Self {
        Self::bare(MachineAttestationState::Unsupported)
    }

    pub(in crate::enrollment) fn registered(protection: MakProtection) -> Self {
        Self::keyed(MachineAttestationState::Registered, protection)
    }

    pub(in crate::enrollment) fn pending(protection: MakProtection) -> Self {
        Self::keyed(MachineAttestationState::Pending, protection)
    }

    fn bare(state: MachineAttestationState) -> Self {
        Self(RawMachineAttestationStatus {
            state,
            protection: None,
        })
    }

    fn keyed(state: MachineAttestationState, protection: MakProtection) -> Self {
        Self(RawMachineAttestationStatus {
            state,
            protection: Some(protection),
        })
    }
}

impl TryFrom<RawMachineAttestationStatus> for MachineAttestationStatus {
    type Error = WireError;

    fn try_from(raw: RawMachineAttestationStatus) -> Result<Self, Self::Error> {
        if raw.state.names_a_key() == raw.protection.is_some() {
            Ok(Self(raw))
        } else {
            Err(WireError::from_static(
                "a machine attestation protection is reported exactly for a registered or pending key",
            ))
        }
    }
}

impl From<MachineAttestationStatus> for RawMachineAttestationStatus {
    fn from(status: MachineAttestationStatus) -> Self {
        status.0
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(in crate::enrollment) struct MachineStatus {
    pub(in crate::enrollment) device_key: MachineDeviceKeyState,
    pub(in crate::enrollment) attestation: MachineAttestationStatus,
    pub(in crate::enrollment) user_keys: MachineUserKeysState,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(in crate::enrollment) enum EnrollmentState {
    Unenrolled,
    Enrolled,
    Mismatch,
    Revoked,
    Pending,
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(in crate::enrollment) struct EnrollmentStatus {
    pub(in crate::enrollment) state: EnrollmentState,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub(in crate::enrollment) console_host: Option<ConsoleHost>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub(in crate::enrollment) console_url: Option<CanonicalConsoleUrl>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub(in crate::enrollment) deployment_fingerprint: Option<DeploymentFingerprint>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub(in crate::enrollment) enrollment_id: Option<Uuid>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub(in crate::enrollment) enrolled_at: Option<Rfc3339Timestamp>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub(in crate::enrollment) source: Option<EnrollmentSource>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub(in crate::enrollment) kid: Option<Kid>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub(in crate::enrollment) recovery_kid: Option<Kid>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub(in crate::enrollment) user_key: Option<UserKeyStatus>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub(in crate::enrollment) machine: Option<MachineStatus>,
}
