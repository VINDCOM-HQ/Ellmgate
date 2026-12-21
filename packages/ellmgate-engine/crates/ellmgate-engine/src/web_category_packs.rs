use std::collections::{HashMap, HashSet};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use ellmgate_engine_api::netproxy::NetproxyPack;
use ellmgate_web_category_pack::{MAX_PACK_BYTES, Pack, normalise_category_ids, sha256_hex};
use serde_json::Value;

const PACK_DIR: &str = "web-categories";
const PACK_EXTENSION: &str = "pack";
const PACK_PATH: &str = "/api/v1/device/web-category-packs";
const RETRY_AFTER_FAILURE: Duration = Duration::from_secs(60);
const STATE_EXTENSION: &str = "state";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(crate) enum PackKind {
    Categories,
    ThreatFeed,
}

impl PackKind {
    const ALL: [Self; 2] = [Self::Categories, Self::ThreatFeed];

    fn name(self) -> &'static str {
        match self {
            Self::Categories => "categories",
            Self::ThreatFeed => "threat-feed",
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Categories => "web category pack",
            Self::ThreatFeed => "threat feed pack",
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct KindState {
    pub current: Option<String>,
    pub previous: Option<String>,
}

impl KindState {
    fn hashes(&self) -> impl Iterator<Item = &str> {
        [self.current.as_deref(), self.previous.as_deref()]
            .into_iter()
            .flatten()
    }

    fn advanced_to(&self, sha256: &str) -> Self {
        if self.current.as_deref() == Some(sha256) {
            return self.clone();
        }
        Self {
            current: Some(sha256.to_string()),
            previous: self.current.clone(),
        }
    }
}

#[derive(Clone, Debug)]
pub(crate) struct VerifiedPack {
    pub pack: Arc<Pack>,
    pub path: PathBuf,
    pub sha256: String,
}

#[derive(Clone, Debug)]
pub(crate) enum PackState {
    NotNeeded,
    Ready(VerifiedPack),
    Previous(VerifiedPack),
    Unavailable,
}

impl PackState {
    pub(crate) fn ready(&self) -> Option<&VerifiedPack> {
        match self {
            Self::Ready(verified) | Self::Previous(verified) => Some(verified),
            _ => None,
        }
    }

    #[cfg(test)]
    pub(crate) fn is_previous(&self) -> bool {
        matches!(self, Self::Previous(_))
    }

    pub(crate) fn is_unavailable(&self) -> bool {
        matches!(self, Self::Unavailable)
    }
}

#[derive(Clone, Debug)]
pub(crate) struct ResolvedPacks {
    pub categories: PackState,
    pub threat_feed: PackState,
}

impl ResolvedPacks {
    pub(crate) fn none() -> Self {
        Self {
            categories: PackState::NotNeeded,
            threat_feed: PackState::NotNeeded,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct PackNeeds {
    pub categories: Option<Option<String>>,
    pub threat_feed: Option<Option<String>>,
}

pub(crate) fn is_sha256_hex(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn declared_sha(policy: &Value, key: &str) -> Option<String> {
    policy
        .get(key)
        .and_then(|pack| pack.get("sha256"))
        .and_then(Value::as_str)
        .map(|sha| sha.trim().to_ascii_lowercase())
        .filter(|sha| is_sha256_hex(sha))
}

fn declares_object(policy: &Value, key: &str) -> bool {
    policy.get(key).is_some_and(Value::is_object)
}

pub(crate) fn enabled_categories(policy: &Value) -> Vec<String> {
    let raw: Vec<String> = policy
        .get("blockedCategories")
        .and_then(Value::as_array)
        .map(|entries| {
            entries
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    normalise_category_ids(&raw)
        .into_iter()
        .map(str::to_string)
        .collect()
}

fn policy_enabled(policy: &Value) -> bool {
    policy.get("enabled").and_then(Value::as_bool) == Some(true)
}

pub(crate) fn pack_needs(policy: &Value) -> PackNeeds {
    if !policy_enabled(policy) {
        return PackNeeds {
            categories: None,
            threat_feed: None,
        };
    }
    let categories =
        (!enabled_categories(policy).is_empty()).then(|| declared_sha(policy, "categoryPack"));
    let threat_feed =
        declares_object(policy, "threatFeedPack").then(|| declared_sha(policy, "threatFeedPack"));
    PackNeeds {
        categories,
        threat_feed,
    }
}

pub(crate) fn pack_dir(managed: &Path) -> PathBuf {
    managed.join(PACK_DIR)
}

pub(crate) fn pack_path(managed: &Path, sha256: &str) -> PathBuf {
    pack_dir(managed).join(format!("{sha256}.{PACK_EXTENSION}"))
}

fn memory_cache() -> &'static Mutex<HashMap<String, Arc<Pack>>> {
    static CACHE: OnceLock<Mutex<HashMap<String, Arc<Pack>>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn failure_cache() -> &'static Mutex<HashMap<String, Instant>> {
    static FAILURES: OnceLock<Mutex<HashMap<String, Instant>>> = OnceLock::new();
    FAILURES.get_or_init(|| Mutex::new(HashMap::new()))
}

fn recently_failed(sha256: &str) -> bool {
    failure_cache()
        .lock()
        .ok()
        .and_then(|failures| failures.get(sha256).copied())
        .is_some_and(|at| at.elapsed() < RETRY_AFTER_FAILURE)
}

fn record_failure(sha256: &str) {
    if let Ok(mut failures) = failure_cache().lock() {
        failures.insert(sha256.to_string(), Instant::now());
    }
}

fn clear_failure(sha256: &str) {
    if let Ok(mut failures) = failure_cache().lock() {
        failures.remove(sha256);
    }
}

fn remembered(sha256: &str) -> Option<Arc<Pack>> {
    memory_cache()
        .lock()
        .ok()
        .and_then(|cache| cache.get(sha256).cloned())
}

fn remember(sha256: &str, pack: Arc<Pack>) {
    if let Ok(mut cache) = memory_cache().lock() {
        cache.insert(sha256.to_string(), pack);
    }
}

fn forget_except(keep: &[&str]) {
    if let Ok(mut cache) = memory_cache().lock() {
        cache.retain(|sha256, _| keep.contains(&sha256.as_str()));
    }
}

fn forget(sha256: &str) {
    if let Ok(mut cache) = memory_cache().lock() {
        cache.remove(sha256);
    }
}

#[cfg(test)]
pub(crate) fn is_remembered(sha256: &str) -> bool {
    remembered(sha256).is_some()
}

pub(crate) fn evict(managed: &Path, sha256: &str) {
    forget(sha256);
    if is_sha256_hex(sha256) {
        let path = pack_path(managed, sha256);
        if is_regular_file(&path) {
            let _ = std::fs::remove_file(&path);
        }
    }
}

const fn policy_digest_key(pack: NetproxyPack) -> &'static str {
    match pack {
        NetproxyPack::CategoryPack => "categoryPackSha256",
        NetproxyPack::ThreatFeedPack => "threatFeedPackSha256",
    }
}

pub(crate) fn evict_rejected_by_proxy_in(
    managed: Option<&Path>,
    policy: &Value,
    pack: NetproxyPack,
) {
    let key = policy_digest_key(pack);
    let Some(sha256) = policy
        .get(key)
        .and_then(Value::as_str)
        .filter(|sha| is_sha256_hex(sha))
    else {
        return;
    };
    match managed {
        Some(managed) => evict(managed, sha256),
        None => forget(sha256),
    }
    tracing::warn!(
        pack = key,
        "the network proxy rejected a web category pack whose digest did not match; it will be downloaded again"
    );
}

pub(crate) fn verify_bytes(bytes: &[u8], sha256: &str) -> Result<Pack, String> {
    if bytes.len() > MAX_PACK_BYTES {
        return Err("the web category pack is too large".to_string());
    }
    if sha256_hex(bytes) != sha256 {
        return Err("the web category pack does not match its expected SHA-256 digest".to_string());
    }
    Pack::from_bytes(bytes).map_err(|error| format!("the web category pack is invalid: {error}"))
}

fn is_regular_file(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|meta| meta.file_type().is_file())
}

pub(crate) fn load_cached(managed: &Path, sha256: &str) -> Option<VerifiedPack> {
    let path = pack_path(managed, sha256);
    if !is_regular_file(&path) {
        return None;
    }
    let pack = match remembered(sha256) {
        Some(pack) => pack,
        None => {
            let bytes = std::fs::read(&path).ok()?;
            match verify_bytes(&bytes, sha256) {
                Ok(pack) => {
                    let shared = Arc::new(pack);
                    remember(sha256, Arc::clone(&shared));
                    shared
                }
                Err(error) => {
                    tracing::warn!(%error, "a cached web category pack failed verification and was removed");
                    let _ = std::fs::remove_file(&path);
                    return None;
                }
            }
        }
    };
    Some(VerifiedPack {
        pack,
        path,
        sha256: sha256.to_string(),
    })
}

#[cfg(unix)]
fn secure_mode(path: &Path, mode: u32) {
    use std::os::unix::fs::PermissionsExt;
    let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode));
}

#[cfg(not(unix))]
fn secure_mode(_path: &Path, _mode: u32) {}

fn ensure_pack_dir(managed: &Path) -> Result<PathBuf, String> {
    let dir = pack_dir(managed);
    if std::fs::symlink_metadata(&dir).is_ok_and(|meta| meta.file_type().is_symlink()) {
        return Err("the web category pack directory is a symlink".to_string());
    }
    std::fs::create_dir_all(&dir)
        .map_err(|error| format!("could not create the web category pack directory: {error}"))?;
    secure_mode(&dir, 0o700);
    Ok(dir)
}

fn temporary_name(sha256: &str) -> String {
    let mut nonce = [0u8; 8];
    let suffix = getrandom::getrandom(&mut nonce)
        .map(|_| hex::encode(nonce))
        .unwrap_or_else(|_| std::process::id().to_string());
    format!(".{sha256}.{suffix}.tmp")
}

pub(crate) fn store(managed: &Path, sha256: &str, bytes: &[u8]) -> Result<VerifiedPack, String> {
    let pack = verify_bytes(bytes, sha256)?;
    let dir = ensure_pack_dir(managed)?;
    let temporary = dir.join(temporary_name(sha256));
    let written = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary)
        .and_then(|mut file| {
            secure_mode(&temporary, 0o600);
            file.write_all(bytes)?;
            file.sync_all()
        });
    if let Err(error) = written {
        let _ = std::fs::remove_file(&temporary);
        return Err(format!("could not write the web category pack: {error}"));
    }
    let path = pack_path(managed, sha256);
    if let Err(error) = std::fs::rename(&temporary, &path) {
        let _ = std::fs::remove_file(&temporary);
        return Err(format!("could not store the web category pack: {error}"));
    }
    secure_mode(&path, 0o600);
    let shared = Arc::new(pack);
    remember(sha256, Arc::clone(&shared));
    clear_failure(sha256);
    Ok(VerifiedPack {
        pack: shared,
        path,
        sha256: sha256.to_string(),
    })
}

fn state_path(managed: &Path, kind: PackKind) -> PathBuf {
    pack_dir(managed).join(format!("{}.{STATE_EXTENSION}", kind.name()))
}

fn state_cache() -> &'static Mutex<HashMap<PathBuf, KindState>> {
    static STATES: OnceLock<Mutex<HashMap<PathBuf, KindState>>> = OnceLock::new();
    STATES.get_or_init(|| Mutex::new(HashMap::new()))
}

fn state_hash(value: &Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .filter(|sha| is_sha256_hex(sha))
        .map(str::to_string)
}

fn read_state_file(path: &Path) -> KindState {
    if !is_regular_file(path) {
        return KindState::default();
    }
    std::fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .map(|value| KindState {
            current: state_hash(&value, "current"),
            previous: state_hash(&value, "previous"),
        })
        .unwrap_or_default()
}

pub(crate) fn read_state(managed: &Path, kind: PackKind) -> KindState {
    let path = state_path(managed, kind);
    if let Some(cached) = state_cache()
        .lock()
        .ok()
        .and_then(|states| states.get(&path).cloned())
    {
        return cached;
    }
    let state = read_state_file(&path);
    if let Ok(mut states) = state_cache().lock() {
        states.insert(path, state.clone());
    }
    state
}

fn write_state(managed: &Path, kind: PackKind, state: &KindState) -> Result<(), String> {
    let dir = ensure_pack_dir(managed)?;
    let body = serde_json::json!({ "current": state.current, "previous": state.previous });
    let temporary = dir.join(temporary_name(kind.name()));
    let written = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary)
        .and_then(|mut file| {
            secure_mode(&temporary, 0o600);
            file.write_all(body.to_string().as_bytes())?;
            file.sync_all()
        });
    let path = state_path(managed, kind);
    let renamed = written.and_then(|()| std::fs::rename(&temporary, &path));
    if let Err(error) = renamed {
        let _ = std::fs::remove_file(&temporary);
        return Err(format!("could not record the {}: {error}", kind.label()));
    }
    if let Ok(mut states) = state_cache().lock() {
        states.insert(path, state.clone());
    }
    Ok(())
}

pub(crate) fn mark_verified(managed: &Path, kind: PackKind, sha256: &str) {
    let state = read_state(managed, kind);
    let advanced = state.advanced_to(sha256);
    if advanced == state {
        return;
    }
    if let Err(error) = write_state(managed, kind, &advanced) {
        tracing::warn!(%error, "the last verified web category pack could not be recorded");
    }
}

fn fallback_hashes(managed: &Path) -> Vec<String> {
    PackKind::ALL
        .into_iter()
        .flat_map(|kind| {
            read_state(managed, kind)
                .hashes()
                .map(str::to_string)
                .collect::<Vec<_>>()
        })
        .collect()
}

fn previous_verified(
    managed: &Path,
    kind: PackKind,
    declared: Option<&str>,
) -> Option<VerifiedPack> {
    read_state(managed, kind)
        .hashes()
        .filter(|sha| Some(*sha) != declared)
        .find_map(|sha| load_cached(managed, sha))
}

pub(crate) fn prune(managed: &Path, keep: &[&str]) {
    forget_except(keep);
    let Ok(entries) = std::fs::read_dir(pack_dir(managed)) else {
        return;
    };
    let state_suffix = format!(".{STATE_EXTENSION}");
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let kept = name
            .strip_suffix(&format!(".{PACK_EXTENSION}"))
            .is_some_and(|sha| keep.contains(&sha));
        let is_state = !name.starts_with('.') && name.ends_with(&state_suffix);
        let is_file = entry.file_type().is_ok_and(|kind| kind.is_file());
        if is_file && !kept && !is_state {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

#[path = "web_category_packs_download.rs"]
mod download;
pub(crate) use download::{Source, download};

pub(crate) async fn fetch_and_store(
    client: &reqwest::Client,
    source: &Source,
    managed: &Path,
    sha256: &str,
) -> Result<VerifiedPack, String> {
    let outcome = match download(client, source, sha256).await {
        Ok(bytes) => store(managed, sha256, &bytes),
        Err(error) => Err(error),
    };
    if outcome.is_err() {
        record_failure(sha256);
    }
    outcome
}

fn wanted_hashes(needs: &PackNeeds) -> Vec<(PackKind, String)> {
    [
        (PackKind::Categories, &needs.categories),
        (PackKind::ThreatFeed, &needs.threat_feed),
    ]
    .into_iter()
    .filter_map(|(kind, need)| need.clone().flatten().map(|sha| (kind, sha)))
    .collect()
}

async fn obtain(
    client: &reqwest::Client,
    source: &Source,
    managed: &Path,
    kind: PackKind,
    sha256: &str,
) -> Result<(), String> {
    let verified = match load_cached(managed, sha256) {
        Some(verified) => verified,
        None => fetch_and_store(client, source, managed, sha256).await?,
    };
    mark_verified(managed, kind, &verified.sha256);
    Ok(())
}

fn kept_hashes(managed: &Path, wanted: &[(PackKind, String)]) -> Vec<String> {
    wanted
        .iter()
        .map(|(_, sha)| sha.clone())
        .chain(fallback_hashes(managed))
        .collect()
}

pub(crate) async fn sync(
    client: &reqwest::Client,
    source: &Source,
    managed: &Path,
    policy: Option<&Value>,
) -> Result<(), String> {
    let needs = policy.map(pack_needs).unwrap_or(PackNeeds {
        categories: None,
        threat_feed: None,
    });
    let wanted = wanted_hashes(&needs);
    let before = kept_hashes(managed, &wanted);
    forget_except(&before.iter().map(String::as_str).collect::<Vec<_>>());
    let mut failures: Vec<String> = Vec::new();
    for (kind, sha256) in &wanted {
        if let Err(error) = obtain(client, source, managed, *kind, sha256).await {
            failures.push(error);
        }
    }
    if !failures.is_empty() {
        return Err(failures.join("; "));
    }
    let keep = kept_hashes(managed, &wanted);
    prune(
        managed,
        &keep.iter().map(String::as_str).collect::<Vec<_>>(),
    );
    Ok(())
}

pub(crate) async fn sync_after_provision(client: &reqwest::Client, policy: Option<&Value>) {
    let (Some(source), Some(managed)) = (
        Source::from_enrolment(),
        crate::enrollment::console::provisioned_dir(),
    ) else {
        return;
    };
    if let Err(error) = sync(client, &source, &managed, policy).await {
        tracing::warn!(%error, "web category packs could not be refreshed; the last verified pack stays in use where it still matches the policy");
    }
}

fn fetch_blocking(managed: &Path, sha256: &str) -> Option<VerifiedPack> {
    if recently_failed(sha256) {
        return None;
    }
    let source = Source::from_enrolment()?;
    let managed = managed.to_path_buf();
    let sha = sha256.to_string();
    let fetched = std::thread::Builder::new()
        .name("web-category-pack".into())
        .spawn(move || {
            let runtime = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .map_err(|error| error.to_string())?;
            runtime.block_on(async {
                let client = crate::network_proxy::builder()
                    .map_err(|error| error.to_string())?
                    .build()
                    .map_err(|error| error.to_string())?;
                fetch_and_store(&client, &source, &managed, &sha).await
            })
        })
        .ok()?
        .join()
        .ok()?;
    match fetched {
        Ok(verified) => Some(verified),
        Err(error) => {
            record_failure(sha256);
            tracing::warn!(%error, "web category pack is not available on this device");
            None
        }
    }
}

fn warn_previous_once(kind: PackKind, declared: Option<&str>, in_use: &str) {
    static WARNED: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    let key = format!("{}:{}:{in_use}", kind.name(), declared.unwrap_or("none"));
    let first = WARNED
        .get_or_init(|| Mutex::new(HashSet::new()))
        .lock()
        .map(|mut warned| warned.insert(key))
        .unwrap_or(true);
    if first {
        tracing::warn!(
            pack = kind.name(),
            in_use,
            "the {} named by the policy is not available on this device; web access is enforced with the previous verified version until it can be downloaded",
            kind.label()
        );
    }
}

fn declared_pack(managed: &Path, sha256: Option<&str>, fetch: bool) -> Option<VerifiedPack> {
    let sha256 = sha256?;
    load_cached(managed, sha256)
        .or_else(|| fetch.then(|| fetch_blocking(managed, sha256)).flatten())
}

fn resolve_one(
    kind: PackKind,
    need: Option<Option<String>>,
    managed: Option<&Path>,
    fetch: bool,
) -> PackState {
    let Some(declared) = need else {
        return PackState::NotNeeded;
    };
    let Some(managed) = managed else {
        return PackState::Unavailable;
    };
    if let Some(verified) = declared_pack(managed, declared.as_deref(), fetch) {
        mark_verified(managed, kind, &verified.sha256);
        return PackState::Ready(verified);
    }
    match previous_verified(managed, kind, declared.as_deref()) {
        Some(previous) => {
            warn_previous_once(kind, declared.as_deref(), &previous.sha256);
            PackState::Previous(previous)
        }
        None => PackState::Unavailable,
    }
}

pub(crate) fn resolve_in(managed: Option<&Path>, policy: &Value, fetch: bool) -> ResolvedPacks {
    let needs = pack_needs(policy);
    ResolvedPacks {
        categories: resolve_one(PackKind::Categories, needs.categories, managed, fetch),
        threat_feed: resolve_one(PackKind::ThreatFeed, needs.threat_feed, managed, fetch),
    }
}

pub(crate) fn resolve(policy: Option<&Value>) -> ResolvedPacks {
    let Some(policy) = policy else {
        return ResolvedPacks::none();
    };
    let needs = pack_needs(policy);
    if needs.categories.is_none() && needs.threat_feed.is_none() {
        return ResolvedPacks::none();
    }
    let managed = crate::enrollment::console::provisioned_dir();
    resolve_in(managed.as_deref(), policy, true)
}

#[cfg(test)]
#[path = "web_category_packs_tests.rs"]
mod tests;
