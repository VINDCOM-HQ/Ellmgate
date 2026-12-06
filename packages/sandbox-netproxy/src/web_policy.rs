use crate::ip_filter::is_forbidden_ip;
use anyhow::{bail, Context, Result};
use ellmgate_engine_api::netproxy::NetproxyPack;
use ellmgate_web_category_pack::{
    assess, category_label, normalise_category_ids, sha256_hex, to_ascii_host, Decision,
    MissingPacks, Pack, PolicyInput, Reason, SafetyNet, MAX_PACK_BYTES,
};
use serde::Deserialize;
use std::net::IpAddr;
use std::path::{Path, PathBuf};

pub const MAX_POLICY_BYTES: u64 = 4 * 1024 * 1024;
pub const MAX_POLICY_DOMAINS: usize = 50_000;
pub const MAX_POLICY_CATEGORIES: usize = 64;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PolicyMode {
    #[default]
    Blocklist,
    Allowlist,
}

fn null_as_default<'de, D, T>(deserializer: D) -> std::result::Result<T, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Default + Deserialize<'de>,
{
    Option::<T>::deserialize(deserializer).map(Option::unwrap_or_default)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Enforcement {
    #[default]
    Enforce,
    Observe,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ManagedPolicy {
    enabled: bool,
    #[serde(default, deserialize_with = "null_as_default")]
    mode: PolicyMode,
    #[serde(default, deserialize_with = "null_as_default")]
    blocked_domains: Vec<String>,
    #[serde(default, deserialize_with = "null_as_default")]
    allowed_domains: Vec<String>,
    #[serde(default)]
    enforcement: Enforcement,
    #[serde(default, deserialize_with = "null_as_default")]
    blocked_categories: Vec<String>,
    #[serde(default)]
    threat_feed_pack: Option<serde_json::Value>,
    #[serde(default)]
    category_pack_path: Option<PathBuf>,
    #[serde(default)]
    category_pack_sha256: Option<String>,
    #[serde(default)]
    threat_feed_pack_path: Option<PathBuf>,
    #[serde(default)]
    threat_feed_pack_sha256: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WebVerdict {
    Allow,
    Deny,
    WouldDeny,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Assessment {
    pub verdict: WebVerdict,
    pub reason: Option<Reason>,
}

impl Assessment {
    fn allow() -> Self {
        Self {
            verdict: WebVerdict::Allow,
            reason: None,
        }
    }
}

#[derive(Debug, Clone)]
pub struct WebPolicy {
    enabled: bool,
    mode: PolicyMode,
    enforcement: Enforcement,
    blocked: Vec<String>,
    allowed: Vec<String>,
    categories: Vec<String>,
    safety_net: SafetyNet,
    pack: Option<Pack>,
    threat_feed: Option<Pack>,
    categories_unavailable: bool,
    threat_feed_unavailable: bool,
}

fn unbracket(value: &str) -> &str {
    value
        .strip_prefix('[')
        .and_then(|inner| inner.strip_suffix(']'))
        .unwrap_or(value)
}

fn canonical_pattern(raw: &str) -> String {
    let trimmed = raw.trim();
    match unbracket(trimmed).parse::<IpAddr>() {
        Ok(ip) => ip.to_string(),
        Err(_) => trimmed.to_string(),
    }
}

fn normalise_host(raw: &str) -> Option<String> {
    let lowered = raw.trim().to_lowercase();
    let bare = unbracket(&lowered).trim_end_matches('.');
    if bare.is_empty() {
        return None;
    }
    if let Ok(ip) = bare.parse::<IpAddr>() {
        return Some(ip.to_string());
    }
    let host = to_ascii_host(bare);
    if host.parse::<IpAddr>().is_ok() {
        return Some(bare.to_string());
    }
    Some(host)
}

pub fn is_outside_public_web(host: &str) -> bool {
    let Some(normalised) = normalise_host(host) else {
        return false;
    };
    if let Ok(ip) = normalised.parse::<IpAddr>() {
        return is_forbidden_ip(ip);
    }
    normalised == "localhost"
        || normalised.ends_with(".localhost")
        || normalised.ends_with(".local")
        || normalised.ends_with(".internal")
}

fn is_sha256_hex(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PackDigestMismatch(pub NetproxyPack);

impl std::fmt::Display for PackDigestMismatch {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "the {} file does not match its expected SHA-256 digest",
            self.0.label()
        )
    }
}

impl std::error::Error for PackDigestMismatch {}

fn read_verified_pack(path: &Path, expected_sha256: &str, pack: NetproxyPack) -> Result<Pack> {
    let label = pack.label();
    let expected = expected_sha256.trim().to_ascii_lowercase();
    if !is_sha256_hex(&expected) {
        bail!("the {label} digest is not a SHA-256 hex string");
    }
    let metadata = std::fs::symlink_metadata(path)
        .with_context(|| format!("the {label} file is not readable"))?;
    if !metadata.is_file() {
        bail!("the {label} path is not a regular file");
    }
    if metadata.len() > MAX_PACK_BYTES as u64 {
        bail!("the {label} file exceeds {MAX_PACK_BYTES} bytes");
    }
    let bytes = std::fs::read(path).with_context(|| format!("the {label} file is not readable"))?;
    if sha256_hex(&bytes) != expected {
        return Err(PackDigestMismatch(pack).into());
    }
    Pack::from_bytes(&bytes).map_err(|error| anyhow::anyhow!("the {label} is invalid: {error}"))
}

fn optional_pack(
    path: Option<&Path>,
    sha256: Option<&str>,
    pack: NetproxyPack,
) -> Result<Option<Pack>> {
    let label = pack.label();
    let sha256 = sha256.map(str::trim).filter(|value| !value.is_empty());
    match (path, sha256) {
        (None, None) => Ok(None),
        (Some(path), Some(sha256)) => {
            let text = path.to_string_lossy();
            if text.is_empty() || text.chars().any(char::is_control) {
                bail!("the {label} path is empty or contains a control character");
            }
            read_verified_pack(path, sha256, pack).map(Some)
        }
        _ => bail!("the {label} path and SHA-256 digest must be given together"),
    }
}

fn to_verdict(decision: &Decision) -> Assessment {
    match decision {
        Decision::Allow => Assessment::allow(),
        Decision::Block(reason) => Assessment {
            verdict: WebVerdict::Deny,
            reason: Some(reason.clone()),
        },
        Decision::WouldBlock(reason) => Assessment {
            verdict: WebVerdict::WouldDeny,
            reason: Some(reason.clone()),
        },
    }
}

impl WebPolicy {
    pub fn from_json(bytes: &[u8]) -> Result<Self> {
        let managed: ManagedPolicy =
            serde_json::from_slice(bytes).context("web policy is not a valid managed policy")?;
        let domain_count = managed.blocked_domains.len() + managed.allowed_domains.len();
        if domain_count > MAX_POLICY_DOMAINS {
            bail!("web policy lists too many domains ({domain_count}); max {MAX_POLICY_DOMAINS}");
        }
        if managed.blocked_categories.len() > MAX_POLICY_CATEGORIES {
            bail!("web policy lists too many categories; max {MAX_POLICY_CATEGORIES}");
        }
        let has_control = managed
            .blocked_domains
            .iter()
            .chain(managed.allowed_domains.iter())
            .chain(managed.blocked_categories.iter())
            .any(|entry| entry.bytes().any(|b| b < 0x20 || b == 0x7f));
        if has_control {
            bail!("web policy contains a domain with a control character");
        }
        let pack = optional_pack(
            managed.category_pack_path.as_deref(),
            managed.category_pack_sha256.as_deref(),
            NetproxyPack::CategoryPack,
        )?;
        let threat_feed = optional_pack(
            managed.threat_feed_pack_path.as_deref(),
            managed.threat_feed_pack_sha256.as_deref(),
            NetproxyPack::ThreatFeedPack,
        )?;
        let safety_net = SafetyNet::bundled()
            .map_err(|error| anyhow::anyhow!("the bundled safety net is invalid: {error}"))?;
        let categories: Vec<String> = normalise_category_ids(&managed.blocked_categories)
            .into_iter()
            .map(str::to_string)
            .collect();
        let threat_feed_declared = managed
            .threat_feed_pack
            .as_ref()
            .is_some_and(serde_json::Value::is_object);
        Ok(Self {
            enabled: managed.enabled,
            mode: managed.mode,
            enforcement: managed.enforcement,
            blocked: managed
                .blocked_domains
                .iter()
                .map(|entry| canonical_pattern(entry))
                .collect(),
            allowed: managed
                .allowed_domains
                .iter()
                .map(|entry| canonical_pattern(entry))
                .collect(),
            categories_unavailable: !categories.is_empty() && pack.is_none(),
            threat_feed_unavailable: threat_feed_declared && threat_feed.is_none(),
            categories,
            safety_net,
            pack,
            threat_feed,
        })
    }

    pub fn load(path: &Path) -> Result<Self> {
        let metadata = std::fs::metadata(path).context("web policy file is not readable")?;
        if !metadata.is_file() {
            bail!("web policy path is not a regular file");
        }
        if metadata.len() > MAX_POLICY_BYTES {
            bail!("web policy file exceeds {MAX_POLICY_BYTES} bytes");
        }
        let bytes = std::fs::read(path).context("web policy file is not readable")?;
        Self::from_json(&bytes)
    }

    fn input(&self) -> PolicyInput<'_> {
        PolicyInput {
            enabled: self.enabled,
            mode: match self.mode {
                PolicyMode::Blocklist => ellmgate_web_category_pack::Mode::Blocklist,
                PolicyMode::Allowlist => ellmgate_web_category_pack::Mode::Allowlist,
            },
            enforcement: match self.enforcement {
                Enforcement::Enforce => ellmgate_web_category_pack::Enforcement::Enforce,
                Enforcement::Observe => ellmgate_web_category_pack::Enforcement::Observe,
            },
            allowed_domains: &self.allowed,
            blocked_domains: &self.blocked,
            enabled_categories: &self.categories,
            safety_net: &self.safety_net,
            pack: self.pack.as_ref(),
            threat_feed: self.threat_feed.as_ref(),
        }
    }

    fn missing_packs(&self) -> MissingPacks {
        MissingPacks {
            categories: self.categories_unavailable,
            threat_feed: self.threat_feed_unavailable,
        }
    }

    pub fn assess(&self, host: &str) -> Assessment {
        if !self.enabled || is_outside_public_web(host) {
            return Assessment::allow();
        }
        match normalise_host(host) {
            Some(normalised) => {
                to_verdict(&assess(&self.input(), &normalised, self.missing_packs()))
            }
            None => Assessment::allow(),
        }
    }

    #[cfg(test)]
    pub fn with_safety_net(self, safety_net: SafetyNet) -> Self {
        Self { safety_net, ..self }
    }

    #[cfg(test)]
    pub fn blocks(&self, host: &str) -> bool {
        if !self.enabled {
            return false;
        }
        let Some(normalised) = normalise_host(host) else {
            return false;
        };
        ellmgate_web_category_pack::decide(&self.input(), &normalised) != Decision::Allow
    }

    #[cfg(test)]
    pub fn verdict(&self, host: &str) -> WebVerdict {
        self.assess(host).verdict
    }
}

fn reason_clause(reason: Option<&Reason>) -> String {
    match reason {
        Some(Reason::Category(id)) => category_label(id)
            .map(|label| format!(" (blocked category: {label})"))
            .unwrap_or_default(),
        Some(Reason::ThreatFeed) => " (listed by a threat intelligence feed)".to_string(),
        Some(Reason::UnrecognisedHost) => {
            " (it is not a host name that can be checked against the blocked categories or threat feeds)".to_string()
        }
        Some(Reason::CategoriesUnavailable | Reason::ThreatFeedUnavailable) => {
            " (its website category could not be checked because the category data is not available on this device)".to_string()
        }
        Some(Reason::CustomDomain | Reason::NotAllowlisted) | None => String::new(),
    }
}

pub fn denial_body_with(host: &str, reason: Option<&Reason>) -> String {
    let printable = !host.is_empty()
        && host.len() <= 253
        && host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b':' | b'_'));
    let named = if printable { host } else { "this host" };
    let clause = reason_clause(reason);
    format!(
        "This organisation's web access policy does not permit {named}{clause}. Do not try to reach it another way."
    )
}

pub fn forbidden_response_with(host: &str, reason: Option<&Reason>) -> Vec<u8> {
    let body = denial_body_with(host, reason);
    format!(
        "HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n{body}",
        body.len()
    )
    .into_bytes()
}

#[cfg(test)]
#[path = "web_policy_tests.rs"]
mod tests;
