use std::collections::BTreeMap;

use base64::Engine;
use ed25519_dalek::{Signature, VerifyingKey};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::enrollment::anchor::ANCHOR_VERSION;
pub(crate) use crate::enrollment::anchor::TrustAnchor;

pub const SIGNATURE_HEADER: &str = "x-ellmgate-config-signature";
pub(crate) const NONCE_HEADER: &str = "x-ellmgate-config-nonce";
const ALGORITHM: &str = "Ed25519";
const ENVELOPE_VERSION: u64 = 2;
const CLOCK_SKEW_SECONDS: u64 = 120;
const MAX_LIFETIME_SECONDS: u64 = 3600;
const MAX_CHAIN_LINKS: usize = 8;
pub(crate) const MAX_TRUSTED_KEYS: usize = 4;
const MAX_HEADER_LEN: usize = 16_384;
const LINK_DOMAIN: &str = "ellmgate.config-key-link.v1";
const RECOVERY_LINK_DOMAIN: &str = "ellmgate.recovery-endorsement.v1";
const RECOVERY_ROTATION_DOMAIN: &str = "ellmgate.recovery-key-rotation.v1";
const KID_PREFIX: &str = "k1_";

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct PublicKey {
    pub kid: String,
    #[serde(rename = "publicKey")]
    pub public_key: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub(crate) struct Link {
    pub kid: String,
    #[serde(rename = "publicKey")]
    pub public_key: String,
    #[serde(rename = "endorsedBy")]
    pub endorsed_by: String,
    pub sig: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct RecoveryAnnouncement {
    pub kid: String,
    #[serde(rename = "publicKey")]
    pub public_key: String,
    #[serde(
        rename = "endorsedBy",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub endorsed_by: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sig: Option<String>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Typ {
    Bootstrap,
    Config,
    SignInSettings,
}

impl Typ {
    const ALL: [Self; 3] = [Self::Bootstrap, Self::Config, Self::SignInSettings];

    fn as_str(self) -> &'static str {
        match self {
            Self::Bootstrap => "bootstrap",
            Self::Config => "config",
            Self::SignInSettings => "sign_in_settings",
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
pub(crate) struct Envelope {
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
    #[serde(rename = "bodySha256")]
    pub body_sha256: String,
    #[serde(default)]
    pub next: Option<Link>,
    #[serde(default)]
    pub chain: Option<Vec<Link>>,
    #[serde(default)]
    pub recovery: Option<RecoveryAnnouncement>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Failure {
    MalformedHeader,
    MalformedEnvelope,
    WrongType,
    NoTrustAnchor,
    NoVerifiedIdentity,
    DeploymentMismatch,
    TenantMismatch,
    UnknownKey,
    BadSignature,
    BodyMismatch,
    Expired,
    NotYetValid,
    NonceMismatch,
    UserMismatch,
}

impl Failure {
    pub(crate) fn message(self) -> &'static str {
        match self {
            Self::MalformedHeader => {
                "Config response is missing a valid x-ellmgate-config-signature header; refusing unsigned config."
            }
            Self::MalformedEnvelope => "Config signature envelope is malformed.",
            Self::WrongType => "Config signature was issued for a different endpoint.",
            Self::NoTrustAnchor => {
                "No pinned config signing key is available; re-enrol this device."
            }
            Self::NoVerifiedIdentity => {
                "No verified bootstrap identity is pinned yet -- run the initial bootstrap first."
            }
            Self::DeploymentMismatch => {
                "This device is enrolled to a different Ellmgate deployment. Ask IT to re-enrol it."
            }
            Self::TenantMismatch => "Config body names a different deployment than its signature.",
            Self::UnknownKey => "Config was signed by a key that is not pinned on this device.",
            Self::BadSignature => "Config signature verification failed.",
            Self::BodyMismatch => "Config body does not match its signature.",
            Self::Expired => "Config signature has expired.",
            Self::NotYetValid => "Config signature is not yet valid; check the device clock.",
            Self::NonceMismatch => {
                "Config signature does not answer this request (possible replay)."
            }
            Self::UserMismatch => "Config was signed for a different user (possible replay).",
        }
    }
}

#[derive(Clone, Copy)]
pub(crate) struct VerifyInput<'a> {
    pub header: Option<&'a str>,
    pub raw_body: &'a str,
    pub typ: Typ,
    pub anchor: Option<&'a TrustAnchor>,
    pub first_use_key: Option<&'a PublicKey>,
    pub expected_nonce: Option<&'a str>,
    pub expected_user_id: Option<&'a str>,
    pub expected_deployment: Option<&'a str>,
    pub now_seconds: u64,
}

#[derive(Debug)]
pub(crate) struct Verified {
    pub envelope: Envelope,
    pub anchor: TrustAnchor,
    pub pinned_now: bool,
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

fn b64url_encode(bytes: &[u8]) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

pub(crate) fn kid_well_formed(kid: &str) -> bool {
    kid.len() == KID_PREFIX.len() + 16
        && kid.starts_with(KID_PREFIX)
        && is_b64url(&kid[KID_PREFIX.len()..])
}

pub(crate) fn public_key_well_formed(key: &PublicKey) -> bool {
    kid_well_formed(&key.kid) && key.public_key.len() == 43 && is_b64url(&key.public_key)
}

fn signature_well_formed(sig: &str) -> bool {
    sig.len() == 86 && is_b64url(sig)
}

fn link_well_formed(link: &Link) -> bool {
    kid_well_formed(&link.kid)
        && kid_well_formed(&link.endorsed_by)
        && link.public_key.len() == 43
        && is_b64url(&link.public_key)
        && signature_well_formed(&link.sig)
}

fn recovery_well_formed(recovery: &RecoveryAnnouncement) -> bool {
    let rotation = match (&recovery.endorsed_by, &recovery.sig) {
        (None, None) => true,
        (Some(endorsed_by), Some(sig)) => {
            kid_well_formed(endorsed_by) && signature_well_formed(sig)
        }
        _ => false,
    };
    rotation
        && public_key_well_formed(&PublicKey {
            kid: recovery.kid.clone(),
            public_key: recovery.public_key.clone(),
        })
}

fn nonce_well_formed(nonce: &str) -> bool {
    (16..=128).contains(&nonce.len()) && is_b64url(nonce)
}

fn bounded(value: &str, max: usize) -> bool {
    !value.is_empty() && value.chars().count() <= max
}

fn envelope_well_formed(envelope: &Envelope) -> bool {
    envelope.v == ENVELOPE_VERSION
        && envelope.alg == ALGORITHM
        && Typ::ALL.iter().any(|typ| typ.as_str() == envelope.typ)
        && kid_well_formed(&envelope.kid)
        && bounded(&envelope.tenant_id, 128)
        && bounded(&envelope.user_id, 256)
        && bounded(&envelope.version, 128)
        && envelope.nonce.as_deref().is_none_or(nonce_well_formed)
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

pub fn sha256_hex(text: &str) -> String {
    hex::encode(Sha256::digest(text.as_bytes()))
}

pub fn derive_kid(public_key: &str) -> Option<String> {
    let raw = b64url_decode(public_key)?;
    if raw.len() != 32 {
        return None;
    }
    let digest = Sha256::digest(&raw);
    Some(format!("{KID_PREFIX}{}", b64url_encode(&digest[..12])))
}

fn self_consistent(kid: &str, public_key: &str) -> bool {
    derive_kid(public_key).as_deref() == Some(kid)
}

fn domain_link_message(domain: &str, tenant_id: &str, link: &Link) -> String {
    [
        domain,
        tenant_id,
        &link.kid,
        &link.public_key,
        &link.endorsed_by,
    ]
    .join("\n")
}

fn verify_bytes(public_key: &str, signature: &str, message: &[u8]) -> bool {
    let Some(key_bytes) = b64url_decode(public_key).and_then(|raw| <[u8; 32]>::try_from(raw).ok())
    else {
        return false;
    };
    let Some(sig_bytes) = b64url_decode(signature).and_then(|raw| <[u8; 64]>::try_from(raw).ok())
    else {
        return false;
    };
    let Ok(key) = VerifyingKey::from_bytes(&key_bytes) else {
        return false;
    };
    key.verify_strict(message, &Signature::from_bytes(&sig_bytes))
        .is_ok()
}

fn verified_domain_link(domain: &str, tenant_id: &str, link: &Link, endorser: &str) -> bool {
    self_consistent(&link.kid, &link.public_key)
        && verify_bytes(
            endorser,
            &link.sig,
            domain_link_message(domain, tenant_id, link).as_bytes(),
        )
}

fn verified_link(tenant_id: &str, link: &Link, trusted: &BTreeMap<String, String>) -> bool {
    trusted
        .get(&link.endorsed_by)
        .is_some_and(|endorser| verified_domain_link(LINK_DOMAIN, tenant_id, link, endorser))
}

fn verified_chain_link(
    tenant_id: &str,
    link: &Link,
    trusted: &BTreeMap<String, String>,
    recovery: Option<&PublicKey>,
) -> bool {
    if recovery.is_some_and(|recovery| recovery.kid == link.kid) {
        return false;
    }
    if trusted.contains_key(&link.endorsed_by) {
        return verified_link(tenant_id, link, trusted);
    }
    recovery
        .filter(|recovery| recovery.kid == link.endorsed_by)
        .is_some_and(|recovery| {
            verified_domain_link(RECOVERY_LINK_DOMAIN, tenant_id, link, &recovery.public_key)
        })
}

fn extend_trust(
    tenant_id: &str,
    mut trusted: BTreeMap<String, String>,
    chain: &[Link],
    recovery: Option<&PublicKey>,
) -> BTreeMap<String, String> {
    for _ in 0..MAX_CHAIN_LINKS {
        let mut grew = false;
        for link in chain {
            if trusted.contains_key(&link.kid) {
                continue;
            }
            if verified_chain_link(tenant_id, link, &trusted, recovery) {
                trusted.insert(link.kid.clone(), link.public_key.clone());
                grew = true;
            }
        }
        if !grew {
            break;
        }
    }
    trusted
}

fn parse_header(header: Option<&str>) -> Option<(&str, &str)> {
    let header = header?.trim();
    if header.len() > MAX_HEADER_LEN {
        return None;
    }
    let (encoded, signature) = header.split_once('.')?;
    if signature.contains('.') || !is_b64url(encoded) || !is_b64url(signature) {
        return None;
    }
    Some((encoded, signature))
}

fn decode_envelope(encoded: &str) -> Option<Envelope> {
    let bytes = b64url_decode(encoded)?;
    let envelope: Envelope = serde_json::from_slice(&bytes).ok()?;
    envelope_well_formed(&envelope).then_some(envelope)
}

fn initial_keys(
    input: &VerifyInput<'_>,
    envelope: &Envelope,
) -> Result<(BTreeMap<String, String>, bool), Failure> {
    if let Some(anchor) = input.anchor {
        if anchor
            .deployment_id
            .as_deref()
            .is_some_and(|deployment| deployment != envelope.tenant_id)
        {
            return Err(Failure::DeploymentMismatch);
        }
        let keys = anchor
            .keys
            .iter()
            .map(|key| (key.kid.clone(), key.public_key.clone()))
            .collect();
        return Ok((keys, false));
    }
    let candidate = match (input.typ, input.first_use_key) {
        (Typ::Bootstrap, Some(candidate)) => candidate,
        _ => return Err(Failure::NoTrustAnchor),
    };
    if !public_key_well_formed(candidate) || !self_consistent(&candidate.kid, &candidate.public_key)
    {
        return Err(Failure::NoTrustAnchor);
    }
    if input
        .expected_deployment
        .is_some_and(|deployment| deployment != envelope.tenant_id)
    {
        return Err(Failure::DeploymentMismatch);
    }
    let keys = BTreeMap::from([(candidate.kid.clone(), candidate.public_key.clone())]);
    Ok((keys, true))
}

fn check_claims(input: &VerifyInput<'_>, envelope: &Envelope) -> Result<(), Failure> {
    if envelope.exp < envelope.iat || envelope.exp - envelope.iat > MAX_LIFETIME_SECONDS {
        return Err(Failure::MalformedEnvelope);
    }
    if envelope.iat > input.now_seconds.saturating_add(CLOCK_SKEW_SECONDS) {
        return Err(Failure::NotYetValid);
    }
    if input.now_seconds > envelope.exp.saturating_add(CLOCK_SKEW_SECONDS) {
        return Err(Failure::Expired);
    }
    if let Some(expected) = input.expected_nonce
        && envelope.nonce.as_deref() != Some(expected)
    {
        return Err(Failure::NonceMismatch);
    }
    if let Some(expected) = input.expected_user_id
        && envelope.user_id != expected
    {
        return Err(Failure::UserMismatch);
    }
    Ok(())
}

fn announced_key(announced: &RecoveryAnnouncement) -> PublicKey {
    PublicKey {
        kid: announced.kid.clone(),
        public_key: announced.public_key.clone(),
    }
}

fn rotated_recovery(
    tenant_id: &str,
    pinned: &PublicKey,
    announced: &RecoveryAnnouncement,
) -> Option<PublicKey> {
    let (Some(endorsed_by), Some(sig)) = (&announced.endorsed_by, &announced.sig) else {
        return None;
    };
    if *endorsed_by != pinned.kid || announced.kid == pinned.kid {
        return None;
    }
    let link = Link {
        kid: announced.kid.clone(),
        public_key: announced.public_key.clone(),
        endorsed_by: endorsed_by.clone(),
        sig: sig.clone(),
    };
    verified_domain_link(
        RECOVERY_ROTATION_DOMAIN,
        tenant_id,
        &link,
        &pinned.public_key,
    )
    .then(|| announced_key(announced))
}

fn next_recovery(
    tenant_id: &str,
    pinned: Option<&PublicKey>,
    announced: Option<&RecoveryAnnouncement>,
    signing_kids: &[&str],
) -> Option<PublicKey> {
    match (pinned, announced) {
        (pinned, None) => pinned.cloned(),
        (Some(pinned), Some(announced)) => {
            rotated_recovery(tenant_id, pinned, announced).or_else(|| Some(pinned.clone()))
        }
        (None, Some(announced)) => (!signing_kids.contains(&announced.kid.as_str())
            && self_consistent(&announced.kid, &announced.public_key))
        .then(|| announced_key(announced)),
    }
}

fn next_anchor(
    envelope: &Envelope,
    signer_key: &str,
    pinned_recovery: Option<&PublicKey>,
    previous_keys: &[PublicKey],
) -> TrustAnchor {
    let current = PublicKey {
        kid: envelope.kid.clone(),
        public_key: signer_key.to_string(),
    };
    let signer_only = BTreeMap::from([(envelope.kid.clone(), signer_key.to_string())]);
    let mut keys = vec![current];
    if let Some(next) = envelope.next.as_ref()
        && next.kid != envelope.kid
        && verified_link(&envelope.tenant_id, next, &signer_only)
    {
        keys.push(PublicKey {
            kid: next.kid.clone(),
            public_key: next.public_key.clone(),
        });
    }
    let signing_kids: Vec<&str> = keys
        .iter()
        .chain(previous_keys)
        .map(|key| key.kid.as_str())
        .collect();
    let recovery = next_recovery(
        &envelope.tenant_id,
        pinned_recovery,
        envelope.recovery.as_ref(),
        &signing_kids,
    );
    TrustAnchor {
        v: ANCHOR_VERSION,
        deployment_id: Some(envelope.tenant_id.clone()),
        keys,
        user_id: Some(envelope.user_id.clone()),
        pinned_from: None,
        issued_at: envelope.iat,
        retired_enrollments: Vec::new(),
        recovery,
    }
}

pub(crate) fn verify(input: &VerifyInput<'_>) -> Result<Verified, Failure> {
    let (encoded, signature) = parse_header(input.header).ok_or(Failure::MalformedHeader)?;
    let envelope = decode_envelope(encoded).ok_or(Failure::MalformedEnvelope)?;
    if envelope.typ != input.typ.as_str() {
        return Err(Failure::WrongType);
    }
    let (initial, pinned_now) = initial_keys(input, &envelope)?;
    let pinned_recovery = input.anchor.and_then(|anchor| anchor.recovery.as_ref());
    let trusted = extend_trust(
        &envelope.tenant_id,
        initial,
        envelope.chain.as_deref().unwrap_or(&[]),
        pinned_recovery,
    );
    let signer_key = trusted
        .get(&envelope.kid)
        .cloned()
        .ok_or(Failure::UnknownKey)?;
    if !verify_bytes(&signer_key, signature, encoded.as_bytes()) {
        return Err(Failure::BadSignature);
    }
    if sha256_hex(input.raw_body) != envelope.body_sha256 {
        return Err(Failure::BodyMismatch);
    }
    check_claims(input, &envelope)?;
    let previous_keys = input
        .anchor
        .map_or(&[][..], |anchor| anchor.keys.as_slice());
    let anchor = next_anchor(&envelope, &signer_key, pinned_recovery, previous_keys);
    Ok(Verified {
        envelope,
        anchor,
        pinned_now,
    })
}

pub(crate) fn verify_retained(
    input: &VerifyInput<'_>,
    max_age_seconds: u64,
) -> Result<Verified, Failure> {
    let (encoded, _) = parse_header(input.header).ok_or(Failure::MalformedHeader)?;
    let envelope = decode_envelope(encoded).ok_or(Failure::MalformedEnvelope)?;
    if envelope.iat > input.now_seconds.saturating_add(CLOCK_SKEW_SECONDS) {
        return Err(Failure::NotYetValid);
    }
    if input.now_seconds > envelope.iat.saturating_add(max_age_seconds) {
        return Err(Failure::Expired);
    }
    verify(&VerifyInput {
        now_seconds: envelope.iat,
        ..*input
    })
}

pub(crate) fn parse_pinned_key(raw: &str) -> Option<PublicKey> {
    let trimmed = raw.trim();
    let key = match trimmed.split_once(':') {
        Some((kid, public_key)) if !trimmed.starts_with('{') => PublicKey {
            kid: kid.to_string(),
            public_key: public_key.to_string(),
        },
        _ => serde_json::from_str::<PublicKey>(trimmed).ok()?,
    };
    public_key_well_formed(&key).then_some(key)
}

pub(crate) fn public_key_from_value(value: Option<&Value>) -> Option<PublicKey> {
    let key: PublicKey = serde_json::from_value(value?.clone()).ok()?;
    public_key_well_formed(&key).then_some(key)
}

pub(crate) fn new_nonce() -> Option<String> {
    let mut bytes = [0u8; 24];
    getrandom::getrandom(&mut bytes).ok()?;
    Some(b64url_encode(&bytes))
}

#[cfg(test)]
#[path = "config_signature_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "config_signature_recovery_tests.rs"]
mod recovery_tests;
