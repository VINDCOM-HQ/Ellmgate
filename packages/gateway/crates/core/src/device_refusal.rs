use axum::http::StatusCode;
use serde::Serialize;

pub const DEVICE_ASSERTION_INVALID_CODE: &str = "device_assertion_invalid";
pub const DEVICE_REVOKED_CODE: &str = "device_revoked";
pub const ENROLLED_DEVICE_REQUIRED_CODE: &str = "enrolled_device_required";
pub const DEVICE_CHECK_UNAVAILABLE_CODE: &str = "device_check_unavailable";

pub const ENROLLED_DEVICE_REQUIRED_MESSAGE: &str =
    "This organisation requires an enrolled device. Ask IT to enrol this device.";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DeviceRefusal {
    AssertionInvalid,
    Revoked,
    EnrolledDeviceRequired,
    CheckUnavailable,
}

impl DeviceRefusal {
    #[must_use]
    pub const fn status(self) -> StatusCode {
        match self {
            Self::AssertionInvalid => StatusCode::UNAUTHORIZED,
            Self::Revoked | Self::EnrolledDeviceRequired => StatusCode::FORBIDDEN,
            Self::CheckUnavailable => StatusCode::SERVICE_UNAVAILABLE,
        }
    }

    #[must_use]
    pub const fn code(self) -> &'static str {
        match self {
            Self::AssertionInvalid => DEVICE_ASSERTION_INVALID_CODE,
            Self::Revoked => DEVICE_REVOKED_CODE,
            Self::EnrolledDeviceRequired => ENROLLED_DEVICE_REQUIRED_CODE,
            Self::CheckUnavailable => DEVICE_CHECK_UNAVAILABLE_CODE,
        }
    }

    #[must_use]
    pub const fn message(self) -> &'static str {
        match self {
            Self::AssertionInvalid => "The gateway could not verify this device. Try again.",
            Self::Revoked => "Access from this device was removed.",
            Self::EnrolledDeviceRequired => ENROLLED_DEVICE_REQUIRED_MESSAGE,
            Self::CheckUnavailable => {
                "The device check is temporarily unavailable. Try again shortly."
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DeviceRefusalReason {
    Malformed,
    StaleTimestamp,
    CertInvalid,
    CertExpired,
    WrongSubject,
    BadSignature,
    HtuMismatch,
    UnknownSigner,
    Replayed,
    Revoked,
    NoDevice,
    Asserted,
    AttestationStale,
}

impl DeviceRefusalReason {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Malformed => "malformed",
            Self::StaleTimestamp => "stale_timestamp",
            Self::CertInvalid => "cert_invalid",
            Self::CertExpired => "cert_expired",
            Self::WrongSubject => "wrong_subject",
            Self::BadSignature => "bad_signature",
            Self::HtuMismatch => "htu_mismatch",
            Self::UnknownSigner => "unknown_signer",
            Self::Replayed => "replayed",
            Self::Revoked => "revoked",
            Self::NoDevice => "no_device",
            Self::Asserted => "asserted",
            Self::AttestationStale => "attestation_stale",
        }
    }
}

pub const WOULD_REFUSE_REASONS: [DeviceRefusalReason; 5] = [
    DeviceRefusalReason::NoDevice,
    DeviceRefusalReason::Asserted,
    DeviceRefusalReason::AttestationStale,
    DeviceRefusalReason::UnknownSigner,
    DeviceRefusalReason::HtuMismatch,
];

impl DeviceRefusalReason {
    #[must_use]
    pub const fn can_be_would_refuse(self) -> bool {
        match self {
            Self::NoDevice
            | Self::Asserted
            | Self::AttestationStale
            | Self::UnknownSigner
            | Self::HtuMismatch => true,
            Self::Malformed
            | Self::StaleTimestamp
            | Self::CertInvalid
            | Self::CertExpired
            | Self::WrongSubject
            | Self::BadSignature
            | Self::Replayed
            | Self::Revoked => false,
        }
    }
}

pub const MAX_REFUSAL_EVENT_COUNT: u32 = 1_000_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DeviceRefusalOutcome {
    Refused,
    WouldRefuse,
}

impl DeviceRefusalOutcome {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Refused => "refused",
            Self::WouldRefuse => "would_refuse",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DeviceClientIssuer {
    Local,
    Enterprise,
}

impl DeviceClientIssuer {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Local => "local",
            Self::Enterprise => "enterprise",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceRefusalClient {
    pub issuer: DeviceClientIssuer,
    pub client_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceRefusalEvent {
    pub user_id: uuid::Uuid,
    pub reason: DeviceRefusalReason,
    pub enrollment_id: Option<uuid::Uuid>,
    pub user_key_id: Option<uuid::Uuid>,
    pub occurred_at: String,
    pub outcome: DeviceRefusalOutcome,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub client: Option<DeviceRefusalClient>,
    pub count: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_occurred_at: Option<String>,
}

#[cfg(test)]
#[path = "device_refusal_error_tests.rs"]
mod tests;
