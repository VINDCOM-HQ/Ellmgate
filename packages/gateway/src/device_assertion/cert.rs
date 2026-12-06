use std::collections::BTreeSet;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use ed25519_dalek::VerifyingKey;
use serde::Deserialize;
use sha2::{Digest, Sha256};

use crate::revocation_feed::model::KeyThumbprint;
use crate::trusted_issuers::signature::{
    CLOCK_SKEW_SECONDS, MAX_LIFETIME_SECONDS, SignatureFailure, TrustAnchor, b64url_decode,
    is_b64url,
};
use crate::trusted_issuers::signed_document::{Expectation, TrustScope, inspect, verify_inspected};
use crate::wire_format::{b64url, canonical_b64url, nullable, rfc3339_seconds, uuid};

const DEVICE_CERT_TYP: &str = "device_cert";
const DEVICE_CERT_VERSION: &str = "device-cert-v1";
const DEVICE_CERT_AUDIENCE: &str = "gateway";
const MAX_CERT_BODY_LEN: usize = 4096;

const EXPECTATION: Expectation<'static> = Expectation {
    typ: DEVICE_CERT_TYP,
    user_id: None,
    version: DEVICE_CERT_VERSION,
    audience: DEVICE_CERT_AUDIENCE,
    max_lifetime_seconds: MAX_LIFETIME_SECONDS,
    nonce_allowed: true,
    trust: TrustScope::AnchorOnly,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CertBinding {
    MachineAttested,
    Asserted,
    UserEnrollment,
    BotReplica,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct WireCert {
    v: u8,
    user_key_id: String,
    user_key_pub: String,
    user_key_thumbprint: String,
    enrollment_id: String,
    device_key_thumbprint: String,
    binding: CertBinding,
    #[serde(deserialize_with = "nullable")]
    attested_at: Option<String>,
    not_after: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeviceCert {
    pub user_key_id: uuid::Uuid,
    pub user_key: VerifyingKey,
    pub user_key_thumbprint: KeyThumbprint,
    pub enrollment_id: uuid::Uuid,
    pub device_key_thumbprint: KeyThumbprint,
    pub binding: CertBinding,
    pub attested_at: Option<i64>,
    pub not_after: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VerifiedCert {
    pub cert: DeviceCert,
    pub subject: String,
    pub iat: u64,
    pub exp: u64,
}

#[derive(Debug)]
pub enum CertCheck {
    Verified(VerifiedCert),
    UnknownSigner(VerifiedCert),
    Invalid(SignatureFailure),
}

fn canonical_y(bytes: &[u8; 32]) -> bool {
    let top = bytes[31] & 0x7f;
    !(top == 0x7f && bytes[1..31].iter().all(|byte| *byte == 0xff) && bytes[0] >= 0xed)
}

#[must_use]
pub fn verifying_key(value: &str) -> Option<VerifyingKey> {
    let bytes = canonical_b64url::<32>(value)?;
    let key = VerifyingKey::from_bytes(&bytes).ok()?;
    (canonical_y(&bytes) && !key.is_weak()).then_some(key)
}

#[must_use]
pub fn ed25519_acceptable(value: &str) -> bool {
    verifying_key(value).is_some()
}

#[must_use]
pub fn thumbprint(user_key: &VerifyingKey) -> KeyThumbprint {
    let x = b64url(user_key.as_bytes());
    let input = format!(r#"{{"crv":"Ed25519","kty":"OKP","x":"{x}"}}"#);
    Sha256::digest(input.as_bytes()).into()
}

fn binding_consistent(wire: &WireCert) -> bool {
    match wire.binding {
        CertBinding::MachineAttested => wire.attested_at.is_some(),
        CertBinding::Asserted => wire.attested_at.is_none(),
        CertBinding::UserEnrollment | CertBinding::BotReplica => {
            wire.attested_at.is_none()
                && wire.user_key_id == wire.enrollment_id
                && wire.user_key_thumbprint == wire.device_key_thumbprint
        }
    }
}

#[must_use]
pub fn parse_body(raw_body: &str) -> Option<DeviceCert> {
    let wire: WireCert = serde_json::from_str(raw_body).ok()?;
    (wire.v == 1 && binding_consistent(&wire)).then_some(())?;
    let attested_at = match &wire.attested_at {
        Some(value) => Some(rfc3339_seconds(value)?),
        None => None,
    };
    Some(DeviceCert {
        user_key_id: uuid(&wire.user_key_id)?,
        enrollment_id: uuid(&wire.enrollment_id)?,
        not_after: rfc3339_seconds(&wire.not_after)?,
        attested_at,
        binding: wire.binding,
        user_key: verifying_key(&wire.user_key_pub)?,
        user_key_thumbprint: canonical_b64url::<32>(&wire.user_key_thumbprint)?,
        device_key_thumbprint: canonical_b64url::<32>(&wire.device_key_thumbprint)?,
    })
}

fn split_header(value: &str) -> Option<(String, &str)> {
    let (body, envelope) = value.split_once('.')?;
    if body.len() > MAX_CERT_BODY_LEN || !is_b64url(body) {
        return None;
    }
    let bytes = b64url_decode(body)?;
    if URL_SAFE_NO_PAD.encode(&bytes) != body {
        return None;
    }
    Some((String::from_utf8(bytes).ok()?, envelope))
}

#[must_use]
pub fn check_cert(
    value: &str,
    anchor: &TrustAnchor,
    announced: &BTreeSet<String>,
    now_seconds: u64,
) -> CertCheck {
    let Some((raw_body, envelope)) = split_header(value) else {
        return CertCheck::Invalid(SignatureFailure::MalformedHeader);
    };
    let inspected = match inspect(Some(envelope), &raw_body, anchor, &EXPECTATION, now_seconds) {
        Ok(inspected) => inspected,
        Err(failure) => return CertCheck::Invalid(failure),
    };
    let Some(cert) = parse_body(&raw_body) else {
        return CertCheck::Invalid(SignatureFailure::BodyMismatch);
    };
    if thumbprint(&cert.user_key) != cert.user_key_thumbprint {
        return CertCheck::Invalid(SignatureFailure::BodyMismatch);
    }
    let verified = VerifiedCert {
        subject: inspected.envelope.user_id.clone(),
        iat: inspected.envelope.iat,
        exp: inspected.envelope.exp,
        cert,
    };
    let not_after_in_range =
        u64::try_from(verified.cert.not_after).is_ok_and(|not_after| not_after <= verified.exp);
    if !not_after_in_range {
        return CertCheck::Invalid(SignatureFailure::MalformedEnvelope);
    }
    let kid = inspected.envelope.kid.clone();
    match verify_inspected(inspected, anchor, TrustScope::AnchorOnly) {
        Ok(_) => CertCheck::Verified(verified),
        Err(SignatureFailure::UnknownKey) if announced.contains(&kid) => {
            CertCheck::UnknownSigner(verified)
        }
        Err(failure) => CertCheck::Invalid(failure),
    }
}

#[must_use]
pub fn time_valid(verified: &VerifiedCert, now_seconds: u64) -> bool {
    let now = i64::try_from(now_seconds).unwrap_or(i64::MAX);
    verified.iat <= now_seconds.saturating_add(CLOCK_SKEW_SECONDS)
        && now_seconds <= verified.exp.saturating_add(CLOCK_SKEW_SECONDS)
        && now < verified.cert.not_after
}

#[must_use]
pub fn attestation_fresh(cert: &DeviceCert, max_age_seconds: u64, now_seconds: u64) -> bool {
    let max_age = i64::try_from(max_age_seconds).unwrap_or(i64::MAX);
    let now = i64::try_from(now_seconds).unwrap_or(i64::MAX);
    cert.attested_at
        .is_some_and(|attested_at| attested_at.saturating_add(max_age) > now)
}
