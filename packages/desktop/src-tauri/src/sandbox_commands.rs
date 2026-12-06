use std::collections::BTreeSet;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

const STATE_FILENAME: &str = ".sandbox-state.json";
const MAX_ALLOW_HOSTS: usize = 100;
const MAX_ALLOW_PATHS: usize = 100;
const MAX_HOST_LEN: usize = 253;
const MAX_PATH_LEN: usize = 4096;
const MAX_STATE_FILE_BYTES: u64 = 1024 * 1024;

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SandboxSpec {
    pub mode: String,
    pub allow_network: bool,
    pub allow_hosts: Vec<String>,
    pub allow_paths: Vec<String>,
}

impl SandboxSpec {
    fn default_off() -> Self {
        Self {
            mode: "off".to_string(),
            allow_network: true,
            allow_hosts: Vec::new(),
            allow_paths: Vec::new(),
        }
    }
}

#[derive(Debug, Serialize, Deserialize, Clone, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SandboxEntry {
    pub scope: String,
    pub scope_id: String,
    pub spec: SandboxSpec,
}

#[derive(Debug, Serialize, Clone, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SandboxResolution {
    pub spec: SandboxSpec,
    pub enforced: bool,
    pub enforced_by: Option<String>,
    pub enforced_by_detail: Option<String>,
}

#[derive(Debug, Serialize, Clone, Copy, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum SandboxUnavailableReason {
    AdapterNotInstalled,
    UnsupportedPlatform,
}

#[derive(Debug, Serialize, Clone, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SandboxStatus {
    pub resolution: SandboxResolution,
    pub local_preference: Option<SandboxSpec>,
    pub adapter_available: bool,
    pub adapter_name: Option<String>,
    pub unavailable_reason: Option<SandboxUnavailableReason>,
}

#[derive(Debug, Default, Deserialize, Serialize, Clone)]
struct StoredState {
    #[serde(default)]
    entries: Vec<SandboxEntry>,
    #[serde(default, rename = "updatedAt")]
    updated_at: u64,
    #[serde(default, rename = "userId")]
    user_id: Option<String>,
    #[serde(default, rename = "groupIds")]
    group_ids: Vec<String>,
    #[serde(default)]
    hostname: Option<String>,
    #[serde(default, rename = "localPreference")]
    local_preference: Option<SandboxSpec>,
}

fn managed_config_dir() -> Result<PathBuf, String> {
    #[cfg(test)]
    {
        if let Ok(override_dir) = std::env::var("SANDBOX_STATE_DIR_OVERRIDE") {
            return Ok(PathBuf::from(override_dir));
        }
    }
    crate::managed_config_dir::user_managed_dir()
}

fn state_path() -> Result<PathBuf, String> {
    Ok(managed_config_dir()?.join(STATE_FILENAME))
}

fn ensure_not_symlink(path: &Path) -> Result<(), String> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_symlink() => Err("Path is a symlink".to_string()),
        Ok(_) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err("Failed to stat path".to_string()),
    }
}

fn validate_mode(mode: &str) -> Result<&'static str, String> {
    match mode {
        "off" => Ok("off"),
        "workspace" => Ok("workspace"),
        "strict" => Ok("strict"),
        _ => Err("Invalid sandbox mode (must be off, workspace, or strict)".to_string()),
    }
}

fn reject_dangerous_chars(value: &str) -> Result<(), String> {
    if value.as_bytes().contains(&0) {
        return Err("Value contains NUL byte".to_string());
    }
    if value.contains('\r') || value.contains('\n') {
        return Err("Value contains CR/LF".to_string());
    }
    Ok(())
}

fn validate_host(host: &str) -> Result<String, String> {
    let trimmed = host.trim();
    if trimmed.is_empty() {
        return Err("Host is empty".to_string());
    }
    if trimmed.len() > MAX_HOST_LEN {
        return Err("Host exceeds maximum length".to_string());
    }
    reject_dangerous_chars(trimmed)?;
    let ok = trimmed
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b':' | b'[' | b']' | b'_'));
    if !ok {
        return Err("Host contains disallowed characters".to_string());
    }
    Ok(trimmed.to_string())
}

fn validate_path(path: &str) -> Result<String, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("Path is empty".to_string());
    }
    if trimmed.len() > MAX_PATH_LEN {
        return Err("Path exceeds maximum length".to_string());
    }
    reject_dangerous_chars(trimmed)?;
    let is_unix_abs = trimmed.starts_with('/');
    let is_win_drive = trimmed.as_bytes().get(1).is_some_and(|&b| b == b':')
        && trimmed
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_alphabetic())
        && trimmed
            .as_bytes()
            .get(2)
            .is_some_and(|&b| b == b'\\' || b == b'/');
    let is_win_unc = trimmed.starts_with("\\\\") || trimmed.starts_with("//");
    if !(is_unix_abs || is_win_drive || is_win_unc) {
        return Err("Path must be absolute".to_string());
    }
    if trimmed.split(['/', '\\']).any(|seg| seg == "..") {
        return Err("Path contains traversal segment".to_string());
    }
    Ok(trimmed.to_string())
}

fn validate_spec(spec: &SandboxSpec) -> Result<SandboxSpec, String> {
    let mode = validate_mode(&spec.mode)?.to_string();

    if spec.allow_hosts.len() > MAX_ALLOW_HOSTS {
        return Err("Too many allow-hosts entries".to_string());
    }
    if spec.allow_paths.len() > MAX_ALLOW_PATHS {
        return Err("Too many allow-paths entries".to_string());
    }

    let mut hosts = Vec::with_capacity(spec.allow_hosts.len());
    let mut hosts_seen: BTreeSet<String> = BTreeSet::new();
    for raw in &spec.allow_hosts {
        let v = validate_host(raw)?;
        if hosts_seen.insert(v.clone()) {
            hosts.push(v);
        }
    }

    let mut paths = Vec::with_capacity(spec.allow_paths.len());
    let mut paths_seen: BTreeSet<String> = BTreeSet::new();
    for raw in &spec.allow_paths {
        let v = validate_path(raw)?;
        if paths_seen.insert(v.clone()) {
            paths.push(v);
        }
    }

    Ok(SandboxSpec {
        mode,
        allow_network: spec.allow_network,
        allow_hosts: hosts,
        allow_paths: paths,
    })
}

fn mode_strictness(mode: &str) -> u8 {
    match mode {
        "strict" => 2,
        "workspace" => 1,
        _ => 0,
    }
}

fn scope_precedence(scope: &str) -> u8 {
    match scope {
        "hostname" => 4,
        "group" => 3,
        "user" => 2,
        _ => 1,
    }
}

fn merge_spec(a: &SandboxSpec, b: &SandboxSpec) -> SandboxSpec {
    let mode = if mode_strictness(&a.mode) >= mode_strictness(&b.mode) {
        a.mode.clone()
    } else {
        b.mode.clone()
    };
    let allow_network = a.allow_network && b.allow_network;
    let a_hosts: BTreeSet<&String> = a.allow_hosts.iter().collect();
    let b_hosts: BTreeSet<&String> = b.allow_hosts.iter().collect();
    let a_paths: BTreeSet<&String> = a.allow_paths.iter().collect();
    let b_paths: BTreeSet<&String> = b.allow_paths.iter().collect();

    let mut allow_hosts: Vec<String> = a_hosts
        .intersection(&b_hosts)
        .map(|s| (*s).clone())
        .collect();
    allow_hosts.sort();
    let mut allow_paths: Vec<String> = a_paths
        .intersection(&b_paths)
        .map(|s| (*s).clone())
        .collect();
    allow_paths.sort();

    SandboxSpec {
        mode,
        allow_network,
        allow_hosts,
        allow_paths,
    }
}

fn resolve_from_matches(
    entries: &[SandboxEntry],
    local_preference: Option<&SandboxSpec>,
) -> SandboxResolution {
    let mut applied: Vec<SandboxEntry> = entries
        .iter()
        .filter(|e| validate_spec(&e.spec).is_ok())
        .cloned()
        .collect();

    applied.sort_by(|a, b| {
        let prec = scope_precedence(&b.scope).cmp(&scope_precedence(&a.scope));
        if prec != std::cmp::Ordering::Equal {
            return prec;
        }
        mode_strictness(&b.spec.mode).cmp(&mode_strictness(&a.spec.mode))
    });

    if applied.is_empty() {
        let fallback = local_preference
            .cloned()
            .unwrap_or_else(SandboxSpec::default_off);
        return SandboxResolution {
            spec: fallback,
            enforced: false,
            enforced_by: Some("local".to_string()),
            enforced_by_detail: None,
        };
    }

    let first_spec = applied[0].spec.clone();
    let merged = applied
        .iter()
        .skip(1)
        .fold(first_spec, |acc, e| merge_spec(&acc, &e.spec));
    let top_scope = applied[0].scope.clone();
    let top_detail = applied[0].scope_id.clone();

    let final_spec = if let Some(pref) = local_preference {
        if mode_strictness(&pref.mode) > mode_strictness(&merged.mode) {
            merge_spec(&merged, pref)
        } else {
            merged
        }
    } else {
        merged
    };

    SandboxResolution {
        spec: final_spec,
        enforced: true,
        enforced_by: Some(top_scope),
        enforced_by_detail: Some(top_detail),
    }
}

const STATE_SCHEMA_VERSION: u32 = 1;

#[derive(Debug, Serialize, Deserialize)]
struct SignedEnvelope<T> {
    #[serde(rename = "_version")]
    version: u32,
    #[serde(rename = "_state")]
    state: T,
    #[serde(rename = "_sig")]
    sig: String,
}

#[derive(Debug, Serialize)]
struct SignedBody<'a, T> {
    version: u32,
    state: &'a T,
}

#[cfg(not(test))]
fn read_signing_key() -> Option<String> {
    ellmgate_local_storage::device_key::integrity_key_hex()
}

#[cfg(test)]
fn read_signing_key() -> Option<String> {
    Some(ellmgate_local_storage::device_key::subkey_hex(
        &TEST_DEVICE_ROOT,
        ellmgate_local_storage::device_key::Purpose::ManagedConfigIntegrity,
    ))
}

#[cfg(test)]
const TEST_DEVICE_ROOT: [u8; 32] = [7u8; 32];

fn compute_hmac(body: &str, key: &str) -> String {
    ellmgate_local_storage::device_key::purpose_mac_hex(
        key,
        ellmgate_local_storage::device_key::MacPurpose::SandboxState,
        body,
    )
    .unwrap_or_default()
}

fn timing_safe_eq(a: &str, b: &str) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.as_bytes().iter().zip(b.as_bytes().iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn serialise_body(state: &StoredState) -> Result<String, String> {
    serde_json::to_string(&SignedBody {
        version: STATE_SCHEMA_VERSION,
        state,
    })
    .map_err(|_| "Failed to serialise sandbox state body".to_string())
}

fn integrity_failure(reason: &str) {
    crate::engine_audit::record(
        ellmgate_engine_api::client_audit::ClientAuditKind::IntegrityFailure,
        Some(reason),
    );
}

fn read_state() -> StoredState {
    let Ok(path) = state_path() else {
        return StoredState::default();
    };
    if ensure_not_symlink(&path).is_err() {
        return StoredState::default();
    }
    let metadata = match fs::metadata(&path) {
        Ok(m) => m,
        Err(_) => return StoredState::default(),
    };
    if metadata.len() > MAX_STATE_FILE_BYTES {
        integrity_failure("sandbox_state_oversized");
        return StoredState::default();
    }
    let body = match fs::read_to_string(&path) {
        Ok(b) => b,
        Err(_) => return StoredState::default(),
    };

    let envelope: SignedEnvelope<StoredState> = match serde_json::from_str(&body) {
        Ok(e) => e,
        Err(_) => {
            integrity_failure("sandbox_state_unreadable");
            return StoredState::default();
        }
    };

    if envelope.version != STATE_SCHEMA_VERSION {
        integrity_failure("sandbox_state_schema_mismatch");
        return StoredState::default();
    }

    let key = read_signing_key();
    match key {
        None => {
            if !envelope.sig.is_empty() {
                integrity_failure("sandbox_state_signature_without_key");
                return StoredState::default();
            }
            envelope.state
        }
        Some(k) => {
            let body_text = match serialise_body(&envelope.state) {
                Ok(b) => b,
                Err(_) => return StoredState::default(),
            };
            let expected = compute_hmac(&body_text, &k);
            if expected.is_empty() || !timing_safe_eq(&expected, &envelope.sig) {
                integrity_failure("sandbox_state_hmac_mismatch");
                return StoredState::default();
            }
            envelope.state
        }
    }
}

fn write_state_atomic(state: &StoredState) -> Result<(), String> {
    let dir = managed_config_dir()?;
    ensure_not_symlink(&dir)?;
    fs::create_dir_all(&dir).map_err(|_| "Failed to create managed config dir".to_string())?;

    let final_path = state_path()?;
    ensure_not_symlink(&final_path)?;

    let tmp_path = dir.join(format!(".{STATE_FILENAME}.tmp"));
    ensure_not_symlink(&tmp_path)?;

    let body_text = serialise_body(state)?;
    let sig = match read_signing_key() {
        Some(k) => compute_hmac(&body_text, &k),
        None => String::new(),
    };

    let envelope = SignedEnvelope {
        version: STATE_SCHEMA_VERSION,
        state,
        sig,
    };
    let envelope_text = serde_json::to_string(&envelope)
        .map_err(|_| "Failed to serialise sandbox envelope".to_string())?;

    {
        let mut f = fs::File::create(&tmp_path)
            .map_err(|_| "Failed to create temp sandbox state file".to_string())?;
        f.write_all(envelope_text.as_bytes())
            .map_err(|_| "Failed to write sandbox state".to_string())?;
        f.flush()
            .map_err(|_| "Failed to flush sandbox state".to_string())?;

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&tmp_path, fs::Permissions::from_mode(0o600));
        }
    }

    fs::rename(&tmp_path, &final_path).map_err(|e| {
        let _ = fs::remove_file(&tmp_path);
        format!("Failed to rename sandbox state: {}", e.kind())
    })?;
    Ok(())
}

struct AdapterProbe {
    name: &'static str,
    installed: bool,
}

#[cfg(target_os = "linux")]
fn platform_adapter() -> Option<AdapterProbe> {
    let installed = ["/usr/bin/bwrap", "/usr/local/bin/bwrap"]
        .iter()
        .any(|candidate| Path::new(candidate).exists());
    Some(AdapterProbe {
        name: "bwrap",
        installed,
    })
}

#[cfg(target_os = "macos")]
fn platform_adapter() -> Option<AdapterProbe> {
    Some(AdapterProbe {
        name: "sandbox-exec",
        installed: Path::new("/usr/bin/sandbox-exec").exists(),
    })
}

#[cfg(target_os = "windows")]
fn platform_adapter() -> Option<AdapterProbe> {
    let installed = ellmgate_local_storage::release_engine::current_client_executable()
        .map(|mut exe| {
            exe.pop();
            exe.push("ellmgate-sandbox.exe");
            exe.exists()
        })
        .unwrap_or(false);
    Some(AdapterProbe {
        name: "ellmgate-sandbox.exe",
        installed,
    })
}

#[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "windows")))]
fn platform_adapter() -> Option<AdapterProbe> {
    None
}

fn probe_adapter() -> SandboxStatusProbe {
    probe_from(platform_adapter())
}

fn probe_from(adapter: Option<AdapterProbe>) -> SandboxStatusProbe {
    match adapter {
        None => SandboxStatusProbe {
            available: false,
            name: None,
            reason: Some(SandboxUnavailableReason::UnsupportedPlatform),
        },
        Some(AdapterProbe {
            name,
            installed: true,
        }) => SandboxStatusProbe {
            available: true,
            name: Some(name.to_string()),
            reason: None,
        },
        Some(AdapterProbe {
            name,
            installed: false,
        }) => SandboxStatusProbe {
            available: false,
            name: Some(name.to_string()),
            reason: Some(SandboxUnavailableReason::AdapterNotInstalled),
        },
    }
}

struct SandboxStatusProbe {
    available: bool,
    name: Option<String>,
    reason: Option<SandboxUnavailableReason>,
}

pub fn read_local_preference_mode() -> Option<String> {
    let state = read_state();
    state
        .local_preference
        .and_then(|p| validate_mode(&p.mode).ok().map(|m| m.to_string()))
}

fn build_status(state: &StoredState, probe: SandboxStatusProbe) -> SandboxStatus {
    let resolution = resolve_from_matches(&state.entries, state.local_preference.as_ref());
    SandboxStatus {
        resolution,
        local_preference: state.local_preference.clone(),
        adapter_available: probe.available,
        adapter_name: probe.name,
        unavailable_reason: probe.reason,
    }
}

#[tauri::command]
#[specta::specta]
pub async fn sandbox_status(_app: AppHandle) -> Result<SandboxStatus, crate::ipc_error::IpcError> {
    let unavailable =
        crate::ipc_error::IpcError::because(crate::ipc_error::IpcErrorCode::SandboxUnavailable);
    let state = tokio::task::spawn_blocking(read_state)
        .await
        .map_err(unavailable)?;
    let probe = tokio::task::spawn_blocking(probe_adapter).await.map_err(
        crate::ipc_error::IpcError::because(crate::ipc_error::IpcErrorCode::SandboxUnavailable),
    )?;
    Ok(build_status(&state, probe))
}

#[tauri::command]
#[specta::specta]
pub async fn sandbox_set_local_preference(
    _app: AppHandle,
    spec: Option<SandboxSpec>,
) -> Result<SandboxStatus, crate::ipc_error::IpcError> {
    let validated = match spec {
        Some(s) => Some(
            validate_spec(&s).map_err(crate::ipc_error::IpcError::because(
                crate::ipc_error::IpcErrorCode::InvalidRequest,
            ))?,
        ),
        None => None,
    };

    let status = tokio::task::spawn_blocking(move || -> Result<SandboxStatus, String> {
        let mut state = read_state();
        state.local_preference = validated;
        write_state_atomic(&state)?;
        let probe = probe_adapter();
        Ok(build_status(&state, probe))
    })
    .await
    .map_err(crate::ipc_error::IpcError::because(
        crate::ipc_error::IpcErrorCode::SandboxUnavailable,
    ))?
    .map_err(crate::ipc_error::IpcError::because(
        crate::ipc_error::IpcErrorCode::SandboxUnavailable,
    ))?;

    Ok(status)
}

#[cfg(test)]
#[path = "sandbox_commands_tests.rs"]
mod tests;
