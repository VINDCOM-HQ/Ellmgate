use std::collections::HashMap;
use std::sync::OnceLock;

use base64::Engine;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use chrono::{DateTime, Duration, Utc};
use ed25519_dalek::{Signature, VerifyingKey};
use serde::{Deserialize, Serialize};

pub const PUBLIC_KEY_PEM_ENV: &str = "GATEWAY_ENTITLEMENT_PUBLIC_KEY_PEM";
pub const PUBLIC_KEYS_ENV: &str = "GATEWAY_ENTITLEMENT_PUBLIC_KEYS";
pub const TENANT_ID_ENV: &str = "GATEWAY_ENTITLEMENT_TENANT_ID";
pub const SUPPORTED_TOKEN_VERSION: u32 = 1;

const MAX_CLOCK_SKEW_SECONDS: i64 = 60;
const ED25519_SPKI_LEN: usize = 44;
const ED25519_RAW_LEN: usize = 32;
const MAX_KID_LEN: usize = 128;
const RETIRED_KEY_STATUS: &str = "retired";

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct SignedEntitlementToken {
    pub payload: String,
    pub signature: String,
    pub kid: String,
}

#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct EntitlementClaims {
    pub v: u32,
    #[serde(rename = "tenantId")]
    pub tenant_id: String,
    #[serde(rename = "deploymentId")]
    pub deployment_id: String,
    pub tier: String,
    pub modules: Vec<String>,
    pub features: HashMap<String, bool>,
    #[serde(rename = "issuedAt")]
    pub issued_at: String,
    #[serde(rename = "expiresAt")]
    pub expires_at: String,
    pub nonce: String,
}

impl EntitlementClaims {
    pub fn grants_module(&self, module_id: &str) -> bool {
        self.modules.iter().any(|m| m == module_id)
    }

    pub fn grants_feature(&self, feature: &str) -> bool {
        self.features.get(feature).copied().unwrap_or(false)
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum EntitlementError {
    BadPublicKey,
    UnknownKid,
    BadSignature,
    MalformedClaims,
    UnsupportedVersion,
    TenantMismatch,
    NotYetValid,
    Expired,
}

#[derive(Debug, PartialEq, Eq)]
pub enum EntitlementConfigError {
    BadPublicKey { kid: Option<String> },
    MalformedKeySet,
    EmptyKeySet,
    DuplicateKid(String),
    BadTenantId,
}

impl std::fmt::Display for EntitlementConfigError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::BadPublicKey { kid: Some(kid) } => write!(
                f,
                "{PUBLIC_KEYS_ENV} entry {kid} is not an Ed25519 SPKI PEM public key"
            ),
            Self::BadPublicKey { kid: None } => write!(
                f,
                "{PUBLIC_KEY_PEM_ENV} is not an Ed25519 SPKI PEM public key"
            ),
            Self::MalformedKeySet => write!(
                f,
                "{PUBLIC_KEYS_ENV} must be a JSON array of {{\"kid\",\"publicKeyPem\"}} entries or an object with a \"keys\" array"
            ),
            Self::EmptyKeySet => write!(f, "{PUBLIC_KEYS_ENV} lists no usable (non-retired) keys"),
            Self::DuplicateKid(kid) => {
                write!(f, "{PUBLIC_KEYS_ENV} lists kid {kid} more than once")
            }
            Self::BadTenantId => write!(f, "{TENANT_ID_ENV} must be the tenant UUID"),
        }
    }
}

impl std::error::Error for EntitlementConfigError {}

#[derive(Debug, Clone)]
struct PinnedKey {
    kid: Option<String>,
    key: VerifyingKey,
}

#[derive(Debug, Clone)]
pub struct PinnedKeySet {
    keys: Vec<PinnedKey>,
}

#[derive(Debug, Deserialize)]
struct KeySetEntry {
    kid: String,
    #[serde(rename = "publicKeyPem")]
    public_key_pem: String,
    #[serde(default)]
    status: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum KeySetDocument {
    List(Vec<KeySetEntry>),
    Wrapped { keys: Vec<KeySetEntry> },
}

impl PinnedKeySet {
    pub fn single(public_key_pem: &str) -> Result<Self, EntitlementConfigError> {
        let key = verifying_key_from_pem(public_key_pem)
            .ok_or(EntitlementConfigError::BadPublicKey { kid: None })?;
        Ok(Self {
            keys: vec![PinnedKey { kid: None, key }],
        })
    }

    pub fn from_json(raw: &str) -> Result<Self, EntitlementConfigError> {
        let document: KeySetDocument = serde_json::from_str(raw.trim())
            .map_err(|_| EntitlementConfigError::MalformedKeySet)?;
        let entries = match document {
            KeySetDocument::List(entries) | KeySetDocument::Wrapped { keys: entries } => entries,
        };
        let mut keys: Vec<PinnedKey> = Vec::with_capacity(entries.len());
        for entry in entries
            .into_iter()
            .filter(|entry| entry.status.as_deref() != Some(RETIRED_KEY_STATUS))
        {
            keys.push(pinned_entry(entry, &keys)?);
        }
        if keys.is_empty() {
            return Err(EntitlementConfigError::EmptyKeySet);
        }
        Ok(Self { keys })
    }

    fn merged(self, other: Self) -> Self {
        Self {
            keys: self.keys.into_iter().chain(other.keys).collect(),
        }
    }

    fn select(&self, kid: &str) -> Option<&VerifyingKey> {
        self.keys
            .iter()
            .find(|pinned| pinned.kid.as_deref() == Some(kid))
            .or_else(|| self.keys.iter().find(|pinned| pinned.kid.is_none()))
            .map(|pinned| &pinned.key)
    }
}

fn pinned_entry(
    entry: KeySetEntry,
    existing: &[PinnedKey],
) -> Result<PinnedKey, EntitlementConfigError> {
    let kid = entry.kid.trim().to_string();
    if kid.is_empty() || kid.len() > MAX_KID_LEN {
        return Err(EntitlementConfigError::MalformedKeySet);
    }
    if existing
        .iter()
        .any(|pinned| pinned.kid.as_deref() == Some(kid.as_str()))
    {
        return Err(EntitlementConfigError::DuplicateKid(kid));
    }
    let key = verifying_key_from_pem(&entry.public_key_pem).ok_or_else(|| {
        EntitlementConfigError::BadPublicKey {
            kid: Some(kid.clone()),
        }
    })?;
    Ok(PinnedKey {
        kid: Some(kid),
        key,
    })
}

fn normalize_public_key_pem(pem: &str) -> String {
    let trimmed = pem.trim();
    let unquoted = if trimmed.len() >= 2
        && ((trimmed.starts_with('"') && trimmed.ends_with('"'))
            || (trimmed.starts_with('\'') && trimmed.ends_with('\'')))
    {
        &trimmed[1..trimmed.len() - 1]
    } else {
        trimmed
    };
    unquoted
        .replace("\\r\\n", "\n")
        .replace("\\n", "\n")
        .replace("\\r", "\n")
}

fn parse_ed25519_spki_pem(pem: &str) -> Option<[u8; ED25519_RAW_LEN]> {
    let normalized = normalize_public_key_pem(pem);
    let body: String = normalized
        .lines()
        .filter(|line| !line.starts_with("-----"))
        .flat_map(|line| line.chars())
        .filter(|c| !c.is_whitespace())
        .collect();
    let der = STANDARD.decode(body).ok()?;
    let raw = match der.len() {
        ED25519_SPKI_LEN => &der[ED25519_SPKI_LEN - ED25519_RAW_LEN..],
        ED25519_RAW_LEN => &der[..],
        _ => return None,
    };
    raw.try_into().ok()
}

fn verifying_key_from_pem(pem: &str) -> Option<VerifyingKey> {
    let raw = parse_ed25519_spki_pem(pem)?;
    VerifyingKey::from_bytes(&raw).ok()
}

fn verify_signature(
    token: &SignedEntitlementToken,
    key: &VerifyingKey,
) -> Result<(), EntitlementError> {
    let signature_bytes = URL_SAFE_NO_PAD
        .decode(token.signature.as_bytes())
        .map_err(|_| EntitlementError::BadSignature)?;
    let signature =
        Signature::from_slice(&signature_bytes).map_err(|_| EntitlementError::BadSignature)?;
    key.verify_strict(token.payload.as_bytes(), &signature)
        .map_err(|_| EntitlementError::BadSignature)
}

fn decode_claims(token: &SignedEntitlementToken) -> Result<EntitlementClaims, EntitlementError> {
    let claims_bytes = URL_SAFE_NO_PAD
        .decode(token.payload.as_bytes())
        .map_err(|_| EntitlementError::MalformedClaims)?;
    serde_json::from_slice(&claims_bytes).map_err(|_| EntitlementError::MalformedClaims)
}

fn parse_instant(raw: &str) -> Result<DateTime<Utc>, EntitlementError> {
    DateTime::parse_from_rfc3339(raw)
        .map(|instant| instant.with_timezone(&Utc))
        .map_err(|_| EntitlementError::MalformedClaims)
}

fn check_validity_window(
    claims: &EntitlementClaims,
    now: DateTime<Utc>,
) -> Result<(), EntitlementError> {
    let skew = Duration::seconds(MAX_CLOCK_SKEW_SECONDS);
    let issued_at = parse_instant(&claims.issued_at)?;
    let expires_at = parse_instant(&claims.expires_at)?;
    if issued_at - skew > now {
        return Err(EntitlementError::NotYetValid);
    }
    if now - skew > expires_at {
        return Err(EntitlementError::Expired);
    }
    Ok(())
}

fn tenant_matches(claims: &EntitlementClaims, expected_tenant: Option<&str>) -> bool {
    expected_tenant.is_none_or(|tenant| claims.tenant_id.eq_ignore_ascii_case(tenant))
}

pub fn verify_entitlement_token_with(
    token: &SignedEntitlementToken,
    keys: &PinnedKeySet,
    expected_tenant: Option<&str>,
    now: DateTime<Utc>,
) -> std::result::Result<EntitlementClaims, EntitlementError> {
    let key = keys
        .select(&token.kid)
        .ok_or(EntitlementError::UnknownKid)?;
    verify_signature(token, key)?;
    let claims = decode_claims(token)?;
    if claims.v != SUPPORTED_TOKEN_VERSION {
        return Err(EntitlementError::UnsupportedVersion);
    }
    if !tenant_matches(&claims, expected_tenant) {
        return Err(EntitlementError::TenantMismatch);
    }
    check_validity_window(&claims, now)?;
    Ok(claims)
}

pub fn verify_entitlement_token(
    token: &SignedEntitlementToken,
    public_key_pem: &str,
    now: DateTime<Utc>,
) -> std::result::Result<EntitlementClaims, EntitlementError> {
    let keys = PinnedKeySet::single(public_key_pem).map_err(|_| EntitlementError::BadPublicKey)?;
    verify_entitlement_token_with(token, &keys, None, now)
}

#[derive(Debug, Clone)]
pub enum PinnedKeys {
    Unpinned,
    Pinned(PinnedKeySet),
    Invalid,
}

#[derive(Debug, Clone)]
pub struct EntitlementConfig {
    pub keys: PinnedKeys,
    pub tenant_id: Option<String>,
}

fn present(lookup: &impl Fn(&'static str) -> Option<String>, name: &'static str) -> Option<String> {
    lookup(name).filter(|value| !value.trim().is_empty())
}

fn parse_tenant_id(raw: Option<String>) -> Result<Option<String>, EntitlementConfigError> {
    raw.map(|value| {
        let trimmed = value.trim();
        uuid::Uuid::parse_str(trimmed)
            .map(|tenant| tenant.to_string())
            .map_err(|_| EntitlementConfigError::BadTenantId)
    })
    .transpose()
}

fn parse_pinned_keys(
    single_pem: Option<String>,
    key_set_json: Option<String>,
) -> Result<PinnedKeys, EntitlementConfigError> {
    let single = single_pem
        .as_deref()
        .map(PinnedKeySet::single)
        .transpose()?;
    let set = key_set_json
        .as_deref()
        .map(PinnedKeySet::from_json)
        .transpose()?;
    Ok(match (set, single) {
        (Some(set), Some(single)) => PinnedKeys::Pinned(set.merged(single)),
        (Some(keys), None) | (None, Some(keys)) => PinnedKeys::Pinned(keys),
        (None, None) => PinnedKeys::Unpinned,
    })
}

impl EntitlementConfig {
    pub fn from_lookup(
        lookup: impl Fn(&'static str) -> Option<String>,
    ) -> Result<Self, EntitlementConfigError> {
        let keys = parse_pinned_keys(
            present(&lookup, PUBLIC_KEY_PEM_ENV),
            present(&lookup, PUBLIC_KEYS_ENV),
        )?;
        let tenant_id = parse_tenant_id(present(&lookup, TENANT_ID_ENV))?;
        Ok(Self { keys, tenant_id })
    }

    pub fn unpinned() -> Self {
        Self {
            keys: PinnedKeys::Unpinned,
            tenant_id: None,
        }
    }

    fn from_env() -> Self {
        Self::from_lookup(|name| std::env::var(name).ok()).unwrap_or(Self {
            keys: PinnedKeys::Invalid,
            tenant_id: None,
        })
    }

    fn verify(
        &self,
        token: &SignedEntitlementToken,
        now: DateTime<Utc>,
    ) -> Option<Result<EntitlementClaims, EntitlementError>> {
        match &self.keys {
            PinnedKeys::Unpinned => None,
            PinnedKeys::Invalid => Some(Err(EntitlementError::BadPublicKey)),
            PinnedKeys::Pinned(keys) => Some(verify_entitlement_token_with(
                token,
                keys,
                self.tenant_id.as_deref(),
                now,
            )),
        }
    }

    fn is_pinned(&self) -> bool {
        !matches!(self.keys, PinnedKeys::Unpinned)
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum EntitlementDecision {
    Allow,
    Deny(&'static str),
}

pub fn evaluate(
    config: &EntitlementConfig,
    token: Option<&SignedEntitlementToken>,
    now: DateTime<Utc>,
) -> EntitlementDecision {
    if !config.is_pinned() {
        return EntitlementDecision::Allow;
    }
    match token.and_then(|token| config.verify(token, now)) {
        Some(Ok(_)) => EntitlementDecision::Allow,
        Some(Err(_)) => EntitlementDecision::Deny("invalid_entitlement"),
        None => EntitlementDecision::Deny("missing_entitlement"),
    }
}

pub fn verified_claims(
    config: &EntitlementConfig,
    token: Option<&SignedEntitlementToken>,
    now: DateTime<Utc>,
) -> Option<EntitlementClaims> {
    token
        .and_then(|token| config.verify(token, now))
        .and_then(Result::ok)
}

static CONFIG: OnceLock<EntitlementConfig> = OnceLock::new();

fn config() -> &'static EntitlementConfig {
    CONFIG.get_or_init(EntitlementConfig::from_env)
}

pub fn enforce(token: Option<&SignedEntitlementToken>) -> std::result::Result<(), &'static str> {
    match evaluate(config(), token, crate::clock::wall::now()) {
        EntitlementDecision::Allow => Ok(()),
        EntitlementDecision::Deny(reason) => Err(reason),
    }
}

pub fn token_grants_feature(token: Option<&SignedEntitlementToken>, feature: &str) -> bool {
    verified_claims(config(), token, crate::clock::wall::now())
        .is_some_and(|claims| claims.grants_feature(feature))
}

pub fn token_grants_module(token: Option<&SignedEntitlementToken>, module_id: &str) -> bool {
    verified_claims(config(), token, crate::clock::wall::now())
        .is_some_and(|claims| claims.grants_module(module_id))
}

#[cfg(test)]
#[path = "entitlement_tests.rs"]
mod tests;
