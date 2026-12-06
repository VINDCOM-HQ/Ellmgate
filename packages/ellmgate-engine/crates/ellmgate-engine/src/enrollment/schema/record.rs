use serde::{Deserialize, Serialize};

use super::wire::{
    CanonicalConsoleUrl, EnrollmentSource, Rfc3339Timestamp, ServerProof, SigningKey, Uuid,
    WireError,
};

const RECORD_VERSION: u64 = 2;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(try_from = "u64", into = "u64")]
pub(in crate::enrollment) struct RecordVersion2;

impl TryFrom<u64> for RecordVersion2 {
    type Error = WireError;

    fn try_from(value: u64) -> Result<Self, Self::Error> {
        if value == RECORD_VERSION {
            Ok(Self)
        } else {
            Err(WireError::from_static(
                "unsupported enrollment record version",
            ))
        }
    }
}

impl From<RecordVersion2> for u64 {
    fn from(_: RecordVersion2) -> Self {
        RECORD_VERSION
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(in crate::enrollment) struct EnrollmentRecordV2 {
    pub(in crate::enrollment) v: RecordVersion2,
    pub(in crate::enrollment) enrollment_id: Uuid,
    pub(in crate::enrollment) deployment_id: Uuid,
    pub(in crate::enrollment) console_url: CanonicalConsoleUrl,
    pub(in crate::enrollment) signing_key: SigningKey,
    pub(in crate::enrollment) enrolled_at: Rfc3339Timestamp,
    pub(in crate::enrollment) source: EnrollmentSource,
    pub(in crate::enrollment) server_proof: ServerProof,
}
