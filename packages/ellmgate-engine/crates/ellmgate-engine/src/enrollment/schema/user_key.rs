#[cfg(test)]
use serde::de::{self, MapAccess, Visitor};
use serde::{Deserialize, Deserializer, Serialize};

use super::protocol::{
    AgentVersion, Chain, ConsoleUrlText, EnrollResponse, Mac, Nonce, Platform, ProofTimestamp,
    Reported, Signature, Version1, WireLink, decode_fixed,
};
use super::wire::{CanonicalConsoleUrl, Rfc3339Timestamp, SigningKey, Uuid, WireError, present};
use crate::enrollment::mak;

pub(in crate::enrollment) const PROTOCOL_VERSION_2: u64 = 2;
const MAX_DEVICE_CERT_BODY_LEN: usize = 4096;
const MAX_SIGNATURE_HEADER_LEN: usize = 16_384;

pub(in crate::enrollment) fn nullable<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(deserializer)
}

fn is_b64url(value: &str) -> bool {
    !value.is_empty()
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

macro_rules! fixed_string {
    ($name:ident, $length:expr, $message:literal) => {
        #[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
        #[serde(try_from = "String", into = "String")]
        pub(in crate::enrollment) struct $name(String);

        impl TryFrom<String> for $name {
            type Error = WireError;

            fn try_from(value: String) -> Result<Self, Self::Error> {
                if decode_fixed(&value, $length).is_some() {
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

fixed_string!(
    Coordinate,
    mak::COORDINATE_BYTES,
    "expected a 32-byte P-256 coordinate"
);
fixed_string!(
    EcdsaSignature,
    mak::SIGNATURE_BYTES,
    "expected a 64-byte P1363 ES256 signature"
);
fixed_string!(Thumbprint, 32, "expected an RFC 7638 SHA-256 thumbprint");
fixed_string!(OsAccount, 32, "expected a 32-byte OS account hash");
fixed_string!(OsAccountSalt, 32, "expected a 32-byte OS account salt");

impl EcdsaSignature {
    pub(in crate::enrollment) fn from_bytes(bytes: &[u8; mak::SIGNATURE_BYTES]) -> Self {
        Self(super::protocol::encode(bytes))
    }
}

impl Thumbprint {
    pub(in crate::enrollment) fn from_computed(value: String) -> Option<Self> {
        Self::try_from(value).ok()
    }
}

fn is_canonical_y(bytes: &[u8; 32]) -> bool {
    let top = bytes[31] & 0x7f;
    !(top == 0x7f && bytes[1..31].iter().all(|byte| *byte == 0xff) && bytes[0] >= 0xed)
}

fn is_acceptable_ed25519(value: &str) -> bool {
    let Some(bytes) = decode_fixed(value, 32).and_then(|raw| <[u8; 32]>::try_from(raw).ok()) else {
        return false;
    };
    is_canonical_y(&bytes)
        && ed25519_dalek::VerifyingKey::from_bytes(&bytes).is_ok_and(|key| !key.is_weak())
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(try_from = "String", into = "String")]
pub(in crate::enrollment) struct Ed25519PublicKey(String);

impl TryFrom<String> for Ed25519PublicKey {
    type Error = WireError;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        if is_acceptable_ed25519(&value) {
            Ok(Self(value))
        } else {
            Err(WireError::from_static(
                "expected a canonical Ed25519 public key that is not of small order",
            ))
        }
    }
}

impl From<Ed25519PublicKey> for String {
    fn from(value: Ed25519PublicKey) -> Self {
        value.0
    }
}

impl AsRef<str> for Ed25519PublicKey {
    fn as_ref(&self) -> &str {
        &self.0
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(try_from = "String", into = "String")]
pub(in crate::enrollment) struct CertBody(String);

impl TryFrom<String> for CertBody {
    type Error = WireError;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        if is_b64url(&value) && value.len() <= MAX_DEVICE_CERT_BODY_LEN {
            Ok(Self(value))
        } else {
            Err(WireError::from_static(
                "expected a base64url device certificate body",
            ))
        }
    }
}

impl From<CertBody> for String {
    fn from(value: CertBody) -> Self {
        value.0
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(try_from = "String", into = "String")]
pub(in crate::enrollment) struct SignatureHeader(String);

impl TryFrom<String> for SignatureHeader {
    type Error = WireError;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        let valid = value.len() <= MAX_SIGNATURE_HEADER_LEN
            && value
                .split_once('.')
                .is_some_and(|(encoded, signature)| is_b64url(encoded) && is_b64url(signature));
        if valid {
            Ok(Self(value))
        } else {
            Err(WireError::from_static("expected a signature header value"))
        }
    }
}

impl From<SignatureHeader> for String {
    fn from(value: SignatureHeader) -> Self {
        value.0
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(try_from = "u64", into = "u64")]
pub(in crate::enrollment) struct Version2;

impl TryFrom<u64> for Version2 {
    type Error = WireError;

    fn try_from(value: u64) -> Result<Self, Self::Error> {
        if value == PROTOCOL_VERSION_2 {
            Ok(Self)
        } else {
            Err(WireError::from_static("expected protocol version 2"))
        }
    }
}

impl From<Version2> for u64 {
    fn from(_: Version2) -> Self {
        PROTOCOL_VERSION_2
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
pub(in crate::enrollment) enum EcKeyType {
    #[serde(rename = "EC")]
    Ec,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
pub(in crate::enrollment) enum P256Curve {
    #[serde(rename = "P-256")]
    P256,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(in crate::enrollment) enum MakProtection {
    Tpm,
    Software,
}

impl MakProtection {
    pub(in crate::enrollment) fn as_str(self) -> &'static str {
        match self {
            Self::Tpm => "tpm",
            Self::Software => "software",
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(in crate::enrollment) struct RawMakPublicKey {
    kty: EcKeyType,
    crv: P256Curve,
    x: Coordinate,
    y: Coordinate,
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(try_from = "RawMakPublicKey", into = "RawMakPublicKey")]
pub(in crate::enrollment) struct MakPublicKey(RawMakPublicKey);

impl TryFrom<RawMakPublicKey> for MakPublicKey {
    type Error = WireError;

    fn try_from(raw: RawMakPublicKey) -> Result<Self, Self::Error> {
        if mak::is_on_curve(raw.x.as_ref(), raw.y.as_ref()) {
            Ok(Self(raw))
        } else {
            Err(WireError::from_static(
                "the MAK public key is not a point on P-256",
            ))
        }
    }
}

impl From<MakPublicKey> for RawMakPublicKey {
    fn from(key: MakPublicKey) -> Self {
        key.0
    }
}

impl MakPublicKey {
    pub(in crate::enrollment) fn from_coordinates(x: String, y: String) -> Option<Self> {
        Self::try_from(RawMakPublicKey {
            kty: EcKeyType::Ec,
            crv: P256Curve::P256,
            x: Coordinate::try_from(x).ok()?,
            y: Coordinate::try_from(y).ok()?,
        })
        .ok()
    }

    #[cfg(test)]
    pub(in crate::enrollment) fn thumbprint_input(&self) -> String {
        mak::thumbprint_input(self.0.x.as_ref(), self.0.y.as_ref())
    }

    pub(in crate::enrollment) fn thumbprint(&self) -> String {
        mak::thumbprint(self.0.x.as_ref(), self.0.y.as_ref()).unwrap_or_default()
    }

    #[cfg(any(test, feature = "testing"))]
    pub(in crate::enrollment) fn verify(&self, signature: &str, message: &[u8]) -> bool {
        mak::verify(self.0.x.as_ref(), self.0.y.as_ref(), signature, message)
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(in crate::enrollment) struct MakOffer {
    #[serde(rename = "pub")]
    pub(in crate::enrollment) public_key: MakPublicKey,
    pub(in crate::enrollment) protection: MakProtection,
    pub(in crate::enrollment) possession: EcdsaSignature,
}

#[derive(Clone, Eq, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(in crate::enrollment) struct EnrollRequestV2 {
    pub(in crate::enrollment) v: Version2,
    pub(in crate::enrollment) token_id: Uuid,
    pub(in crate::enrollment) console_url: ConsoleUrlText,
    pub(in crate::enrollment) nonce: Nonce,
    pub(in crate::enrollment) device_key_pub: Ed25519PublicKey,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub(in crate::enrollment) mak: Option<MakOffer>,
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
pub(in crate::enrollment) struct EnrollResponseV2 {
    pub(in crate::enrollment) v: Version2,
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
    #[serde(deserialize_with = "nullable")]
    pub(in crate::enrollment) mak_thumbprint: Option<Thumbprint>,
    pub(in crate::enrollment) server_proof: Mac,
}

impl EnrollResponseV2 {
    pub(in crate::enrollment) fn into_parts(self) -> (EnrollResponse, Option<Thumbprint>) {
        (
            EnrollResponse {
                v: Version1,
                enrollment_id: self.enrollment_id,
                deployment_id: self.deployment_id,
                console_url: self.console_url,
                signing_key: self.signing_key,
                next: self.next,
                chain: self.chain,
                issued_at: self.issued_at,
                server_proof: self.server_proof,
            },
            self.mak_thumbprint,
        )
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(in crate::enrollment) struct AttestedMak {
    #[serde(rename = "pub")]
    pub(in crate::enrollment) public_key: MakPublicKey,
    pub(in crate::enrollment) protection: MakProtection,
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(in crate::enrollment) struct MachineAttestationRequest {
    pub(in crate::enrollment) v: Version1,
    pub(in crate::enrollment) mak: AttestedMak,
    pub(in crate::enrollment) possession: EcdsaSignature,
    pub(in crate::enrollment) authorisation: Signature,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub(in crate::enrollment) replace: Option<bool>,
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(in crate::enrollment) struct MachineAttestationResponse {
    pub(in crate::enrollment) v: Version1,
    pub(in crate::enrollment) enrollment_id: Uuid,
    pub(in crate::enrollment) mak_thumbprint: Thumbprint,
    pub(in crate::enrollment) registered_at: Rfc3339Timestamp,
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(in crate::enrollment) struct RegisterReported {
    pub(in crate::enrollment) platform: Platform,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub(in crate::enrollment) agent_version: Option<AgentVersion>,
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(in crate::enrollment) struct RegisterRequest {
    pub(in crate::enrollment) v: Version1,
    pub(in crate::enrollment) console_url: CanonicalConsoleUrl,
    pub(in crate::enrollment) enrollment_id: Uuid,
    pub(in crate::enrollment) user_key_pub: Ed25519PublicKey,
    pub(in crate::enrollment) os_account: OsAccount,
    pub(in crate::enrollment) ts: ProofTimestamp,
    pub(in crate::enrollment) nonce: Nonce,
    pub(in crate::enrollment) proof: Signature,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub(in crate::enrollment) mak_cosign: Option<EcdsaSignature>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub(in crate::enrollment) reported: Option<RegisterReported>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(in crate::enrollment) enum Binding {
    MachineAttested,
    Asserted,
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(in crate::enrollment) struct DeviceCertRef {
    pub(in crate::enrollment) body: CertBody,
    pub(in crate::enrollment) signature: SignatureHeader,
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(in crate::enrollment) struct RawRegisterResponse {
    v: Version1,
    user_key_id: Uuid,
    enrollment_id: Uuid,
    binding: Binding,
    #[serde(deserialize_with = "nullable")]
    attested_at: Option<Rfc3339Timestamp>,
    #[serde(deserialize_with = "nullable")]
    supersedes: Option<Uuid>,
    device_cert: DeviceCertRef,
    issued_at: Rfc3339Timestamp,
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(try_from = "RawRegisterResponse", into = "RawRegisterResponse")]
pub(in crate::enrollment) struct RegisterResponse(RawRegisterResponse);

impl TryFrom<RawRegisterResponse> for RegisterResponse {
    type Error = WireError;

    fn try_from(raw: RawRegisterResponse) -> Result<Self, Self::Error> {
        if (raw.binding == Binding::MachineAttested) == raw.attested_at.is_some() {
            Ok(Self(raw))
        } else {
            Err(WireError::from_static(
                "attestedAt is set exactly when the binding is machine_attested",
            ))
        }
    }
}

impl From<RegisterResponse> for RawRegisterResponse {
    fn from(response: RegisterResponse) -> Self {
        response.0
    }
}

impl RegisterResponse {
    pub(in crate::enrollment) fn user_key_id(&self) -> &str {
        self.0.user_key_id.as_ref()
    }

    pub(in crate::enrollment) fn enrollment_id(&self) -> &str {
        self.0.enrollment_id.as_ref()
    }

    pub(in crate::enrollment) fn binding(&self) -> Binding {
        self.0.binding
    }

    pub(in crate::enrollment) fn attested_at(&self) -> Option<&Rfc3339Timestamp> {
        self.0.attested_at.as_ref()
    }

    pub(in crate::enrollment) fn device_cert_value(&self) -> String {
        format!(
            "{}.{}",
            self.0.device_cert.body.0, self.0.device_cert.signature.0
        )
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(in crate::enrollment) struct UserKeyProof {
    pub(in crate::enrollment) enrollment_id: Uuid,
    pub(in crate::enrollment) user_key_id: Uuid,
    pub(in crate::enrollment) ts: ProofTimestamp,
    pub(in crate::enrollment) nonce: Nonce,
    pub(in crate::enrollment) signature: Signature,
}

#[cfg(test)]
#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub(in crate::enrollment) enum RelinquishReason {
    IdpRefused,
}

#[cfg(test)]
#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize)]
pub(in crate::enrollment) struct RelinquishRequest {
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<RelinquishReason>,
}

#[cfg(test)]
struct RelinquishVisitor;

#[cfg(test)]
impl<'de> Visitor<'de> for RelinquishVisitor {
    type Value = RelinquishRequest;

    fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("a relinquish object with an optional reason")
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
        let mut reason = None;
        while let Some(key) = map.next_key::<String>()? {
            if key != "reason" {
                return Err(de::Error::unknown_field(&key, &["reason"]));
            }
            if reason.is_some() {
                return Err(de::Error::duplicate_field("reason"));
            }
            reason = Some(map.next_value::<RelinquishReason>()?);
        }
        Ok(RelinquishRequest { reason })
    }
}

#[cfg(test)]
impl<'de> Deserialize<'de> for RelinquishRequest {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        deserializer.deserialize_map(RelinquishVisitor)
    }
}

#[cfg(test)]
impl RelinquishRequest {
    pub(in crate::enrollment) fn is_idp_refusal(&self) -> bool {
        self.reason == Some(RelinquishReason::IdpRefused)
    }
}

#[cfg(test)]
#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(in crate::enrollment) enum RelinquishState {
    Revoked,
}

#[cfg(test)]
#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(in crate::enrollment) struct RelinquishResult {
    pub(in crate::enrollment) state: RelinquishState,
    pub(in crate::enrollment) user_key_id: Uuid,
}

#[cfg(test)]
#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(in crate::enrollment) struct RelinquishResponse {
    pub(in crate::enrollment) data: RelinquishResult,
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(in crate::enrollment) struct MachineUserKeysDocument {
    pub(in crate::enrollment) v: Version1,
    pub(in crate::enrollment) enrollment_id: Uuid,
    pub(in crate::enrollment) os_account_salt: OsAccountSalt,
}

#[cfg(test)]
#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(in crate::enrollment) enum MakRequirement {
    Optional,
    Required,
}

const MAK_KEY_NAME_PREFIX: &str = "Ellmgate-MAK-";

fn is_lower_hex(value: &str, length: usize) -> bool {
    value.len() == length
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn is_mak_key_name(value: &str) -> bool {
    value
        .strip_prefix(MAK_KEY_NAME_PREFIX)
        .and_then(|rest| rest.split_once('-'))
        .is_some_and(|(deployment, random)| is_lower_hex(deployment, 16) && is_lower_hex(random, 8))
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(try_from = "String", into = "String")]
pub(in crate::enrollment) struct MakKeyName(String);

impl TryFrom<String> for MakKeyName {
    type Error = WireError;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        if is_mak_key_name(&value) {
            Ok(Self(value))
        } else {
            Err(WireError::from_static(
                "expected Ellmgate-MAK-<16 lowercase hex>-<8 lowercase hex>",
            ))
        }
    }
}

impl From<MakKeyName> for String {
    fn from(value: MakKeyName) -> Self {
        value.0
    }
}

impl AsRef<str> for MakKeyName {
    fn as_ref(&self) -> &str {
        &self.0
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(in crate::enrollment) enum MakKeyProvider {
    Platform,
    Software,
}

impl MakKeyProvider {
    pub(in crate::enrollment) fn protection(self) -> MakProtection {
        match self {
            Self::Platform => MakProtection::Tpm,
            Self::Software => MakProtection::Software,
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(in crate::enrollment) struct MachineAttestationDocument {
    pub(in crate::enrollment) v: Version1,
    pub(in crate::enrollment) enrollment_id: Uuid,
    pub(in crate::enrollment) key_name: MakKeyName,
    pub(in crate::enrollment) provider: MakKeyProvider,
    pub(in crate::enrollment) mak_thumbprint: Thumbprint,
    pub(in crate::enrollment) created_at: Rfc3339Timestamp,
}
