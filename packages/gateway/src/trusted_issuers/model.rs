use std::collections::{BTreeMap, HashSet};

use serde::{Deserialize, Deserializer};
use serde_json::{Map, Value};

use ellmgate_engine_config::{DebugUntil, LogLevel};

use super::error::TrustSyncError;
use crate::device_policy::{
    DevicePolicy, DevicePolicyInvalid, ExemptClient, IssuerKind, PolicyMode,
};
use crate::session_policy::SessionPolicy;

pub const MAX_ISSUERS: usize = 16;
pub const MAX_KEYS: usize = 32;
pub const MAX_AUDIENCES: usize = 64;
const PRIVATE_JWK_MEMBERS: &[&str] = &["d", "p", "q", "dp", "dq", "qi", "oth", "k"];
const MAX_CLIENT_IDS: usize = 16;
const MAX_REQUIRED_CLAIMS: usize = 8;
const MAX_VALUE_LEN: usize = 256;
const MAX_URL_LEN: usize = 2048;
const WELL_KNOWN_PATH: &str = "/.well-known/openid-configuration";
const PROVIDERS: &[&str] = &["entra", "okta", "auth0", "keycloak", "oidc"];
pub const MAX_CONSOLE_ASSERTION_KEYS: usize = 4;
const ASSERTION_KID_THUMBPRINT_LEN: usize = 43;
const ASSERTION_KEY_MEMBERS: &[&str] = &["kty", "n", "e", "alg", "use", "kid"];
const ASSERTION_FIXED_MEMBERS: &[(&str, &str)] =
    &[("kty", "RSA"), ("alg", "RS256"), ("use", "sig")];
const MAX_ASSERTION_MODULUS_LEN: usize = 2048;
const MAX_ASSERTION_EXPONENT_LEN: usize = 16;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TrustedIssuersDocument {
    pub revision: String,
    pub issuers: Vec<WireIssuer>,
    #[serde(default)]
    pub session_policy: Option<WireSessionPolicy>,
    #[serde(default, deserialize_with = "present")]
    pub device_policy: Option<WireDevicePolicy>,
    #[serde(default, deserialize_with = "present")]
    pub console_assertion_keys: Option<WireConsoleAssertionKeys>,
    #[serde(default, deserialize_with = "present")]
    pub logging: Option<WireLogging>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WireLogging {
    pub level: LogLevel,
    #[serde(default, deserialize_with = "present")]
    pub debug_until: Option<DebugUntil>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WireConsoleAssertionKeys {
    pub keys: Vec<Map<String, Value>>,
}

fn present<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(deserializer).map(Some)
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WireIssuerKind {
    Local,
    Enterprise,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WireExemptClient {
    pub issuer: WireIssuerKind,
    pub client_id: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WireDevicePolicy {
    pub mode: WireDevicePolicyMode,
    pub attestation_max_age_hours: u32,
    pub exempt_clients: Vec<WireExemptClient>,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WireDevicePolicyMode {
    Enforce,
    Report,
}

impl WireDevicePolicy {
    pub fn policy(&self) -> Result<DevicePolicy, DevicePolicyInvalid> {
        let exempt: Vec<ExemptClient> = self
            .exempt_clients
            .iter()
            .map(|client| ExemptClient {
                issuer: match client.issuer {
                    WireIssuerKind::Local => IssuerKind::Local,
                    WireIssuerKind::Enterprise => IssuerKind::Enterprise,
                },
                client_id: client.client_id.clone(),
            })
            .collect();
        DevicePolicy::from_wire(
            self.attestation_max_age_hours,
            &exempt,
            match self.mode {
                WireDevicePolicyMode::Enforce => PolicyMode::Enforce,
                WireDevicePolicyMode::Report => PolicyMode::Report,
            },
        )
    }
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WireSessionPolicy {
    pub absolute_timeout_hours: u32,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WireJwks {
    pub keys: Vec<Map<String, Value>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum WireIssuer {
    Local {
        issuer: String,
        audiences: Vec<String>,
        jwks: WireJwks,
        tenant_directory_id: Option<String>,
        tenant_claim: String,
        user_id_claim: Option<String>,
        allowed_client_ids: Option<Vec<String>>,
        #[serde(default)]
        require_auth_time: bool,
    },
    Enterprise {
        provider: String,
        discovery_url: String,
        audiences: Vec<String>,
        tenant_directory_id: Option<String>,
        tenant_claim: String,
        user_id_claim: Option<String>,
        required_claims: BTreeMap<String, String>,
        #[serde(default)]
        require_auth_time: bool,
    },
}

impl WireIssuer {
    #[must_use]
    pub fn require_auth_time(&self) -> bool {
        match self {
            Self::Local {
                require_auth_time, ..
            }
            | Self::Enterprise {
                require_auth_time, ..
            } => *require_auth_time,
        }
    }

    fn identity_key(&self) -> &str {
        match self {
            Self::Local { issuer, .. } => issuer,
            Self::Enterprise { discovery_url, .. } => discovery_url,
        }
    }

    fn audiences(&self) -> &[String] {
        match self {
            Self::Local { audiences, .. } | Self::Enterprise { audiences, .. } => audiences,
        }
    }
}

fn invalid(reason: &str) -> TrustSyncError {
    TrustSyncError::Invalid(reason.to_string())
}

fn validate_revision(revision: &str) -> Result<(), TrustSyncError> {
    let hex = revision.len() == 64
        && revision
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
    hex.then_some(()).ok_or_else(|| invalid("revision"))
}

fn bounded_values(values: &[String], max: usize) -> bool {
    !values.is_empty()
        && values.len() <= max
        && values
            .iter()
            .all(|value| !value.trim().is_empty() && value.len() <= MAX_VALUE_LEN)
}

fn validate_audiences(audiences: &[String]) -> Result<(), TrustSyncError> {
    bounded_values(audiences, MAX_AUDIENCES)
        .then_some(())
        .ok_or_else(|| invalid("audiences"))
}

fn validate_keys(jwks: &WireJwks) -> Result<(), TrustSyncError> {
    if jwks.keys.is_empty() || jwks.keys.len() > MAX_KEYS {
        return Err(invalid("jwks"));
    }
    let leaks_private = jwks.keys.iter().any(|key| {
        PRIVATE_JWK_MEMBERS
            .iter()
            .any(|member| key.contains_key(*member))
    });
    if leaks_private {
        return Err(invalid("jwks carries private key material"));
    }
    Ok(())
}

fn is_assertion_kid(kid: &str) -> bool {
    kid.strip_prefix(crate::console_assertion::CONSOLE_ASSERTION_KID_PREFIX)
        .is_some_and(|thumbprint| {
            thumbprint.len() == ASSERTION_KID_THUMBPRINT_LEN
                && thumbprint
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        })
}

fn member_text<'a>(key: &'a Map<String, Value>, name: &str) -> Option<&'a str> {
    key.get(name).and_then(Value::as_str)
}

fn bounded_member(key: &Map<String, Value>, name: &str, max: usize) -> bool {
    member_text(key, name).is_some_and(|value| !value.is_empty() && value.len() <= max)
}

fn valid_assertion_key(key: &Map<String, Value>) -> bool {
    key.len() == ASSERTION_KEY_MEMBERS.len()
        && key
            .keys()
            .all(|member| ASSERTION_KEY_MEMBERS.contains(&member.as_str()))
        && ASSERTION_FIXED_MEMBERS
            .iter()
            .all(|(name, value)| member_text(key, name) == Some(*value))
        && bounded_member(key, "n", MAX_ASSERTION_MODULUS_LEN)
        && bounded_member(key, "e", MAX_ASSERTION_EXPONENT_LEN)
        && member_text(key, "kid").is_some_and(is_assertion_kid)
}

fn local_kids(issuers: &[WireIssuer]) -> Vec<&str> {
    issuers
        .iter()
        .filter_map(|issuer| match issuer {
            WireIssuer::Local { jwks, .. } => Some(jwks),
            WireIssuer::Enterprise { .. } => None,
        })
        .flat_map(|jwks| jwks.keys.iter().filter_map(|key| member_text(key, "kid")))
        .collect()
}

fn validate_console_assertion_keys(
    keys: Option<&WireConsoleAssertionKeys>,
    issuers: &[WireIssuer],
) -> Result<(), TrustSyncError> {
    let local = local_kids(issuers);
    if local
        .iter()
        .any(|kid| kid.starts_with(crate::console_assertion::CONSOLE_ASSERTION_KID_PREFIX))
    {
        return Err(invalid(
            "a local issuer key carries a console assertion kid",
        ));
    }
    let Some(keys) = keys else {
        return Ok(());
    };
    if keys.keys.is_empty() || keys.keys.len() > MAX_CONSOLE_ASSERTION_KEYS {
        return Err(invalid("console assertion key count"));
    }
    if !keys.keys.iter().all(valid_assertion_key) {
        return Err(invalid("console assertion key"));
    }
    let mut seen = HashSet::new();
    let distinct = keys
        .keys
        .iter()
        .filter_map(|key| member_text(key, "kid"))
        .all(|kid| seen.insert(kid) && !local.contains(&kid));
    distinct
        .then_some(())
        .ok_or_else(|| invalid("console assertion kid"))
}

fn parsed_url(raw: &str, reason: &str) -> Result<url::Url, TrustSyncError> {
    if raw.trim().is_empty() || raw.len() > MAX_URL_LEN {
        return Err(invalid(reason));
    }
    let url = url::Url::parse(raw).map_err(|_| invalid(reason))?;
    let web = matches!(url.scheme(), "https" | "http");
    let clean = url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none();
    (web && clean).then_some(url).ok_or_else(|| invalid(reason))
}

fn validate_local(
    issuer: &str,
    allowed_client_ids: Option<&[String]>,
) -> Result<(), TrustSyncError> {
    parsed_url(issuer, "local issuer")?;
    match allowed_client_ids {
        Some(ids) if !bounded_values(ids, MAX_CLIENT_IDS) => Err(invalid("allowed client ids")),
        _ => Ok(()),
    }
}

fn validate_enterprise(
    provider: &str,
    discovery_url: &str,
    tenant_directory_id: Option<&str>,
    required_claims: &BTreeMap<String, String>,
) -> Result<(), TrustSyncError> {
    if !PROVIDERS.contains(&provider) {
        return Err(invalid("provider"));
    }
    if !parsed_url(discovery_url, "discovery url")?
        .path()
        .ends_with(WELL_KNOWN_PATH)
    {
        return Err(invalid("discovery url"));
    }
    if tenant_directory_id.is_none_or(|tenant| uuid::Uuid::parse_str(tenant.trim()).is_err()) {
        return Err(invalid("tenant directory id"));
    }
    let claims_ok = required_claims.len() <= MAX_REQUIRED_CLAIMS
        && required_claims.iter().all(|(name, value)| {
            !name.trim().is_empty()
                && !value.trim().is_empty()
                && name.len() <= MAX_VALUE_LEN
                && value.len() <= MAX_VALUE_LEN
        });
    if !claims_ok {
        return Err(invalid("required claims"));
    }
    Ok(())
}

fn validate_entry(issuer: &WireIssuer) -> Result<(), TrustSyncError> {
    validate_audiences(issuer.audiences())?;
    match issuer {
        WireIssuer::Local {
            issuer,
            jwks,
            allowed_client_ids,
            ..
        } => {
            validate_keys(jwks)?;
            validate_local(issuer, allowed_client_ids.as_deref())
        }
        WireIssuer::Enterprise {
            provider,
            discovery_url,
            tenant_directory_id,
            required_claims,
            ..
        } => validate_enterprise(
            provider,
            discovery_url,
            tenant_directory_id.as_deref(),
            required_claims,
        ),
    }
}

impl TrustedIssuersDocument {
    #[must_use]
    pub fn session_policy(&self) -> SessionPolicy {
        self.session_policy
            .map_or_else(SessionPolicy::default, |policy| {
                SessionPolicy::from_hours(Some(policy.absolute_timeout_hours))
            })
    }

    #[must_use]
    pub fn device_policy(&self) -> DevicePolicy {
        self.device_policy
            .as_ref()
            .and_then(|policy| policy.policy().ok())
            .unwrap_or_default()
    }

    pub fn validate(&self) -> Result<(), TrustSyncError> {
        validate_revision(&self.revision)?;
        if let Some(policy) = &self.device_policy {
            policy.policy().map_err(|_| invalid("device policy"))?;
        }
        if let Some(policy) = self.session_policy {
            SessionPolicy::validated_hours(policy.absolute_timeout_hours)
                .map_err(|_| invalid("session policy"))?;
        }
        if self.issuers.is_empty() || self.issuers.len() > MAX_ISSUERS {
            return Err(invalid("issuer count"));
        }
        let mut seen = HashSet::new();
        for issuer in &self.issuers {
            if !seen.insert(issuer.identity_key()) {
                return Err(invalid("duplicate issuer"));
            }
            validate_entry(issuer)?;
        }
        validate_console_assertion_keys(self.console_assertion_keys.as_ref(), &self.issuers)
    }

    pub fn console_assertion_key_set(&self) -> Result<jsonwebtoken::jwk::JwkSet, TrustSyncError> {
        let keys = self
            .console_assertion_keys
            .as_ref()
            .map(|keys| keys.keys.clone())
            .unwrap_or_default();
        serde_json::from_value(serde_json::json!({ "keys": keys }))
            .map_err(|_| invalid("console assertion keys"))
    }
}

pub fn parse_document(bytes: &[u8]) -> Result<TrustedIssuersDocument, TrustSyncError> {
    let document: TrustedIssuersDocument = serde_json::from_slice(bytes)
        .map_err(|_| invalid("document does not match the contract"))?;
    document.validate()?;
    Ok(document)
}

#[cfg(test)]
#[path = "session_policy_wire_tests.rs"]
mod session_policy_wire_tests;

#[cfg(test)]
#[path = "device_policy_wire_tests.rs"]
mod device_policy_wire_tests;

#[cfg(test)]
#[path = "console_assertion_keys_wire_tests.rs"]
mod console_assertion_keys_wire_tests;

#[cfg(test)]
#[path = "logging_wire_tests.rs"]
mod logging_wire_tests;
