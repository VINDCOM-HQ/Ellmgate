use base64::Engine;
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::Value;

use super::anchor::TrustAnchor;
use super::envelope::{BoundTyp, Expected, envelope_version, parse_header, verify_ed25519};
use super::protocol::thumbprint;
use super::schema::user_key::{MachineAttestationResponse, RegisterResponse};
use super::schema::user_key_documents::{DeviceCert, RevocationNoticeV2};
use super::schema::wire::present;
use crate::config_signature::{PublicKey, kid_well_formed, sha256_hex};

const DEVICE_CERT_TYP: &str = "device_cert";
const DEVICE_CERT_AUDIENCE: &str = "gateway";
const DEVICE_CERT_VERSION: &str = "device-cert-v1";
const USER_KEY_VERSION: &str = "user-key-v1";
const REVOCATION_V2_VERSION: &str = "revocation-v2";
const MACHINE_ATTESTATION_VERSION: &str = "machine-attestation-v1";
const AGENT_POLICY_VERSION: &str = "agent-policy-v1";
const DEVICE_CERT_MAX_LIFETIME_SECONDS: u64 = 3600;
const CLOCK_SKEW_SECONDS: u64 = 120;
const MAX_HEADER_LEN: usize = 16_384;
const MAX_CERT_BODY_LEN: usize = 4096;

fn parse_body<T: DeserializeOwned>(raw_body: &str) -> Option<T> {
    serde_json::from_str(raw_body).ok()
}

fn anchored(
    header: Option<&str>,
    anchor: &TrustAnchor,
    expected: &Expected<'_>,
    user_id: &str,
    version: &str,
) -> bool {
    if envelope_version(header).as_deref() != Some(version) {
        return false;
    }
    let Some(deployment) = anchor.deployment_id.as_deref() else {
        return false;
    };
    let Ok(signed) = parse_header(header) else {
        return false;
    };
    let Some(signer) = anchor
        .keys
        .iter()
        .find(|key| key.kid == signed.envelope.kid)
    else {
        return false;
    };
    signed.verify_signature(signer).is_ok()
        && signed.check_claims(expected).is_ok()
        && signed.envelope.tenant_id == deployment
        && signed.envelope.user_id == user_id
}

pub(in crate::enrollment) struct RegisterContext<'a> {
    pub(in crate::enrollment) anchor: &'a TrustAnchor,
    pub(in crate::enrollment) nonce: &'a str,
    pub(in crate::enrollment) user_key_thumbprint: &'a str,
    pub(in crate::enrollment) enrollment_id: &'a str,
    pub(in crate::enrollment) now_seconds: u64,
}

pub(in crate::enrollment) fn verify_register_response(
    header: Option<&str>,
    raw_body: &str,
    context: &RegisterContext<'_>,
) -> Option<RegisterResponse> {
    let response: RegisterResponse = parse_body(raw_body)?;
    let expected = Expected {
        typ: BoundTyp::UserKey,
        raw_body,
        nonce: context.nonce,
        audience: context.user_key_thumbprint,
        now_seconds: context.now_seconds,
    };
    let bound = response.enrollment_id() == context.enrollment_id
        && anchored(
            header,
            context.anchor,
            &expected,
            response.user_key_id(),
            USER_KEY_VERSION,
        );
    bound.then_some(response)
}

#[derive(Clone, Copy)]
pub(in crate::enrollment) struct RevocationV2Context<'a> {
    pub(in crate::enrollment) anchor: &'a TrustAnchor,
    pub(in crate::enrollment) proof_nonce: &'a str,
    pub(in crate::enrollment) user_key_thumbprint: &'a str,
    pub(in crate::enrollment) user_key_id: &'a str,
    pub(in crate::enrollment) enrollment_id: &'a str,
    pub(in crate::enrollment) now_seconds: u64,
}

pub(in crate::enrollment) fn verify_revocation_v2(
    header: Option<&str>,
    raw_body: &str,
    context: &RevocationV2Context<'_>,
) -> Option<RevocationNoticeV2> {
    let notice: RevocationNoticeV2 = parse_body(raw_body)?;
    let expected = Expected {
        typ: BoundTyp::Revocation,
        raw_body,
        nonce: context.proof_nonce,
        audience: context.user_key_thumbprint,
        now_seconds: context.now_seconds,
    };
    let bound = notice.user_key_id() == context.user_key_id
        && notice.enrollment_id() == Some(context.enrollment_id)
        && anchored(
            header,
            context.anchor,
            &expected,
            context.user_key_id,
            REVOCATION_V2_VERSION,
        );
    bound.then_some(notice)
}

pub(in crate::enrollment) struct MachineAttestationContext<'a> {
    pub(in crate::enrollment) anchor: &'a TrustAnchor,
    pub(in crate::enrollment) proof_nonce: &'a str,
    pub(in crate::enrollment) device_thumbprint: &'a str,
    pub(in crate::enrollment) enrollment_id: &'a str,
    pub(in crate::enrollment) mak_thumbprint: &'a str,
    pub(in crate::enrollment) now_seconds: u64,
}

pub(in crate::enrollment) fn verify_machine_attestation_response(
    header: Option<&str>,
    raw_body: &str,
    context: &MachineAttestationContext<'_>,
) -> Option<MachineAttestationResponse> {
    let response: MachineAttestationResponse = parse_body(raw_body)?;
    let expected = Expected {
        typ: BoundTyp::Enrollment,
        raw_body,
        nonce: context.proof_nonce,
        audience: context.device_thumbprint,
        now_seconds: context.now_seconds,
    };
    let bound = response.enrollment_id.as_ref() == context.enrollment_id
        && response.mak_thumbprint.as_ref() == context.mak_thumbprint
        && anchored(
            header,
            context.anchor,
            &expected,
            context.enrollment_id,
            MACHINE_ATTESTATION_VERSION,
        );
    bound.then_some(response)
}

pub(in crate::enrollment) struct AgentPolicyContext<'a> {
    pub(in crate::enrollment) anchor: &'a TrustAnchor,
    pub(in crate::enrollment) proof_nonce: &'a str,
    pub(in crate::enrollment) device_thumbprint: &'a str,
    pub(in crate::enrollment) enrollment_id: &'a str,
    pub(in crate::enrollment) now_seconds: u64,
}

pub(in crate::enrollment) fn verify_agent_policy(
    header: Option<&str>,
    raw_body: &str,
    context: &AgentPolicyContext<'_>,
) -> bool {
    let expected = Expected {
        typ: BoundTyp::AgentPolicy,
        raw_body,
        nonce: context.proof_nonce,
        audience: context.device_thumbprint,
        now_seconds: context.now_seconds,
    };
    serde_json::from_str::<Value>(raw_body).is_ok_and(|body| body.is_object())
        && anchored(
            header,
            context.anchor,
            &expected,
            context.enrollment_id,
            AGENT_POLICY_VERSION,
        )
}

fn is_b64url(value: &str) -> bool {
    !value.is_empty()
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

pub(in crate::enrollment) fn parse_device_cert_header(value: &str) -> Option<(String, String)> {
    let mut parts = value.split('.');
    let (Some(body), Some(encoded), Some(signature), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return None;
    };
    if ![body, encoded, signature].into_iter().all(is_b64url) || body.len() > MAX_CERT_BODY_LEN {
        return None;
    }
    let engine = base64::engine::general_purpose::URL_SAFE_NO_PAD;
    let bytes = engine.decode(body).ok()?;
    if engine.encode(&bytes) != body {
        return None;
    }
    let raw_body = String::from_utf8(bytes).ok()?;
    Some((raw_body, format!("{encoded}.{signature}")))
}

#[derive(Deserialize)]
struct CertEnvelope {
    v: u64,
    alg: String,
    typ: String,
    kid: String,
    #[serde(rename = "tenantId")]
    tenant_id: String,
    #[serde(rename = "userId")]
    user_id: String,
    version: String,
    iat: u64,
    exp: u64,
    #[serde(default, deserialize_with = "present")]
    nonce: Option<String>,
    #[serde(default, deserialize_with = "present")]
    aud: Option<String>,
    #[serde(rename = "bodySha256")]
    body_sha256: String,
    #[serde(default, deserialize_with = "present")]
    next: Option<Value>,
    #[serde(default, deserialize_with = "present")]
    chain: Option<Value>,
    #[serde(default, deserialize_with = "present")]
    recovery: Option<Value>,
}

fn bounded(value: &str, max: usize) -> bool {
    !value.is_empty() && value.chars().count() <= max
}

fn cert_envelope_well_formed(envelope: &CertEnvelope) -> bool {
    envelope.v == 2
        && envelope.alg == "Ed25519"
        && envelope.typ == DEVICE_CERT_TYP
        && kid_well_formed(&envelope.kid)
        && bounded(&envelope.tenant_id, 128)
        && bounded(&envelope.user_id, 256)
        && envelope.version == DEVICE_CERT_VERSION
        && envelope
            .nonce
            .as_deref()
            .is_none_or(|nonce| (16..=128).contains(&nonce.len()) && is_b64url(nonce))
        && envelope.aud.as_deref() == Some(DEVICE_CERT_AUDIENCE)
        && envelope.body_sha256.len() == 64
        && envelope
            .body_sha256
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        && envelope.next.is_none()
        && envelope.chain.is_none()
        && envelope.recovery.is_none()
}

fn verify_cert_envelope(
    header: &str,
    raw_body: &str,
    context: &DeviceCertContext<'_>,
) -> Option<u64> {
    let envelope = verified_cert_envelope(header, raw_body, context.anchor, context.now_seconds)?;
    (context.subject == envelope.user_id).then_some(envelope.exp)
}

pub(in crate::enrollment) struct CertIdentity {
    pub(in crate::enrollment) tenant_id: String,
    pub(in crate::enrollment) user_id: String,
}

pub(in crate::enrollment) fn device_cert_identity(
    value: &str,
    anchor: &TrustAnchor,
    now_seconds: u64,
) -> Option<CertIdentity> {
    let (raw_body, header) = parse_device_cert_header(value)?;
    let envelope = verified_cert_envelope(&header, &raw_body, anchor, now_seconds)?;
    Some(CertIdentity {
        tenant_id: envelope.tenant_id,
        user_id: envelope.user_id,
    })
}

fn verified_cert_envelope(
    header: &str,
    raw_body: &str,
    anchor: &TrustAnchor,
    now_seconds: u64,
) -> Option<CertEnvelope> {
    let deployment = anchor.deployment_id.as_deref()?;
    if header.len() > MAX_HEADER_LEN {
        return None;
    }
    let (encoded, signature) = header.split_once('.')?;
    let envelope: CertEnvelope = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(encoded)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .filter(cert_envelope_well_formed)?;
    let signer: &PublicKey = anchor.keys.iter().find(|key| key.kid == envelope.kid)?;
    let now = now_seconds;
    let valid = envelope.tenant_id == deployment
        && verify_ed25519(&signer.public_key, signature, encoded.as_bytes())
        && sha256_hex(raw_body) == envelope.body_sha256
        && envelope.exp >= envelope.iat
        && envelope.exp - envelope.iat <= DEVICE_CERT_MAX_LIFETIME_SECONDS
        && envelope.iat <= now.saturating_add(CLOCK_SKEW_SECONDS)
        && now <= envelope.exp.saturating_add(CLOCK_SKEW_SECONDS);
    valid.then_some(envelope)
}

pub(in crate::enrollment) struct DeviceCertContext<'a> {
    pub(in crate::enrollment) anchor: &'a TrustAnchor,
    pub(in crate::enrollment) subject: &'a str,
    pub(in crate::enrollment) now_seconds: u64,
}

pub(in crate::enrollment) fn verify_device_cert(
    value: &str,
    context: &DeviceCertContext<'_>,
) -> Option<DeviceCert> {
    let (raw_body, header) = parse_device_cert_header(value)?;
    let cert: DeviceCert = parse_body(&raw_body)?;
    let exp = verify_cert_envelope(&header, &raw_body, context)?;
    if thumbprint(cert.user_key_pub()).as_deref() != Some(cert.user_key_thumbprint()) {
        return None;
    }
    let not_after_ms = chrono::DateTime::parse_from_rfc3339(cert.not_after())
        .ok()?
        .timestamp_millis();
    let now_ms = i64::try_from(context.now_seconds).ok()?.checked_mul(1000)?;
    let exp_ms = i64::try_from(exp).ok()?.checked_mul(1000)?;
    (now_ms < not_after_ms && not_after_ms <= exp_ms).then_some(cert)
}

#[cfg(test)]
#[path = "user_key_verify_tests.rs"]
mod tests;
