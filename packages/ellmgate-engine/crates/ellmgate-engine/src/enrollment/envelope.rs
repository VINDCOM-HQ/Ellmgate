use base64::Engine;
use ed25519_dalek::{Signature, VerifyingKey};
use serde::Deserialize;

use crate::config_signature::{PublicKey, derive_kid, kid_well_formed, sha256_hex};

const ALGORITHM: &str = "Ed25519";
const ENVELOPE_VERSION: u64 = 2;
pub(crate) const BOUND_TTL_SECONDS: u64 = 300;
const CLOCK_SKEW_SECONDS: u64 = 120;
const MAX_HEADER_LEN: usize = 16_384;
const MAX_CHAIN_LINKS: usize = 8;
const LINK_DOMAIN: &str = "ellmgate.config-key-link.v1";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum BoundTyp {
    Enrollment,
    Revocation,
    UserKey,
    AgentPolicy,
    #[cfg(target_os = "linux")]
    BotPolicy,
    #[cfg(target_os = "linux")]
    BotRevocations,
}

impl BoundTyp {
    fn as_str(self) -> &'static str {
        match self {
            Self::Enrollment => "enrollment",
            Self::Revocation => "revocation",
            Self::UserKey => "user_key",
            Self::AgentPolicy => "agent_policy",
            #[cfg(target_os = "linux")]
            Self::BotPolicy => "bot_policy",
            #[cfg(target_os = "linux")]
            Self::BotRevocations => "bot_revocations",
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
pub struct Link {
    kid: String,
    #[serde(rename = "publicKey")]
    public_key: String,
    #[serde(rename = "endorsedBy")]
    endorsed_by: String,
    sig: String,
}

#[derive(Clone, Debug, Deserialize)]
pub struct BoundEnvelope {
    v: u64,
    alg: String,
    typ: String,
    pub kid: String,
    #[serde(rename = "tenantId")]
    pub tenant_id: String,
    #[serde(rename = "userId")]
    pub user_id: String,
    iat: u64,
    exp: u64,
    nonce: Option<String>,
    aud: Option<String>,
    #[serde(rename = "bodySha256")]
    body_sha256: String,
    #[serde(default)]
    chain: Option<Vec<Link>>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum EnvelopeFailure {
    Malformed,
    UnknownKey,
    BadSignature,
    BodyMismatch,
    WrongType,
    NonceMismatch,
    AudienceMismatch,
    Lifetime,
}

impl EnvelopeFailure {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Malformed => "malformed",
            Self::UnknownKey => "unknown_key",
            Self::BadSignature => "bad_signature",
            Self::BodyMismatch => "body_mismatch",
            Self::WrongType => "wrong_type",
            Self::NonceMismatch => "nonce_mismatch",
            Self::AudienceMismatch => "audience_mismatch",
            Self::Lifetime => "lifetime",
        }
    }
}

fn is_b64url(value: &str) -> bool {
    !value.is_empty()
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

fn b64url_decode(value: &str) -> Option<Vec<u8>> {
    if !is_b64url(value) {
        return None;
    }
    base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(value)
        .ok()
}

pub fn verify_ed25519(public_key: &str, signature: &str, message: &[u8]) -> bool {
    let Some(key) = b64url_decode(public_key).and_then(|raw| <[u8; 32]>::try_from(raw).ok()) else {
        return false;
    };
    let Some(signature) = b64url_decode(signature).and_then(|raw| <[u8; 64]>::try_from(raw).ok())
    else {
        return false;
    };
    VerifyingKey::from_bytes(&key)
        .map(|key| {
            key.verify_strict(message, &Signature::from_bytes(&signature))
                .is_ok()
        })
        .unwrap_or(false)
}

fn well_formed(envelope: &BoundEnvelope) -> bool {
    envelope.v == ENVELOPE_VERSION
        && envelope.alg == ALGORITHM
        && kid_well_formed(&envelope.kid)
        && !envelope.tenant_id.is_empty()
        && envelope.tenant_id.len() <= 128
        && !envelope.user_id.is_empty()
        && envelope.user_id.len() <= 256
        && envelope.nonce.as_deref().is_some_and(is_b64url)
        && envelope
            .aud
            .as_deref()
            .is_some_and(|aud| aud.len() == 43 && is_b64url(aud))
        && envelope.body_sha256.len() == 64
        && envelope
            .body_sha256
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        && envelope
            .chain
            .as_ref()
            .is_none_or(|chain| chain.len() <= MAX_CHAIN_LINKS)
}

pub(crate) fn envelope_version(header: Option<&str>) -> Option<String> {
    let (encoded, _) = header?.trim().split_once('.')?;
    let bytes = b64url_decode(encoded)?;
    let envelope: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
    envelope.get("version")?.as_str().map(str::to_string)
}

pub struct SignedHeader<'a> {
    encoded: &'a str,
    signature: &'a str,
    pub envelope: BoundEnvelope,
}

pub fn parse_header(header: Option<&str>) -> Result<SignedHeader<'_>, EnvelopeFailure> {
    let header = header.map(str::trim).ok_or(EnvelopeFailure::Malformed)?;
    if header.len() > MAX_HEADER_LEN {
        return Err(EnvelopeFailure::Malformed);
    }
    let (encoded, signature) = header.split_once('.').ok_or(EnvelopeFailure::Malformed)?;
    if signature.contains('.') || !is_b64url(encoded) || !is_b64url(signature) {
        return Err(EnvelopeFailure::Malformed);
    }
    let envelope: BoundEnvelope = b64url_decode(encoded)
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .filter(well_formed)
        .ok_or(EnvelopeFailure::Malformed)?;
    Ok(SignedHeader {
        encoded,
        signature,
        envelope,
    })
}

fn link_trusted(tenant_id: &str, link: &Link, trusted: &[PublicKey]) -> bool {
    let Some(endorser) = trusted.iter().find(|key| key.kid == link.endorsed_by) else {
        return false;
    };
    let message = [
        LINK_DOMAIN,
        tenant_id,
        &link.kid,
        &link.public_key,
        &link.endorsed_by,
    ]
    .join("\n");
    derive_kid(&link.public_key).as_deref() == Some(link.kid.as_str())
        && verify_ed25519(&endorser.public_key, &link.sig, message.as_bytes())
}

pub fn extend_with_chain(
    tenant_id: &str,
    pinned: &[PublicKey],
    chain: Option<&[Link]>,
) -> Vec<PublicKey> {
    let mut trusted = pinned.to_vec();
    let chain = chain.unwrap_or(&[]);
    for _ in 0..MAX_CHAIN_LINKS {
        let mut grew = false;
        for link in chain {
            if trusted.iter().any(|key| key.kid == link.kid) {
                continue;
            }
            if link_trusted(tenant_id, link, &trusted) {
                trusted.push(PublicKey {
                    kid: link.kid.clone(),
                    public_key: link.public_key.clone(),
                });
                grew = true;
            }
        }
        if !grew {
            break;
        }
    }
    trusted
}

impl SignedHeader<'_> {
    pub fn chain(&self) -> Option<&[Link]> {
        self.envelope.chain.as_deref()
    }

    pub fn verify_signature(&self, signer: &PublicKey) -> Result<(), EnvelopeFailure> {
        if signer.kid != self.envelope.kid {
            return Err(EnvelopeFailure::UnknownKey);
        }
        if verify_ed25519(&signer.public_key, self.signature, self.encoded.as_bytes()) {
            Ok(())
        } else {
            Err(EnvelopeFailure::BadSignature)
        }
    }

    pub fn check_claims(&self, expected: &Expected<'_>) -> Result<(), EnvelopeFailure> {
        let envelope = &self.envelope;
        if sha256_hex(expected.raw_body) != envelope.body_sha256 {
            return Err(EnvelopeFailure::BodyMismatch);
        }
        if envelope.typ != expected.typ.as_str() {
            return Err(EnvelopeFailure::WrongType);
        }
        if envelope.nonce.as_deref() != Some(expected.nonce) {
            return Err(EnvelopeFailure::NonceMismatch);
        }
        if envelope.aud.as_deref() != Some(expected.audience) {
            return Err(EnvelopeFailure::AudienceMismatch);
        }
        if envelope.exp <= envelope.iat
            || envelope.exp - envelope.iat > BOUND_TTL_SECONDS
            || envelope.iat > expected.now_seconds.saturating_add(CLOCK_SKEW_SECONDS)
            || expected.now_seconds > envelope.exp.saturating_add(CLOCK_SKEW_SECONDS)
        {
            return Err(EnvelopeFailure::Lifetime);
        }
        Ok(())
    }
}

pub struct Expected<'a> {
    pub typ: BoundTyp,
    pub raw_body: &'a str,
    pub nonce: &'a str,
    pub audience: &'a str,
    pub now_seconds: u64,
}

#[cfg(test)]
#[path = "envelope_tests.rs"]
mod tests;
