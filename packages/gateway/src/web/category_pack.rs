use std::fmt;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use ellmgate_web_category_pack::{ENTRY_SIZE, MAX_PACK_BYTES, Pack, SafetyNet, sha256_hex};
use moka::future::Cache;
use serde::Deserialize;

use crate::admin::{AdminClient, ThreatFeedPackRef};
use crate::web::error::{Unavailability, WebError};

pub const CATEGORY_PACK_DIR_ENV: &str = "GATEWAY_WEB_CATEGORY_PACK_DIR";
const BUNDLED_PACK: &[u8] = include_bytes!("../../../web-categories/pack/categories.pack");
const BUNDLED_MANIFEST: &[u8] = include_bytes!("../../../web-categories/pack/manifest.json");
pub const PACK_FILE: &str = "categories.pack";
pub const MANIFEST_FILE: &str = "manifest.json";
pub const SUPPORTED_MANIFEST_FORMAT: u16 = 1;
const THREAT_FEED_CACHE_BYTES: u64 = 256 * 1024 * 1024;
const MAX_MANIFEST_BYTES: u64 = 1024 * 1024;
pub const LOAD_FAILURE_TTL: std::time::Duration = std::time::Duration::from_secs(10);
const LOAD_FAILURE_CAPACITY: u64 = 1024;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    format: u16,
    version: String,
    sha256: String,
    entry_count: u64,
}

#[derive(Debug, Clone)]
pub struct BasePack {
    pub pack: Arc<Pack>,
    pub version: String,
    pub sha256: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PackLoadError {
    NotConfigured,
    Unreadable(&'static str),
    TooLarge(&'static str),
    InvalidManifest,
    UnsupportedFormat(u16),
    ChecksumMismatch,
    EntryCountMismatch,
    Corrupt(String),
}

impl fmt::Display for PackLoadError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotConfigured => write!(formatter, "no category pack is configured"),
            Self::Unreadable(file) => write!(formatter, "{file} could not be read"),
            Self::TooLarge(file) => write!(formatter, "{file} is too large"),
            Self::InvalidManifest => write!(formatter, "{MANIFEST_FILE} is not a valid manifest"),
            Self::UnsupportedFormat(format) => {
                write!(formatter, "manifest format {format} is not supported")
            }
            Self::ChecksumMismatch => write!(
                formatter,
                "{PACK_FILE} does not match the sha256 in {MANIFEST_FILE}"
            ),
            Self::EntryCountMismatch => write!(
                formatter,
                "{PACK_FILE} does not match the entry count in {MANIFEST_FILE}"
            ),
            Self::Corrupt(reason) => write!(formatter, "{reason}"),
        }
    }
}

impl std::error::Error for PackLoadError {}

pub fn pack_dir(configured: Option<&str>) -> Option<PathBuf> {
    configured
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

pub fn pack_dir_from_env() -> Option<PathBuf> {
    pack_dir(std::env::var(CATEGORY_PACK_DIR_ENV).ok().as_deref())
}

fn read_capped(path: &Path, file: &'static str, limit: u64) -> Result<Vec<u8>, PackLoadError> {
    let size = std::fs::metadata(path)
        .map_err(|_| PackLoadError::Unreadable(file))?
        .len();
    if size > limit {
        return Err(PackLoadError::TooLarge(file));
    }
    std::fs::read(path).map_err(|_| PackLoadError::Unreadable(file))
}

fn parse_manifest(manifest_bytes: &[u8]) -> Result<Manifest, PackLoadError> {
    let manifest: Manifest =
        serde_json::from_slice(manifest_bytes).map_err(|_| PackLoadError::InvalidManifest)?;
    if manifest.format != SUPPORTED_MANIFEST_FORMAT {
        return Err(PackLoadError::UnsupportedFormat(manifest.format));
    }
    Ok(manifest)
}

pub fn load_base_pack(dir: &Path) -> Result<BasePack, PackLoadError> {
    let manifest_bytes = read_capped(&dir.join(MANIFEST_FILE), MANIFEST_FILE, MAX_MANIFEST_BYTES)?;
    let manifest = parse_manifest(&manifest_bytes)?;
    let pack_limit = u64::try_from(MAX_PACK_BYTES).unwrap_or(u64::MAX);
    let bytes = read_capped(&dir.join(PACK_FILE), PACK_FILE, pack_limit)?;
    verify_base_pack(manifest, &bytes)
}

pub fn bundled_base_pack() -> Result<BasePack, PackLoadError> {
    verify_base_pack(parse_manifest(BUNDLED_MANIFEST)?, BUNDLED_PACK)
}

fn verify_base_pack(manifest: Manifest, bytes: &[u8]) -> Result<BasePack, PackLoadError> {
    let sha256 = sha256_hex(bytes);
    if sha256 != manifest.sha256.trim().to_ascii_lowercase() {
        return Err(PackLoadError::ChecksumMismatch);
    }
    let pack =
        Pack::from_bytes(bytes).map_err(|error| PackLoadError::Corrupt(error.to_string()))?;
    if u64::try_from(pack.entry_count()).ok() != Some(manifest.entry_count) {
        return Err(PackLoadError::EntryCountMismatch);
    }
    Ok(BasePack {
        pack: Arc::new(pack),
        version: manifest.version,
        sha256,
    })
}

pub fn is_sha256_hex(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

pub fn category_pack_unavailable() -> WebError {
    WebError::unavailable(Unavailability::CategoryPackUnavailable)
}

pub fn threat_feed_unavailable() -> WebError {
    WebError::unavailable(Unavailability::ThreatFeedUnavailable)
}

fn bundled_safety_net() -> SafetyNet {
    SafetyNet::bundled().unwrap_or_else(|error| {
        tracing::error!(error = %error, "bundled web category safety net is invalid");
        SafetyNet::empty()
    })
}

fn pack_weight(_hash: &String, pack: &Arc<Pack>) -> u32 {
    u32::try_from(pack.entry_count().saturating_mul(ENTRY_SIZE)).unwrap_or(u32::MAX)
}

#[derive(Clone)]
pub struct CategoryPacks {
    base: Arc<Result<BasePack, PackLoadError>>,
    safety_net: Arc<SafetyNet>,
    threat_feeds: Cache<String, Arc<Pack>>,
    failed_threat_feeds: Cache<String, ()>,
}

impl CategoryPacks {
    pub fn new(base: Result<BasePack, PackLoadError>) -> Self {
        Self {
            base: Arc::new(base),
            safety_net: Arc::new(bundled_safety_net()),
            threat_feeds: Cache::builder()
                .max_capacity(THREAT_FEED_CACHE_BYTES)
                .weigher(pack_weight)
                .build(),
            failed_threat_feeds: Cache::builder()
                .max_capacity(LOAD_FAILURE_CAPACITY)
                .time_to_live(LOAD_FAILURE_TTL)
                .build(),
        }
    }

    pub fn with_failure_ttl(self, ttl: std::time::Duration) -> Self {
        Self {
            failed_threat_feeds: Cache::builder()
                .max_capacity(LOAD_FAILURE_CAPACITY)
                .time_to_live(ttl)
                .build(),
            ..self
        }
    }

    pub fn unavailable() -> Self {
        Self::new(Err(PackLoadError::NotConfigured))
    }

    pub fn from_dir(dir: &Path) -> Self {
        let loaded = load_base_pack(dir);
        match &loaded {
            Ok(base) => tracing::info!(
                version = %base.version,
                entries = base.pack.entry_count(),
                dir = %dir.display(),
                "web category pack loaded from the configured directory"
            ),
            Err(error) => tracing::error!(
                error = %error,
                dir = %dir.display(),
                "web category pack could not be loaded; category blocking will fail closed"
            ),
        }
        Self::new(loaded)
    }

    pub fn bundled() -> Self {
        let loaded = bundled_base_pack();
        match &loaded {
            Ok(base) => tracing::info!(
                version = %base.version,
                entries = base.pack.entry_count(),
                "web category pack loaded from the gateway build"
            ),
            Err(error) => tracing::error!(
                error = %error,
                "bundled web category pack is invalid; category blocking will fail closed"
            ),
        }
        Self::new(loaded)
    }

    pub fn from_override(dir: Option<&Path>) -> Self {
        dir.map_or_else(Self::bundled, Self::from_dir)
    }

    pub fn from_env() -> Self {
        Self::from_override(pack_dir_from_env().as_deref())
    }

    pub fn base(&self) -> Result<&BasePack, &PackLoadError> {
        self.base.as_ref().as_ref()
    }

    pub fn safety_net(&self) -> Arc<SafetyNet> {
        self.safety_net.clone()
    }

    pub async fn threat_feed(
        &self,
        admin: &dyn AdminClient,
        reference: &ThreatFeedPackRef,
    ) -> Result<Arc<Pack>, WebError> {
        let expected = reference.sha256.trim().to_ascii_lowercase();
        if !is_sha256_hex(&expected) {
            tracing::warn!("threat feed pack reference is not a sha256 digest; failing closed");
            return Err(threat_feed_unavailable());
        }
        if self.failed_threat_feeds.contains_key(&expected) {
            return Err(threat_feed_unavailable());
        }
        let loaded = self
            .threat_feeds
            .try_get_with(expected.clone(), fetch_threat_feed(admin, &expected))
            .await;
        match loaded {
            Ok(pack) => Ok(pack),
            Err(error) => {
                tracing::warn!(error = %error, "threat feed pack unavailable; failing closed");
                self.failed_threat_feeds.insert(expected, ()).await;
                Err(threat_feed_unavailable())
            }
        }
    }
}

async fn fetch_threat_feed(admin: &dyn AdminClient, expected: &str) -> Result<Arc<Pack>, String> {
    let bytes = admin
        .web_category_pack(expected)
        .await
        .map_err(|error| format!("fetch failed: {error}"))?;
    if bytes.len() > MAX_PACK_BYTES {
        return Err(String::from("pack is too large"));
    }
    if sha256_hex(&bytes) != expected {
        return Err(String::from("pack does not match its sha256"));
    }
    Pack::from_bytes(&bytes)
        .map(Arc::new)
        .map_err(|error| error.to_string())
}

#[cfg(test)]
#[path = "category_pack_tests.rs"]
mod tests;
