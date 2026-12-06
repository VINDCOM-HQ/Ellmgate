use serde::{Deserialize, Serialize};

use super::protocol::{RevokedCode, RevokedStatus, Version1};
use super::user_key::{Ed25519PublicKey, Thumbprint, Version2, nullable};
use super::wire::{Rfc3339Timestamp, Uuid, WireError};

#[cfg(any(test, feature = "testing"))]
const MAX_DEVICE_IDS: usize = 64;
#[cfg(any(test, feature = "testing"))]
const MAX_FEED_PAGE: usize = 1000;
#[cfg(any(test, feature = "testing"))]
const MAX_CURSOR_LEN: usize = 256;
#[cfg(any(test, feature = "testing"))]
const MAX_POLL_INTERVAL_SECONDS: u64 = 60;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(in crate::enrollment) enum Scope {
    Machine,
    UserKey,
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(try_from = "RevokedStatus", into = "RevokedStatus")]
pub(in crate::enrollment) struct NamedRevokedStatus(RevokedStatus);

impl TryFrom<RevokedStatus> for NamedRevokedStatus {
    type Error = WireError;

    fn try_from(status: RevokedStatus) -> Result<Self, Self::Error> {
        if status.enrollment_id().is_some() {
            Ok(Self(status))
        } else {
            Err(WireError::from_static(
                "a version 2 revocation notice names the revoked machine enrolment",
            ))
        }
    }
}

impl From<NamedRevokedStatus> for RevokedStatus {
    fn from(status: NamedRevokedStatus) -> Self {
        status.0
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(in crate::enrollment) struct RevocationNoticeV2 {
    v: Version2,
    code: RevokedCode,
    scope: Scope,
    enrollment: NamedRevokedStatus,
    user_key_id: Uuid,
    reregister: bool,
    revoked_at: Rfc3339Timestamp,
}

impl RevocationNoticeV2 {
    pub(in crate::enrollment) fn enrollment_id(&self) -> Option<&str> {
        self.enrollment.0.enrollment_id()
    }

    pub(in crate::enrollment) fn user_key_id(&self) -> &str {
        self.user_key_id.as_ref()
    }

    pub(in crate::enrollment) fn is_user_key_scope(&self) -> bool {
        self.scope == Scope::UserKey
    }

    pub(in crate::enrollment) fn reregister(&self) -> bool {
        self.reregister
    }

    pub(in crate::enrollment) fn revoked_at(&self) -> &Rfc3339Timestamp {
        &self.revoked_at
    }
}

#[cfg(any(test, feature = "testing"))]
#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(try_from = "Vec<Uuid>", into = "Vec<Uuid>")]
pub(in crate::enrollment) struct DeviceIds(Vec<Uuid>);

#[cfg(any(test, feature = "testing"))]
impl TryFrom<Vec<Uuid>> for DeviceIds {
    type Error = WireError;

    fn try_from(ids: Vec<Uuid>) -> Result<Self, Self::Error> {
        if ids.len() <= MAX_DEVICE_IDS {
            Ok(Self(ids))
        } else {
            Err(WireError::from_static("at most 64 device ids per entry"))
        }
    }
}

#[cfg(any(test, feature = "testing"))]
impl From<DeviceIds> for Vec<Uuid> {
    fn from(ids: DeviceIds) -> Self {
        ids.0
    }
}

#[cfg(any(test, feature = "testing"))]
#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(tag = "kind", deny_unknown_fields)]
pub(in crate::enrollment) enum RevocationEntryV2 {
    #[serde(rename = "enrollment", rename_all = "camelCase")]
    Enrollment {
        enrollment_id: Uuid,
        device_key_thumbprint: Thumbprint,
        #[serde(deserialize_with = "nullable")]
        mak_thumbprint: Option<Thumbprint>,
        device_ids: DeviceIds,
        revoked_at: Rfc3339Timestamp,
    },
    #[serde(rename = "user_key", rename_all = "camelCase")]
    UserKey {
        enrollment_id: Uuid,
        user_key_id: Uuid,
        user_key_thumbprint: Thumbprint,
        revoked_at: Rfc3339Timestamp,
    },
}

#[cfg(any(test, feature = "testing"))]
#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(try_from = "Vec<RevocationEntryV2>", into = "Vec<RevocationEntryV2>")]
pub(in crate::enrollment) struct FeedPage(Vec<RevocationEntryV2>);

#[cfg(any(test, feature = "testing"))]
impl TryFrom<Vec<RevocationEntryV2>> for FeedPage {
    type Error = WireError;

    fn try_from(entries: Vec<RevocationEntryV2>) -> Result<Self, Self::Error> {
        if entries.len() <= MAX_FEED_PAGE {
            Ok(Self(entries))
        } else {
            Err(WireError::from_static(
                "a feed page holds at most 1000 entries",
            ))
        }
    }
}

#[cfg(any(test, feature = "testing"))]
impl From<FeedPage> for Vec<RevocationEntryV2> {
    fn from(page: FeedPage) -> Self {
        page.0
    }
}

#[cfg(any(test, feature = "testing"))]
#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(try_from = "String", into = "String")]
pub(in crate::enrollment) struct FeedCursor(String);

#[cfg(any(test, feature = "testing"))]
impl TryFrom<String> for FeedCursor {
    type Error = WireError;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        let valid = !value.is_empty()
            && value.len() <= MAX_CURSOR_LEN
            && value
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_');
        if valid {
            Ok(Self(value))
        } else {
            Err(WireError::from_static("expected a base64url feed cursor"))
        }
    }
}

#[cfg(any(test, feature = "testing"))]
impl From<FeedCursor> for String {
    fn from(value: FeedCursor) -> Self {
        value.0
    }
}

#[cfg(any(test, feature = "testing"))]
#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(try_from = "u64", into = "u64")]
pub(in crate::enrollment) struct PollInterval(u64);

#[cfg(any(test, feature = "testing"))]
impl TryFrom<u64> for PollInterval {
    type Error = WireError;

    fn try_from(value: u64) -> Result<Self, Self::Error> {
        if (1..=MAX_POLL_INTERVAL_SECONDS).contains(&value) {
            Ok(Self(value))
        } else {
            Err(WireError::from_static(
                "poll interval must be 1 to 60 seconds",
            ))
        }
    }
}

#[cfg(any(test, feature = "testing"))]
impl From<PollInterval> for u64 {
    fn from(value: PollInterval) -> Self {
        value.0
    }
}

#[cfg(test)]
#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(in crate::enrollment) struct RevocationFeedV2 {
    v: Version2,
    revocations: FeedPage,
    #[serde(deserialize_with = "nullable")]
    next_cursor: Option<FeedCursor>,
    poll_interval_seconds: PollInterval,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(in crate::enrollment) enum CertBinding {
    MachineAttested,
    Asserted,
    UserEnrollment,
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(in crate::enrollment) struct RawDeviceCert {
    v: Version1,
    user_key_id: Uuid,
    user_key_pub: Ed25519PublicKey,
    user_key_thumbprint: Thumbprint,
    enrollment_id: Uuid,
    device_key_thumbprint: Thumbprint,
    binding: CertBinding,
    #[serde(deserialize_with = "nullable")]
    attested_at: Option<Rfc3339Timestamp>,
    not_after: Rfc3339Timestamp,
}

impl RawDeviceCert {
    fn binding_consistent(&self) -> bool {
        match self.binding {
            CertBinding::MachineAttested => self.attested_at.is_some(),
            CertBinding::Asserted => self.attested_at.is_none(),
            CertBinding::UserEnrollment => {
                self.attested_at.is_none()
                    && self.user_key_id.as_ref() == self.enrollment_id.as_ref()
                    && self.user_key_thumbprint.as_ref() == self.device_key_thumbprint.as_ref()
            }
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(try_from = "RawDeviceCert", into = "RawDeviceCert")]
pub(in crate::enrollment) struct DeviceCert(RawDeviceCert);

impl TryFrom<RawDeviceCert> for DeviceCert {
    type Error = WireError;

    fn try_from(raw: RawDeviceCert) -> Result<Self, Self::Error> {
        if raw.binding_consistent() {
            Ok(Self(raw))
        } else {
            Err(WireError::from_static(
                "the certificate binding does not match its attestation and key fields",
            ))
        }
    }
}

impl From<DeviceCert> for RawDeviceCert {
    fn from(cert: DeviceCert) -> Self {
        cert.0
    }
}

impl DeviceCert {
    pub(in crate::enrollment) fn user_key_pub(&self) -> &str {
        self.0.user_key_pub.as_ref()
    }

    pub(in crate::enrollment) fn user_key_thumbprint(&self) -> &str {
        self.0.user_key_thumbprint.as_ref()
    }

    pub(in crate::enrollment) fn not_after(&self) -> &str {
        self.0.not_after.as_ref()
    }

    pub(in crate::enrollment) fn user_key_id(&self) -> &str {
        self.0.user_key_id.as_ref()
    }

    pub(in crate::enrollment) fn attested_at(&self) -> Option<&str> {
        self.0.attested_at.as_ref().map(AsRef::as_ref)
    }
}
