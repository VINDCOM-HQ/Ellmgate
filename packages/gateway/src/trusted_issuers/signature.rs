use std::collections::BTreeMap;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use ed25519_dalek::{Signature, VerifyingKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const SIGNATURE_HEADER: &str = "x-ellmgate-config-signature";
pub const GATEWAY_TRUST_TYPE: &str = "gateway_trust";
pub const GATEWAY_TRUST_PRINCIPAL: &str = "gateway";
const ALGORITHM: &str = "Ed25519";
const ENVELOPE_VERSION: u64 = 2;
pub(crate) const CLOCK_SKEW_SECONDS: u64 = 120;
pub(crate) const MAX_LIFETIME_SECONDS: u64 = 3600;
const MAX_CHAIN_LINKS: usize = 8;
const MAX_TRUSTED_KEYS: usize = 4;
const MAX_HEADER_LEN: usize = 16_384;
const LINK_DOMAIN: &str = "ellmgate.config-key-link.v1";
const KID_PREFIX: &str = "k1_";

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct PublicKey {
    pub kid: String,
    #[serde(rename = "publicKey")]
    pub public_key: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Link {
    pub kid: String,
    #[serde(rename = "publicKey")]
    pub public_key: String,
    #[serde(rename = "endorsedBy")]
    pub endorsed_by: String,
    pub sig: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct TrustAnchor {
    pub v: u8,
    #[serde(rename = "tenantId", default, skip_serializing_if = "Option::is_none")]
    pub tenant_id: Option<String>,
    pub keys: Vec<PublicKey>,
}

impl TrustAnchor {
    fn is_valid(&self) -> bool {
        self.v == 1
            && !self.keys.is_empty()
            && self.keys.len() <= MAX_TRUSTED_KEYS
            && self.keys.iter().all(public_key_well_formed)
            && self
                .keys
                .iter()
                .all(|key| self_consistent(&key.kid, &key.public_key))
    }

    #[must_use]
    pub fn merged_with(&self, verified: &TrustAnchor) -> TrustAnchor {
        let mut keys = self.keys.clone();
        for key in &verified.keys {
            if keys.len() < MAX_TRUSTED_KEYS && !keys.iter().any(|known| known.kid == key.kid) {
                keys.push(key.clone());
            }
        }
        TrustAnchor {
            v: 1,
            tenant_id: verified
                .tenant_id
                .clone()
                .or_else(|| self.tenant_id.clone()),
            keys,
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RecoveryKey {
    pub kid: String,
    #[serde(rename = "publicKey")]
    pub public_key: String,
    #[serde(rename = "endorsedBy", default)]
    pub endorsed_by: Option<String>,
    #[serde(default)]
    pub sig: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Envelope {
    pub v: u64,
    pub alg: String,
    pub typ: String,
    pub kid: String,
    #[serde(rename = "tenantId")]
    pub tenant_id: String,
    #[serde(rename = "userId")]
    pub user_id: String,
    pub version: String,
    pub iat: u64,
    pub exp: u64,
    #[serde(default)]
    pub nonce: Option<String>,
    #[serde(default)]
    pub aud: Option<String>,
    #[serde(rename = "bodySha256")]
    pub body_sha256: String,
    #[serde(default)]
    pub next: Option<Link>,
    #[serde(default)]
    pub chain: Option<Vec<Link>>,
    #[serde(default)]
    pub recovery: Option<RecoveryKey>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, thiserror::Error)]
pub enum SignatureFailure {
    #[error("the trust document carries no valid signature header")]
    MalformedHeader,
    #[error("the trust document signature envelope is malformed")]
    MalformedEnvelope,
    #[error("the signature was issued for a different purpose")]
    WrongType,
    #[error("the signature was issued for a different deployment")]
    TenantMismatch,
    #[error("the trust document was signed by a key this gateway does not trust")]
    UnknownKey,
    #[error("the trust document signature is invalid")]
    BadSignature,
    #[error("the trust document does not match its signature")]
    BodyMismatch,
    #[error("the trust document signature has expired")]
    Expired,
    #[error("the trust document signature is not yet valid")]
    NotYetValid,
}

#[derive(Debug)]
pub struct Verified {
    pub envelope: Envelope,
    pub anchor: TrustAnchor,
}

pub(crate) fn is_b64url(value: &str) -> bool {
    !value.is_empty()
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

pub(crate) fn b64url_decode(value: &str) -> Option<Vec<u8>> {
    is_b64url(value)
        .then(|| URL_SAFE_NO_PAD.decode(value).ok())
        .flatten()
}

fn kid_well_formed(kid: &str) -> bool {
    kid.len() == KID_PREFIX.len() + 16
        && kid.starts_with(KID_PREFIX)
        && is_b64url(&kid[KID_PREFIX.len()..])
}

fn public_key_well_formed(key: &PublicKey) -> bool {
    kid_well_formed(&key.kid) && key.public_key.len() == 43 && is_b64url(&key.public_key)
}

fn link_well_formed(link: &Link) -> bool {
    kid_well_formed(&link.kid)
        && kid_well_formed(&link.endorsed_by)
        && link.public_key.len() == 43
        && is_b64url(&link.public_key)
        && link.sig.len() == 86
        && is_b64url(&link.sig)
}

fn recovery_well_formed(recovery: &RecoveryKey) -> bool {
    let endorsement = match (&recovery.endorsed_by, &recovery.sig) {
        (Some(endorsed_by), Some(sig)) => {
            kid_well_formed(endorsed_by) && sig.len() == 86 && is_b64url(sig)
        }
        (None, None) => true,
        _ => false,
    };
    endorsement
        && kid_well_formed(&recovery.kid)
        && recovery.public_key.len() == 43
        && is_b64url(&recovery.public_key)
}

fn bounded(value: &str, max: usize) -> bool {
    !value.is_empty() && value.chars().count() <= max
}

fn nonce_well_formed(nonce: &str) -> bool {
    (16..=128).contains(&nonce.len()) && is_b64url(nonce)
}

fn envelope_well_formed(envelope: &Envelope) -> bool {
    envelope.v == ENVELOPE_VERSION
        && envelope.alg == ALGORITHM
        && envelope.nonce.as_deref().is_none_or(nonce_well_formed)
        && envelope.aud.as_deref().is_none_or(|aud| bounded(aud, 128))
        && kid_well_formed(&envelope.kid)
        && bounded(&envelope.tenant_id, 128)
        && bounded(&envelope.user_id, 256)
        && bounded(&envelope.version, 128)
        && envelope.body_sha256.len() == 64
        && envelope
            .body_sha256
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        && envelope.next.as_ref().is_none_or(link_well_formed)
        && envelope.chain.as_ref().is_none_or(|chain| {
            chain.len() <= MAX_CHAIN_LINKS && chain.iter().all(link_well_formed)
        })
        && envelope.recovery.as_ref().is_none_or(recovery_well_formed)
}

pub(crate) fn sha256_hex(text: &str) -> String {
    hex::encode(Sha256::digest(text.as_bytes()))
}

fn derive_kid(public_key: &str) -> Option<String> {
    let raw = b64url_decode(public_key)?;
    if raw.len() != 32 {
        return None;
    }
    let digest = Sha256::digest(&raw);
    Some(format!(
        "{KID_PREFIX}{}",
        URL_SAFE_NO_PAD.encode(&digest[..12])
    ))
}

fn self_consistent(kid: &str, public_key: &str) -> bool {
    derive_kid(public_key).as_deref() == Some(kid)
}

fn link_message(tenant_id: &str, link: &Link) -> String {
    [
        LINK_DOMAIN,
        tenant_id,
        &link.kid,
        &link.public_key,
        &link.endorsed_by,
    ]
    .join("\n")
}

pub(crate) fn verify_bytes(public_key: &str, signature: &str, message: &[u8]) -> bool {
    let key = b64url_decode(public_key)
        .and_then(|raw| <[u8; 32]>::try_from(raw).ok())
        .and_then(|bytes| VerifyingKey::from_bytes(&bytes).ok());
    let signature = b64url_decode(signature)
        .and_then(|raw| <[u8; 64]>::try_from(raw).ok())
        .map(|bytes| Signature::from_bytes(&bytes));
    match (key, signature) {
        (Some(key), Some(signature)) => key.verify_strict(message, &signature).is_ok(),
        _ => false,
    }
}

fn verified_link(tenant_id: &str, link: &Link, trusted: &BTreeMap<String, String>) -> bool {
    trusted.get(&link.endorsed_by).is_some_and(|endorser| {
        self_consistent(&link.kid, &link.public_key)
            && verify_bytes(
                endorser,
                &link.sig,
                link_message(tenant_id, link).as_bytes(),
            )
    })
}

pub(crate) fn extend_trust(
    tenant_id: &str,
    initial: BTreeMap<String, String>,
    chain: &[Link],
) -> BTreeMap<String, String> {
    let mut trusted = initial;
    for _ in 0..MAX_CHAIN_LINKS {
        let additions: Vec<&Link> = chain
            .iter()
            .filter(|link| !trusted.contains_key(&link.kid))
            .filter(|link| verified_link(tenant_id, link, &trusted))
            .collect();
        if additions.is_empty() {
            break;
        }
        for link in additions {
            trusted.insert(link.kid.clone(), link.public_key.clone());
        }
    }
    trusted
}

pub(crate) fn parse_header(header: Option<&str>) -> Option<(&str, &str)> {
    let header = header?.trim();
    if header.len() > MAX_HEADER_LEN {
        return None;
    }
    let (encoded, signature) = header.split_once('.')?;
    let well_formed = !signature.contains('.') && is_b64url(encoded) && is_b64url(signature);
    well_formed.then_some((encoded, signature))
}

pub(crate) fn decode_envelope(encoded: &str) -> Option<Envelope> {
    let envelope: Envelope = serde_json::from_slice(&b64url_decode(encoded)?).ok()?;
    envelope_well_formed(&envelope).then_some(envelope)
}

pub(crate) fn check_claims(
    envelope: &Envelope,
    now_seconds: u64,
    max_lifetime_seconds: u64,
) -> Result<(), SignatureFailure> {
    if envelope.exp < envelope.iat || envelope.exp - envelope.iat > max_lifetime_seconds {
        return Err(SignatureFailure::MalformedEnvelope);
    }
    if envelope.iat > now_seconds.saturating_add(CLOCK_SKEW_SECONDS) {
        return Err(SignatureFailure::NotYetValid);
    }
    if now_seconds > envelope.exp.saturating_add(CLOCK_SKEW_SECONDS) {
        return Err(SignatureFailure::Expired);
    }
    Ok(())
}

fn next_anchor(envelope: &Envelope, signer_key: &str) -> TrustAnchor {
    let signer_only = BTreeMap::from([(envelope.kid.clone(), signer_key.to_string())]);
    let current = PublicKey {
        kid: envelope.kid.clone(),
        public_key: signer_key.to_string(),
    };
    let next = envelope
        .next
        .as_ref()
        .filter(|next| {
            next.kid != envelope.kid && verified_link(&envelope.tenant_id, next, &signer_only)
        })
        .map(|next| PublicKey {
            kid: next.kid.clone(),
            public_key: next.public_key.clone(),
        });
    TrustAnchor {
        v: 1,
        tenant_id: Some(envelope.tenant_id.clone()),
        keys: std::iter::once(current).chain(next).collect(),
    }
}

pub fn verify(
    header: Option<&str>,
    raw_body: &str,
    anchor: &TrustAnchor,
    now_seconds: u64,
) -> Result<Verified, SignatureFailure> {
    let (encoded, signature) = parse_header(header).ok_or(SignatureFailure::MalformedHeader)?;
    let envelope = decode_envelope(encoded)
        .filter(|envelope| envelope.nonce.is_none() && envelope.aud.is_none())
        .ok_or(SignatureFailure::MalformedEnvelope)?;
    if envelope.typ != GATEWAY_TRUST_TYPE || envelope.user_id != GATEWAY_TRUST_PRINCIPAL {
        return Err(SignatureFailure::WrongType);
    }
    if anchor
        .tenant_id
        .as_deref()
        .is_some_and(|tenant| tenant != envelope.tenant_id)
    {
        return Err(SignatureFailure::TenantMismatch);
    }
    let pinned = anchor
        .keys
        .iter()
        .map(|key| (key.kid.clone(), key.public_key.clone()))
        .collect();
    let trusted = extend_trust(
        &envelope.tenant_id,
        pinned,
        envelope.chain.as_deref().unwrap_or(&[]),
    );
    let signer_key = trusted
        .get(&envelope.kid)
        .cloned()
        .ok_or(SignatureFailure::UnknownKey)?;
    if !verify_bytes(&signer_key, signature, encoded.as_bytes()) {
        return Err(SignatureFailure::BadSignature);
    }
    if sha256_hex(raw_body) != envelope.body_sha256 {
        return Err(SignatureFailure::BodyMismatch);
    }
    check_claims(&envelope, now_seconds, MAX_LIFETIME_SECONDS)?;
    let anchor = next_anchor(&envelope, &signer_key);
    Ok(Verified { envelope, anchor })
}

#[must_use]
pub fn parse_anchor(raw: &str) -> Option<TrustAnchor> {
    let trimmed = raw.trim();
    let anchor = if trimmed.starts_with('{') {
        serde_json::from_str::<TrustAnchor>(trimmed)
            .ok()
            .or_else(|| {
                serde_json::from_str::<PublicKey>(trimmed)
                    .ok()
                    .map(single_key)
            })?
    } else {
        let (kid, public_key) = trimmed.split_once(':')?;
        single_key(PublicKey {
            kid: kid.to_string(),
            public_key: public_key.to_string(),
        })
    };
    anchor.is_valid().then_some(anchor)
}

fn single_key(key: PublicKey) -> TrustAnchor {
    TrustAnchor {
        v: 1,
        tenant_id: None,
        keys: vec![key],
    }
}
