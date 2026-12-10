use std::io::Write;
use std::path::{Path, PathBuf};

use ellmgate_engine_config::{FORMAT_VERSION, ManagedConfigV2};
use serde_json::{Map, Value, json};

use crate::clock;

use super::transform::{managed_skill_name, managed_skills, transform_to_ellmgate_config};
use super::{
    CONFIG_FILE, CONFIG_META_FILE, CONFIG_SIG_FILE, DEFAULT_CONFIG_TTL_HOURS, ELLMGATE_APP_NAME,
    MODEL_PRICING_FILE, RETIRED_SECURITY_CONFIG_FILE, hmac_sign,
};

#[path = "write_stale.rs"]
mod stale;

pub(super) fn tenant_string(data: &Value, key: &str) -> Option<String> {
    data.get("tenant")
        .and_then(|tenant| tenant.get(key))
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

pub(super) fn is_symlink(path: &Path) -> bool {
    std::fs::symlink_metadata(path)
        .map(|meta| meta.file_type().is_symlink())
        .unwrap_or(false)
}

#[cfg(unix)]
pub(crate) fn secure_dir_mode(dir: &Path) {
    use std::os::unix::fs::PermissionsExt;
    let _ = std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700));
}

#[cfg(not(unix))]
pub(crate) fn secure_dir_mode(_dir: &Path) {}

#[cfg(unix)]
pub(crate) fn secure_file_mode(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
}

#[cfg(not(unix))]
pub(crate) fn secure_file_mode(_path: &Path) {}

pub(crate) fn ensure_managed_dir(dir: &Path) -> Result<(), String> {
    if is_symlink(dir) {
        return Err(format!(
            "Refusing to write: {} is a symlink.",
            dir.display()
        ));
    }
    std::fs::create_dir_all(dir)
        .map_err(|error| format!("Could not create managed config directory: {error}"))?;
    secure_dir_mode(dir);
    Ok(())
}

pub(crate) fn write_secure_file(path: &Path, contents: &str) -> Result<(), String> {
    if is_symlink(path) {
        return Err(format!(
            "Refusing to write: {} is a symlink.",
            path.display()
        ));
    }
    let written = std::fs::File::create(path).and_then(|mut file| {
        file.write_all(contents.as_bytes())?;
        file.sync_all()
    });
    written.map_err(|error| format!("Could not write {}: {error}", path.display()))?;
    secure_file_mode(path);
    Ok(())
}

fn sync_dir(dir: &Path) {
    #[cfg(unix)]
    if let Ok(handle) = std::fs::File::open(dir) {
        let _ = handle.sync_all();
    }
    #[cfg(not(unix))]
    let _ = dir;
}

pub(crate) fn meta_format_supported(meta: &Value) -> bool {
    meta.get("formatVersion").and_then(Value::as_u64) == Some(u64::from(FORMAT_VERSION))
}

fn skill_markdown(skill: &Value, name: &str) -> String {
    let description = skill
        .get("description")
        .and_then(Value::as_str)
        .unwrap_or("");
    let content = skill.get("content").and_then(Value::as_str).unwrap_or("");
    format!("---\nname: \"{name}\"\ndescription: \"{description}\"\n---\n\n{content}")
}

pub(super) fn skills_config(skills: &[Value], skills_dir: &Path) -> Result<Value, String> {
    let named = skills
        .iter()
        .map(|skill| managed_skill_name(skill).map(|name| (name, skill_markdown(skill, name))))
        .collect::<Result<Vec<(&str, String)>, String>>()?;
    let digests = crate::skill_integrity::manifest(
        named
            .iter()
            .map(|(name, markdown)| (*name, markdown.as_str())),
    );
    Ok(json!({
        "paths": [skills_dir.to_string_lossy()],
        crate::skill_integrity::DIGESTS_FIELD: digests,
    }))
}

pub(super) fn write_skill_files(skills: &[Value], dir: &Path) -> Result<PathBuf, String> {
    if !dir.is_absolute() {
        return Err(format!(
            "Refusing to write managed skills: {} is not an absolute directory.",
            dir.display()
        ));
    }
    let names = skills
        .iter()
        .map(managed_skill_name)
        .collect::<Result<Vec<&str>, String>>()?;
    let skills_dir = dir.join("skills");
    ensure_managed_dir(&skills_dir)?;
    let mut managed_dirs: std::collections::HashSet<PathBuf> = std::collections::HashSet::new();
    for (skill, name) in skills.iter().zip(names) {
        let skill_dir = skills_dir.join(name);
        ensure_managed_dir(&skill_dir)?;
        managed_dirs.insert(skill_dir.clone());
        if let Ok(resolved) = std::fs::canonicalize(&skill_dir) {
            managed_dirs.insert(resolved);
        }
        write_secure_file(&skill_dir.join("SKILL.md"), &skill_markdown(skill, name))?;
    }
    stale::prune_unmanaged_entries(&skills_dir, &managed_dirs);
    Ok(skills_dir)
}

fn remove_stale_file(dir: &Path, name: &str) -> Result<(), String> {
    match std::fs::remove_file(dir.join(name)) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.to_string()),
    }
}

pub(crate) const META_MAC_FIELD: &str = "integrityMac";

pub(crate) const CLOCK_HIGH_WATER_FIELD: &str = "clockHighWaterMs";

fn time_field(meta: &Map<String, Value>, field: &str) -> u64 {
    meta.get(field).and_then(Value::as_u64).unwrap_or(0)
}

fn latest_time_seen(previous: Option<&Map<String, Value>>, meta: &Map<String, Value>) -> u64 {
    let fields = [
        CLOCK_HIGH_WATER_FIELD,
        "bootstrappedAt",
        super::outcome::CONFIRMED_AT_FIELD,
    ];
    previous
        .into_iter()
        .chain(std::iter::once(meta))
        .flat_map(|source| fields.iter().map(move |field| time_field(source, field)))
        .max()
        .unwrap_or(0)
}

fn raw_config_meta(dir: &Path) -> Option<Value> {
    let raw = std::fs::read_to_string(dir.join(CONFIG_META_FILE)).ok()?;
    serde_json::from_str(&raw).ok()
}

fn without_mac(meta: &Map<String, Value>) -> Map<String, Value> {
    meta.iter()
        .filter(|(key, _)| key.as_str() != META_MAC_FIELD)
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect()
}

fn meta_body(meta: &Map<String, Value>) -> Option<String> {
    serde_json::to_string(&Value::Object(meta.clone())).ok()
}

pub(crate) fn read_config_meta(dir: &Path) -> Option<Value> {
    let Value::Object(stored) = raw_config_meta(dir)? else {
        return None;
    };
    let mac = stored.get(META_MAC_FIELD).and_then(Value::as_str)?;
    let meta = without_mac(&stored);
    let key = crate::local_integrity::key(dir)?;
    let body = meta_body(&meta)?;
    if super::hmac_verify(super::MacPurpose::ConfigMeta, &body, mac, &key) {
        Some(Value::Object(meta))
    } else {
        tracing::warn!(
            event = "managed_config",
            outcome = "meta_unverified",
            "the cached configuration metadata failed its integrity check, so the cache counts as stale"
        );
        None
    }
}

pub(crate) fn write_meta(dir: &Path, meta: &Map<String, Value>) -> Result<(), String> {
    let previous = match read_config_meta(dir) {
        Some(Value::Object(previous)) => Some(previous),
        _ => None,
    };
    let high_water = latest_time_seen(previous.as_ref(), meta);
    let unsigned: Map<String, Value> = without_mac(meta)
        .into_iter()
        .filter(|(key, _)| key != CLOCK_HIGH_WATER_FIELD)
        .chain([(CLOCK_HIGH_WATER_FIELD.to_string(), json!(high_water))])
        .collect();
    let body = meta_body(&unsigned).ok_or("the configuration metadata could not be encoded")?;
    let mac = crate::local_integrity::key(dir)
        .and_then(|key| hmac_sign(super::MacPurpose::ConfigMeta, &body, &key));
    let stored: Map<String, Value> = match mac {
        Some(mac) => unsigned
            .into_iter()
            .chain([(META_MAC_FIELD.to_string(), Value::String(mac))])
            .collect(),
        None => {
            tracing::warn!(
                "the device integrity key is unavailable; the configuration metadata is written unsigned and counts as stale"
            );
            unsigned
        }
    };
    let content =
        serde_json::to_string(&Value::Object(stored)).map_err(|error| error.to_string())?;
    write_secure_file(&dir.join(CONFIG_META_FILE), &content)
}

pub(crate) fn record_clock(dir: &Path, now_ms: u64) -> Result<(), String> {
    let Some(Value::Object(meta)) = read_config_meta(dir) else {
        return Ok(());
    };
    if now_ms <= time_field(&meta, CLOCK_HIGH_WATER_FIELD).saturating_add(CLOCK_RECORD_INTERVAL_MS)
    {
        return Ok(());
    }
    let observed: Map<String, Value> = meta
        .into_iter()
        .filter(|(key, _)| key != CLOCK_HIGH_WATER_FIELD)
        .chain([(CLOCK_HIGH_WATER_FIELD.to_string(), json!(now_ms))])
        .collect();
    write_meta(dir, &observed)
}

const CLOCK_RECORD_INTERVAL_MS: u64 = 10 * 60_000;

pub(super) fn confirm_config_meta(dir: &Path, now_ms: u64) -> Result<(), String> {
    let Some(Value::Object(meta)) = read_config_meta(dir) else {
        return Err(String::from(
            "the cached configuration has no readable metadata",
        ));
    };
    let confirmed: Map<String, Value> = meta
        .into_iter()
        .filter(|(key, _)| key != super::outcome::CONFIRMED_AT_FIELD)
        .chain([(
            super::outcome::CONFIRMED_AT_FIELD.to_string(),
            json!(now_ms),
        )])
        .collect();
    write_meta(dir, &confirmed)
}

pub(super) fn read_existing_hoisted_names(dir: &Path) -> Option<Vec<Value>> {
    read_config_meta(dir).and_then(|meta| {
        meta.get("hoistedMcpServerNames")
            .and_then(Value::as_array)
            .cloned()
    })
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct ConfigBinding {
    pub(crate) deployment_id: String,
    pub(crate) enrollment_id: Option<String>,
}

pub(crate) fn config_bound_to(meta: &Value, deployment_id: &str) -> bool {
    meta.get("deploymentId").and_then(Value::as_str) == Some(deployment_id)
}

pub(crate) fn config_enrollment_matches(meta: &Value, enrollment_id: Option<&str>) -> bool {
    meta.get("enrollmentId").and_then(Value::as_str) == enrollment_id
}

const CACHED_CONFIG_FILES: [&str; 9] = [
    crate::elevated_execution::grant::GRANT_FILE,
    crate::elevated_execution::grant::GRANT_SIG_FILE,
    CONFIG_FILE,
    CONFIG_SIG_FILE,
    CONFIG_META_FILE,
    MODEL_PRICING_FILE,
    RETIRED_SECURITY_CONFIG_FILE,
    "ellmgate.json.tmp",
    "ellmgate.json.sig.tmp",
];

pub(super) fn remove_cached_config_in(dir: &Path) -> anyhow::Result<()> {
    for name in CACHED_CONFIG_FILES {
        match std::fs::remove_file(dir.join(name)) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => {
                return Err(anyhow::Error::new(error)
                    .context("could not remove cached provisioned configuration"));
            }
        }
    }
    Ok(())
}

pub(crate) fn is_engine_cache(dir: &Path) -> bool {
    raw_config_meta(dir).is_some_and(|meta| {
        meta.get("bootstrappedAt").and_then(Value::as_u64).is_some()
            && meta.get("deploymentId").and_then(Value::as_str).is_some()
    })
}

pub(super) fn write_config_meta(
    dir: &Path,
    data: &Value,
    binding: &ConfigBinding,
) -> Result<(), String> {
    let tenant_id = tenant_string(data, "id");
    let ttl = data
        .get("config")
        .and_then(|config| config.get("configTtlHours"))
        .and_then(Value::as_u64)
        .or_else(|| {
            data.get("tenant")
                .and_then(|tenant| tenant.get("configTtlHours"))
                .and_then(Value::as_u64)
        })
        .or_else(|| {
            read_config_meta(dir)
                .and_then(|meta| meta.get("configTtlHours").and_then(Value::as_u64))
        })
        .unwrap_or(DEFAULT_CONFIG_TTL_HOURS);
    let version = data
        .get("config")
        .and_then(|config| config.get("version"))
        .and_then(Value::as_str);
    let existing = read_existing_hoisted_names(dir);

    let mut meta = Map::new();
    meta.insert("formatVersion".into(), json!(FORMAT_VERSION));
    meta.insert("bootstrappedAt".into(), json!(clock::now_ms()));
    meta.insert("configTtlHours".into(), json!(ttl));
    if let Some(tenant_id) = tenant_id {
        meta.insert("tenantId".into(), Value::String(tenant_id));
    }
    meta.insert(
        "deploymentId".into(),
        Value::String(binding.deployment_id.clone()),
    );
    if let Some(enrollment_id) = &binding.enrollment_id {
        meta.insert("enrollmentId".into(), Value::String(enrollment_id.clone()));
    }
    if let Some(version) = version {
        meta.insert(
            "lastAppliedVersion".into(),
            Value::String(version.to_string()),
        );
    }
    if let Some(names) = existing
        && !names.is_empty()
    {
        meta.insert("hoistedMcpServerNames".into(), Value::Array(names));
    }
    write_meta(dir, &meta)
}

pub(super) fn write_all(
    dir: &Path,
    data: &Value,
    typed: &ManagedConfigV2,
    binding: &ConfigBinding,
) -> Result<(), String> {
    let config_section = data.get("config").cloned().unwrap_or_else(|| json!({}));
    let skills = managed_skills(&config_section)?;
    ensure_managed_dir(dir)?;
    let integrity_key = crate::local_integrity::key(dir);

    let mut config = transform_to_ellmgate_config(typed, ELLMGATE_APP_NAME);
    if let Err(error) = crate::network_proxy::persist_credentials(typed.network_proxy.as_ref()) {
        tracing::warn!(event = "network_proxy", %error, "the managed proxy credentials could not be stored");
    }
    let secrets = crate::managed_secrets::take(&mut config)
        .with_audit_fingerprint(typed.audit_fingerprint.clone());
    crate::managed_secrets::persist(&secrets).map_err(|error| {
        tracing::warn!(event = "managed_secrets", %error, "the managed config secrets could not be stored");
        String::from("the managed plugin secrets could not be stored on this device")
    })?;

    let skills_dir = write_skill_files(&skills, dir)?;
    if !skills.is_empty()
        && let Some(root) = config.as_object_mut()
    {
        root.insert("skills".into(), skills_config(&skills, &skills_dir)?);
    }

    remove_stale_file(dir, RETIRED_SECURITY_CONFIG_FILE)?;

    let content = serde_json::to_string_pretty(&config).map_err(|error| error.to_string())?;

    let config_path = dir.join(CONFIG_FILE);
    let sig_path = dir.join(CONFIG_SIG_FILE);
    let tmp_config = dir.join("ellmgate.json.tmp");
    let tmp_sig = dir.join("ellmgate.json.sig.tmp");

    write_secure_file(&tmp_config, &content)?;
    match integrity_key.as_deref() {
        Some(key) => {
            let signature = hmac_sign(super::MacPurpose::ManagedConfig, &content, key)
                .ok_or("Could not sign managed config.")?;
            write_secure_file(&tmp_sig, &signature)?;
            std::fs::rename(&tmp_sig, &sig_path)
                .map_err(|error| format!("Could not persist config signature: {error}"))?;
        }
        None => {
            tracing::warn!(
                "the device integrity key is unavailable; writing the managed config unsigned"
            );
            if std::fs::symlink_metadata(&sig_path).is_ok() {
                std::fs::remove_file(&sig_path).map_err(|error| {
                    format!("Could not remove a stale config signature: {error}")
                })?;
            }
        }
    }
    std::fs::rename(&tmp_config, &config_path)
        .map_err(|error| format!("Could not persist config: {error}"))?;
    sync_dir(dir);

    match integrity_key.as_deref() {
        Some(key) => {
            if let Err(error) = crate::agents_md::write_managed(dir, typed.agents_md.as_ref(), key)
            {
                tracing::warn!(error = %error, "could not persist the assigned AGENTS.md template");
            }
        }
        None => tracing::warn!(
            "the device integrity key is unavailable; the AGENTS.md template was not refreshed"
        ),
    }

    let sandbox_entries = typed
        .sandbox
        .as_ref()
        .map_or(&[][..], |sandbox| sandbox.entries.as_slice());
    crate::sandbox::persist_state(dir, integrity_key.as_deref(), sandbox_entries, data)
        .map_err(|error| format!("Could not persist sandbox policy: {error}"))?;

    let pricing_content =
        serde_json::to_string(&typed.model_pricing).map_err(|error| error.to_string())?;
    write_secure_file(&dir.join(MODEL_PRICING_FILE), &pricing_content)?;

    write_config_meta(dir, data, binding)?;
    sync_dir(dir);
    Ok(())
}

#[cfg(test)]
#[path = "write_skills_tests.rs"]
mod skills_tests;

#[cfg(test)]
#[path = "write_retired_plugins_tests.rs"]
mod retired_plugins_tests;

#[cfg(test)]
#[path = "write_tests.rs"]
mod tests;
