use gateway_core::device_refusal::{DeviceRefusal, DeviceRefusalReason};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    Verified,
    Absent,
    ExemptClient,
    NotApplicable,
    Unverifiable,
    HtuMismatchAdmitted,
    UnknownSignerAdmitted,
    RefusedInvalid,
    RefusedRevoked,
    RefusedRequired,
    RefusedUnavailable,
    WouldRefuse,
}

impl Outcome {
    pub const ALL: [Self; 12] = [
        Self::Verified,
        Self::Absent,
        Self::ExemptClient,
        Self::NotApplicable,
        Self::Unverifiable,
        Self::HtuMismatchAdmitted,
        Self::UnknownSignerAdmitted,
        Self::RefusedInvalid,
        Self::RefusedRevoked,
        Self::RefusedRequired,
        Self::RefusedUnavailable,
        Self::WouldRefuse,
    ];

    #[must_use]
    pub const fn label(self) -> &'static str {
        match self {
            Self::Verified => "verified",
            Self::Absent => "absent",
            Self::ExemptClient => "exempt_client",
            Self::NotApplicable => "not_applicable",
            Self::Unverifiable => "unverifiable",
            Self::HtuMismatchAdmitted => "htu_mismatch_admitted",
            Self::UnknownSignerAdmitted => "unknown_signer_admitted",
            Self::RefusedInvalid => "refused_invalid",
            Self::RefusedRevoked => "refused_revoked",
            Self::RefusedRequired => "refused_required",
            Self::RefusedUnavailable => "refused_unavailable",
            Self::WouldRefuse => "would_refuse",
        }
    }

    #[must_use]
    pub const fn index(self) -> usize {
        self as usize
    }

    #[must_use]
    pub const fn for_refusal(refusal: DeviceRefusal) -> Self {
        match refusal {
            DeviceRefusal::AssertionInvalid => Self::RefusedInvalid,
            DeviceRefusal::Revoked => Self::RefusedRevoked,
            DeviceRefusal::EnrolledDeviceRequired => Self::RefusedRequired,
            DeviceRefusal::CheckUnavailable => Self::RefusedUnavailable,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DeviceIds {
    pub enrollment_id: uuid::Uuid,
    pub user_key_id: uuid::Uuid,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Verdict {
    pub outcome: Outcome,
    pub refusal: Option<DeviceRefusal>,
    pub reason: Option<DeviceRefusalReason>,
    pub device: Option<DeviceIds>,
}

impl Verdict {
    #[must_use]
    pub const fn admit(outcome: Outcome, device: Option<DeviceIds>) -> Self {
        Self {
            outcome,
            refusal: None,
            reason: None,
            device,
        }
    }

    #[must_use]
    pub const fn would_refuse(reason: DeviceRefusalReason, device: Option<DeviceIds>) -> Self {
        Self {
            outcome: Outcome::WouldRefuse,
            refusal: None,
            reason: Some(reason),
            device,
        }
    }

    #[must_use]
    pub const fn refuse(
        refusal: DeviceRefusal,
        reason: Option<DeviceRefusalReason>,
        device: Option<DeviceIds>,
    ) -> Self {
        Self {
            outcome: Outcome::for_refusal(refusal),
            refusal: Some(refusal),
            reason,
            device,
        }
    }
}
