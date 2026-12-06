use std::sync::LazyLock;

use base64::Engine;
use regex::Regex;
use serde::{Deserialize, Serialize};

use super::status::{EnrollmentState, EnrollmentStatus};
use super::wire::{
    CanonicalConsoleUrl, Kid, PublicKeyB64, Rfc3339Timestamp, SigningKey, Uuid, WireError, present,
};
use crate::enrollment::console_url::MAX_CONSOLE_URL_LEN;

pub(in crate::enrollment) const PROTOCOL_VERSION: u64 = 1;
pub(in crate::enrollment) const NONCE_BYTES: usize = 16;
pub(in crate::enrollment) const MAX_CHAIN_LINKS: usize = 8;
const MAX_SAFE_INTEGER: u64 = 9_007_199_254_740_991;
const MAX_HOSTNAME_LEN: usize = 253;
const MAX_LABEL_LEN: usize = 63;
pub(in crate::enrollment) const ENROLLMENT_REVOKED: &str = "enrollment_revoked";

static LABEL: LazyLock<Option<Regex>> =
    LazyLock::new(|| Regex::new("^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$").ok());
static AGENT_VERSION: LazyLock<Option<Regex>> =
    LazyLock::new(|| Regex::new("^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$").ok());

pub(in crate::enrollment) fn decode_fixed(value: &str, length: usize) -> Option<Vec<u8>> {
    if value.is_empty()
        || !value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
    {
        return None;
    }
    let engine = base64::engine::general_purpose::URL_SAFE_NO_PAD;
    let bytes = engine.decode(value).ok()?;
    (bytes.len() == length && engine.encode(&bytes) == value).then_some(bytes)
}

pub(in crate::enrollment) fn encode(bytes: &[u8]) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

pub(in crate::enrollment) fn is_rfc1123_hostname(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= MAX_HOSTNAME_LEN
        && value.split('.').all(|label| {
            label.len() <= MAX_LABEL_LEN
                && LABEL.as_ref().is_some_and(|regex| regex.is_match(label))
        })
}

fn is_agent_version(value: &str) -> bool {
    AGENT_VERSION
        .as_ref()
        .is_some_and(|regex| regex.is_match(value))
}

fn is_console_url_text(value: &str) -> bool {
    let length = value.encode_utf16().count();
    (1..=MAX_CONSOLE_URL_LEN).contains(&length)
}

macro_rules! checked_string {
    ($name:ident, $check:expr, $message:literal) => {
        #[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
        #[serde(try_from = "String", into = "String")]
        pub(in crate::enrollment) struct $name(String);

        impl TryFrom<String> for $name {
            type Error = WireError;

            fn try_from(value: String) -> Result<Self, Self::Error> {
                let check: fn(&str) -> bool = $check;
                if check(&value) {
                    Ok(Self(value))
                } else {
                    Err(WireError::from_static($message))
                }
            }
        }

        impl From<$name> for String {
            fn from(value: $name) -> Self {
                value.0
            }
        }

        impl AsRef<str> for $name {
            fn as_ref(&self) -> &str {
                &self.0
            }
        }
    };
}

checked_string!(
    Nonce,
    |value| decode_fixed(value, NONCE_BYTES).is_some(),
    "expected a 128-bit base64url nonce"
);
checked_string!(
    RawPublicKey,
    |value| decode_fixed(value, 32).is_some(),
    "expected a 32-byte Ed25519 public key"
);
checked_string!(
    Mac,
    |value| decode_fixed(value, 32).is_some(),
    "expected an HMAC-SHA256 value"
);
checked_string!(
    Signature,
    |value| decode_fixed(value, 64).is_some(),
    "expected an Ed25519 signature"
);
impl Signature {
    pub(in crate::enrollment) fn from_bytes(bytes: &[u8; 64]) -> Self {
        Self(encode(bytes))
    }
}

checked_string!(
    LinkSignature,
    |value| value.len() == 86
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_'),
    "expected a base64url link signature"
);
checked_string!(
    Hostname,
    is_rfc1123_hostname,
    "expected an RFC 1123 hostname"
);
checked_string!(AgentVersion, is_agent_version, "expected an agent version");
checked_string!(
    ConsoleUrlText,
    is_console_url_text,
    "expected a console URL of at most 2048 characters"
);

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(try_from = "u64", into = "u64")]
pub(in crate::enrollment) struct Version1;

impl TryFrom<u64> for Version1 {
    type Error = WireError;

    fn try_from(value: u64) -> Result<Self, Self::Error> {
        if value == PROTOCOL_VERSION {
            Ok(Self)
        } else {
            Err(WireError::from_static(
                "unsupported enrolment protocol version",
            ))
        }
    }
}

impl From<Version1> for u64 {
    fn from(_: Version1) -> Self {
        PROTOCOL_VERSION
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(in crate::enrollment) enum Platform {
    Windows,
    Macos,
    Linux,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(in crate::enrollment) enum Arch {
    X64,
    Arm64,
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(in crate::enrollment) struct Reported {
    pub(in crate::enrollment) hostname: Hostname,
    pub(in crate::enrollment) platform: Platform,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub(in crate::enrollment) arch: Option<Arch>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub(in crate::enrollment) agent_version: Option<AgentVersion>,
}

#[derive(Clone, Eq, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(in crate::enrollment) struct EnrollRequest {
    pub(in crate::enrollment) v: Version1,
    pub(in crate::enrollment) token_id: Uuid,
    pub(in crate::enrollment) console_url: ConsoleUrlText,
    pub(in crate::enrollment) nonce: Nonce,
    pub(in crate::enrollment) device_key_pub: RawPublicKey,
    pub(in crate::enrollment) client_proof: Mac,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub(in crate::enrollment) reported: Option<Reported>,
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(in crate::enrollment) struct WireLink {
    pub(in crate::enrollment) kid: Kid,
    pub(in crate::enrollment) public_key: PublicKeyB64,
    pub(in crate::enrollment) endorsed_by: Kid,
    pub(in crate::enrollment) sig: LinkSignature,
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(try_from = "Vec<WireLink>", into = "Vec<WireLink>")]
pub(in crate::enrollment) struct Chain(Vec<WireLink>);

impl TryFrom<Vec<WireLink>> for Chain {
    type Error = WireError;

    fn try_from(links: Vec<WireLink>) -> Result<Self, Self::Error> {
        if links.len() > MAX_CHAIN_LINKS {
            return Err(WireError::from_static(
                "a key chain holds at most eight links",
            ));
        }
        Ok(Self(links))
    }
}

impl From<Chain> for Vec<WireLink> {
    fn from(chain: Chain) -> Self {
        chain.0
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(in crate::enrollment) struct EnrollResponse {
    pub(in crate::enrollment) v: Version1,
    pub(in crate::enrollment) enrollment_id: Uuid,
    pub(in crate::enrollment) deployment_id: Uuid,
    pub(in crate::enrollment) console_url: CanonicalConsoleUrl,
    pub(in crate::enrollment) signing_key: SigningKey,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub(in crate::enrollment) next: Option<WireLink>,
    pub(in crate::enrollment) chain: Chain,
    pub(in crate::enrollment) issued_at: Rfc3339Timestamp,
    pub(in crate::enrollment) server_proof: Mac,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(in crate::enrollment) enum UnenrollState {
    Unenrolled,
    Revoked,
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(in crate::enrollment) struct UnenrollResult {
    pub(in crate::enrollment) state: UnenrollState,
    pub(in crate::enrollment) enrollment_id: Uuid,
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(in crate::enrollment) struct UnenrollResponse {
    pub(in crate::enrollment) data: UnenrollResult,
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(try_from = "String", into = "String")]
pub(in crate::enrollment) struct RevokedCode;

impl TryFrom<String> for RevokedCode {
    type Error = WireError;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        if value == ENROLLMENT_REVOKED {
            Ok(Self)
        } else {
            Err(WireError::from_static(
                "expected the enrollment_revoked code",
            ))
        }
    }
}

impl From<RevokedCode> for String {
    fn from(_: RevokedCode) -> Self {
        String::from(ENROLLMENT_REVOKED)
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(try_from = "EnrollmentStatus", into = "EnrollmentStatus")]
pub(in crate::enrollment) struct RevokedStatus(EnrollmentStatus);

impl TryFrom<EnrollmentStatus> for RevokedStatus {
    type Error = WireError;

    fn try_from(status: EnrollmentStatus) -> Result<Self, Self::Error> {
        if status.state == EnrollmentState::Revoked {
            Ok(Self(status))
        } else {
            Err(WireError::from_static(
                "a revocation notice must carry state revoked",
            ))
        }
    }
}

impl From<RevokedStatus> for EnrollmentStatus {
    fn from(status: RevokedStatus) -> Self {
        status.0
    }
}

impl RevokedStatus {
    pub(in crate::enrollment) fn enrollment_id(&self) -> Option<&str> {
        self.0.enrollment_id.as_ref().map(AsRef::as_ref)
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(in crate::enrollment) struct RevocationNotice {
    pub(in crate::enrollment) v: Version1,
    pub(in crate::enrollment) code: RevokedCode,
    pub(in crate::enrollment) enrollment: RevokedStatus,
    pub(in crate::enrollment) revoked_at: Rfc3339Timestamp,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(try_from = "u64", into = "u64")]
pub(in crate::enrollment) struct ProofTimestamp(u64);

impl TryFrom<u64> for ProofTimestamp {
    type Error = WireError;

    fn try_from(value: u64) -> Result<Self, Self::Error> {
        if value <= MAX_SAFE_INTEGER {
            Ok(Self(value))
        } else {
            Err(WireError::from_static(
                "a device proof timestamp is too large",
            ))
        }
    }
}

impl From<ProofTimestamp> for u64 {
    fn from(value: ProofTimestamp) -> Self {
        value.0
    }
}

#[cfg(test)]
#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(in crate::enrollment) struct DeviceProof {
    pub(in crate::enrollment) enrollment_id: Uuid,
    pub(in crate::enrollment) ts: ProofTimestamp,
    pub(in crate::enrollment) nonce: Nonce,
    pub(in crate::enrollment) signature: Signature,
}
