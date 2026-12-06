use std::collections::BTreeMap;

use super::signature::{
    Envelope, SignatureFailure, TrustAnchor, check_claims, decode_envelope, extend_trust,
    parse_header, sha256_hex, verify_bytes,
};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TrustScope {
    AnchorOnly,
    ChainAllowed,
}

#[derive(Clone, Copy, Debug)]
pub struct Expectation<'a> {
    pub typ: &'a str,
    pub user_id: Option<&'a str>,
    pub version: &'a str,
    pub audience: &'a str,
    pub max_lifetime_seconds: u64,
    pub nonce_allowed: bool,
    pub trust: TrustScope,
}

#[derive(Debug)]
pub struct Inspected<'a> {
    encoded: &'a str,
    signature: &'a str,
    pub envelope: Envelope,
}

fn carries_rotation_material(envelope: &Envelope) -> bool {
    envelope.next.is_some() || envelope.chain.is_some() || envelope.recovery.is_some()
}

fn check_purpose(
    envelope: &Envelope,
    expectation: &Expectation<'_>,
) -> Result<(), SignatureFailure> {
    let purpose = envelope.typ == expectation.typ
        && envelope.version == expectation.version
        && envelope.aud.as_deref() == Some(expectation.audience)
        && expectation
            .user_id
            .is_none_or(|user_id| envelope.user_id == user_id);
    purpose.then_some(()).ok_or(SignatureFailure::WrongType)
}

pub fn inspect<'a>(
    header: Option<&'a str>,
    raw_body: &str,
    anchor: &TrustAnchor,
    expectation: &Expectation<'_>,
    now_seconds: u64,
) -> Result<Inspected<'a>, SignatureFailure> {
    let (encoded, signature) = parse_header(header).ok_or(SignatureFailure::MalformedHeader)?;
    let envelope = decode_envelope(encoded).ok_or(SignatureFailure::MalformedEnvelope)?;
    if envelope.nonce.is_some() && !expectation.nonce_allowed {
        return Err(SignatureFailure::MalformedEnvelope);
    }
    if expectation.trust == TrustScope::AnchorOnly && carries_rotation_material(&envelope) {
        return Err(SignatureFailure::MalformedEnvelope);
    }
    check_purpose(&envelope, expectation)?;
    if anchor.tenant_id.as_deref() != Some(envelope.tenant_id.as_str()) {
        return Err(SignatureFailure::TenantMismatch);
    }
    if sha256_hex(raw_body) != envelope.body_sha256 {
        return Err(SignatureFailure::BodyMismatch);
    }
    check_claims(&envelope, now_seconds, expectation.max_lifetime_seconds)?;
    Ok(Inspected {
        encoded,
        signature,
        envelope,
    })
}

fn signer_key(
    inspected: &Inspected<'_>,
    anchor: &TrustAnchor,
    trust: TrustScope,
) -> Option<String> {
    let pinned: BTreeMap<String, String> = anchor
        .keys
        .iter()
        .map(|key| (key.kid.clone(), key.public_key.clone()))
        .collect();
    let envelope = &inspected.envelope;
    let trusted = match trust {
        TrustScope::AnchorOnly => pinned,
        TrustScope::ChainAllowed => extend_trust(
            &envelope.tenant_id,
            pinned,
            envelope.chain.as_deref().unwrap_or(&[]),
        ),
    };
    trusted.get(&envelope.kid).cloned()
}

pub fn verify_inspected(
    inspected: Inspected<'_>,
    anchor: &TrustAnchor,
    trust: TrustScope,
) -> Result<Envelope, SignatureFailure> {
    let key = signer_key(&inspected, anchor, trust).ok_or(SignatureFailure::UnknownKey)?;
    if verify_bytes(&key, inspected.signature, inspected.encoded.as_bytes()) {
        Ok(inspected.envelope)
    } else {
        Err(SignatureFailure::BadSignature)
    }
}

pub fn verify_signed(
    header: Option<&str>,
    raw_body: &str,
    anchor: &TrustAnchor,
    expectation: &Expectation<'_>,
    now_seconds: u64,
) -> Result<Envelope, SignatureFailure> {
    let inspected = inspect(header, raw_body, anchor, expectation, now_seconds)?;
    verify_inspected(inspected, anchor, expectation.trust)
}

#[cfg(test)]
#[path = "signed_document_tests.rs"]
mod tests;
