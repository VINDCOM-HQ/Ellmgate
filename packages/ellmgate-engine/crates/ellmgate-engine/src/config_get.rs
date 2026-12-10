use std::path::Path;

use serde_json::{Map, Value, json};

use crate::config::{self, merge_deep};

fn hmac_verify(content: &str, signature: &str, key: &str) -> bool {
    crate::provision::hmac_verify(
        crate::provision::MacPurpose::ManagedConfig,
        content,
        signature,
        key,
    )
}

const MANAGED_CONFIG_FILE: &str = "ellmgate.json";
const MANAGED_CONFIG_SIG_FILE: &str = "ellmgate.json.sig";

pub(crate) fn log_refused_managed_config(reason: &'static str) {
    if crate::enrollment::acl::first_report(format!("managed_config:{reason}")) {
        tracing::warn!(
            event = "managed_config",
            outcome = "refused",
            reason,
            "the provisioned managed configuration was not applied"
        );
    }
}

pub(crate) fn provisioned_config(
    dir: &Path,
    bound: &crate::config_trust::Bound,
) -> Result<Value, &'static str> {
    let content = match std::fs::read_to_string(dir.join(MANAGED_CONFIG_FILE)) {
        Ok(content) => content,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(json!({})),
        Err(_) => return Err("unreadable"),
    };
    let key = crate::local_integrity::key_or_reason(dir)?;
    let signature =
        std::fs::read_to_string(dir.join(MANAGED_CONFIG_SIG_FILE)).map_err(|_| "unsigned")?;
    if !hmac_verify(&content, signature.trim(), &key) {
        return Err("signature_mismatch");
    }
    let bound_deployment = bound.deployment.as_deref().ok_or("unbound")?;
    let meta = crate::provision::read_config_meta(dir).ok_or("deployment_binding")?;
    if !crate::provision::config_bound_to(&meta, bound_deployment) {
        return Err("deployment_binding");
    }
    if !crate::provision::config_enrollment_matches(&meta, bound.enrollment.as_deref()) {
        return Err("enrollment_binding");
    }
    if !crate::provision::meta_format_supported(&meta) {
        return Err(CONFIG_FORMAT_UNSUPPORTED);
    }
    config::parse_json(&content).ok_or("unreadable")
}

pub(crate) const CONFIG_FORMAT_UNSUPPORTED: &str = "config_format_unsupported";

pub(crate) fn managed_runtime_config() -> Value {
    managed_config()
}

fn managed_config() -> Value {
    if let Some(overlay) = crate::bot_seam::hooks().managed_config() {
        return overlay;
    }
    crate::managed_overlay::managed_state().config().clone()
}

const MAX_MANAGED_CONFIG_BYTES: u64 = 16 * 1024 * 1024;

pub(crate) type ManagedReader = dyn Fn(&Path) -> Result<Option<Vec<u8>>, &'static str>;

fn read_admin_managed(path: &Path) -> Result<Option<Vec<u8>>, &'static str> {
    ellmgate_local_storage::machine_trust::read_protected_file(path, MAX_MANAGED_CONFIG_BYTES)
        .map_err(|_| "not_administrator_owned")
}

#[cfg(any(test, feature = "testing"))]
fn read_managed_for_tests(path: &Path) -> Result<Option<Vec<u8>>, &'static str> {
    match std::fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err("unreadable"),
    }
}

#[cfg(any(test, feature = "testing"))]
pub(crate) fn unprovisioned_reader(dir: &Path) -> &'static ManagedReader {
    if crate::enrollment::console::is_test_managed_dir(dir) {
        &read_managed_for_tests
    } else {
        &read_admin_managed
    }
}

#[cfg(not(any(test, feature = "testing")))]
pub(crate) fn unprovisioned_reader(_: &Path) -> &'static ManagedReader {
    &read_admin_managed
}

pub(crate) fn unprovisioned_config_with(
    dir: &Path,
    read: &ManagedReader,
) -> Result<Value, &'static str> {
    if crate::provision::is_engine_cache(dir) {
        return Err("engine_cache");
    }
    let Some(bytes) = read(&dir.join(MANAGED_CONFIG_FILE))? else {
        return Ok(json!({}));
    };
    let content = String::from_utf8(bytes).map_err(|_| "unreadable")?;
    if let Ok(signature) = std::fs::read_to_string(dir.join(MANAGED_CONFIG_SIG_FILE))
        && let Some(key) = crate::local_integrity::key(dir)
        && !hmac_verify(&content, signature.trim(), &key)
    {
        return Err("signature_mismatch");
    }
    config::parse_json(&content).ok_or("unreadable")
}

pub(crate) fn unprovisioned_config(dir: &Path) -> Value {
    unprovisioned_config_with(dir, unprovisioned_reader(dir)).unwrap_or_else(|reason| {
        log_refused_managed_config(reason);
        json!({})
    })
}

pub(crate) fn managed_permission_override() -> Option<Value> {
    managed_config().get("permission").cloned()
}

pub(crate) fn managed_permission_rules_override() -> Option<Value> {
    managed_config().get("permission_rules").cloned()
}

pub(crate) fn managed_permission_intents_override() -> Option<Value> {
    managed_config().get("permission_intents").cloned()
}

pub(crate) fn managed_agent_override() -> Option<Value> {
    managed_config().get("agent").cloned()
}

pub(crate) fn managed_agent_control(key: &str) -> Option<Value> {
    managed_config().get(key).cloned()
}

pub(crate) fn session_exports_policy() -> crate::session_export::policy::Policy {
    crate::session_export::policy::Policy::from_value(managed_config().get("sessionExports"))
}

pub(crate) fn managed_redact_tool_output_secrets() -> bool {
    managed_config()
        .get("dlp")
        .and_then(|dlp| dlp.get("redactToolOutputSecrets"))
        .and_then(Value::as_bool)
        .unwrap_or(false)
}

pub(crate) fn operational_log_export_from(managed: &Value) -> bool {
    managed
        .get("experimental")
        .and_then(|experimental| experimental.get("operationalLogExport"))
        .and_then(Value::as_bool)
        .unwrap_or(false)
}

pub(crate) fn managed_operational_log_export() -> bool {
    operational_log_export_from(&managed_config())
}

pub(crate) fn managed_only_section(key: &str) -> Option<Value> {
    crate::config_keys::MANAGED_ONLY_CONFIG_KEYS
        .contains(&key)
        .then(|| managed_config().get(key).cloned())
        .flatten()
}

pub(crate) fn managed_command_override() -> Option<Value> {
    managed_config().get("command").cloned()
}

pub(crate) fn managed_skills_config() -> Option<Value> {
    managed_config().get("skills").cloned()
}

pub(crate) fn managed_skill_paths() -> Vec<String> {
    managed_config()
        .get("skills")
        .and_then(|skills| skills.get("paths"))
        .and_then(Value::as_array)
        .map(|paths| {
            paths
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

#[cfg(test)]
pub(crate) fn managed_config_test_lock() -> &'static std::sync::Mutex<()> {
    static LOCK: std::sync::OnceLock<std::sync::Mutex<()>> = std::sync::OnceLock::new();
    LOCK.get_or_init(|| std::sync::Mutex::new(()))
}

pub fn gateway_url() -> Option<String> {
    let config = managed_config();
    let gateway = config.get("gateway")?;
    if gateway.get("enabled").and_then(Value::as_bool) == Some(false) {
        return None;
    }
    gateway
        .get("url")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|url| !url.is_empty())
        .map(str::to_string)
}

pub fn default_model() -> Option<(String, String)> {
    let config = managed_config();
    let providers = config.get("provider")?.as_object()?;
    for (provider_id, provider_config) in providers {
        if let Some(model) = provider_config
            .get("defaultModel")
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty())
        {
            return Some((provider_id.clone(), model.to_string()));
        }
        if let Some(model) = provider_config
            .get("whitelist")
            .and_then(Value::as_array)
            .and_then(|list| list.first())
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty())
        {
            return Some((provider_id.clone(), model.to_string()));
        }
        if let Some(model) = provider_config
            .get("models")
            .and_then(Value::as_object)
            .and_then(|models| models.keys().next())
            .filter(|value| !value.is_empty())
        {
            return Some((provider_id.clone(), model.clone()));
        }
    }
    None
}

fn as_object(value: &Value) -> Map<String, Value> {
    value.as_object().cloned().unwrap_or_default()
}

fn managed_field(managed: &Value, key: &str) -> Option<Value> {
    managed.get(key).cloned()
}

fn managed_compaction_locks(managed: &Value, key: &str) -> bool {
    managed
        .get("compaction")
        .and_then(|compaction| compaction.get(key))
        .is_some_and(|value| !value.is_null())
}

fn supported_memory(memory: &Value) -> Option<Value> {
    let days = memory
        .get("session_retention_days")
        .filter(|value| value.as_u64().is_some_and(|days| days > 0))?;
    Some(json!({ "session_retention_days": days }))
}

pub fn managed_local_session_retention_days() -> Option<u64> {
    managed_config()
        .get("memory")
        .and_then(supported_memory)
        .and_then(|memory| memory.get("session_retention_days").and_then(Value::as_u64))
}

pub const COMPACTION_AUTO_DISABLED_BY_ORGANISATION_FIELD: &str =
    "compactionAutoDisabledByOrganisation";

pub fn compaction_auto_disabled_by_organisation() -> bool {
    compaction_auto_disabled_in(&managed_config())
}

fn compaction_auto_disabled_in(managed: &Value) -> bool {
    managed_compaction_locks(managed, "auto")
        && managed
            .get("compaction")
            .and_then(|compaction| compaction.get("auto"))
            .and_then(Value::as_bool)
            == Some(false)
}

fn sanitize_agents(agents: &Value) -> Value {
    let Some(map) = agents.as_object() else {
        return json!({});
    };
    let kept: Map<String, Value> = map
        .iter()
        .filter(|(_, entry)| entry.get("managed") == Some(&Value::Bool(true)))
        .map(|(name, entry)| (name.clone(), entry.clone()))
        .collect();
    Value::Object(kept)
}

fn redact_config_api_keys(mut config: Map<String, Value>) -> Map<String, Value> {
    if let Some(entries) = config
        .get_mut("declarativePlugins")
        .and_then(Value::as_array_mut)
    {
        for entry in entries {
            if let Some(entry) = entry.as_object_mut() {
                entry.remove("secrets");
            }
        }
    }
    let Some(providers) = config.get("provider").and_then(Value::as_object).cloned() else {
        return config;
    };
    let mut redacted = Map::new();
    for (provider_id, provider_config) in providers {
        let Some(options) = provider_config
            .get("options")
            .and_then(Value::as_object)
            .cloned()
        else {
            redacted.insert(provider_id, provider_config);
            continue;
        };
        let api_key = options.get("apiKey").cloned();
        let encrypted = options.get("encryptedApiKey").cloned();
        let mut safe: Map<String, Value> = options
            .into_iter()
            .filter(|(key, _)| key != "apiKey" && key != "encryptedApiKey")
            .collect();
        let has_api_key = matches!(&api_key, Some(Value::String(value)) if !value.is_empty());
        let has_encrypted = matches!(&encrypted, Some(value) if !value.is_null());
        if has_api_key || has_encrypted {
            safe.insert(String::from("apiKeyPresent"), Value::Bool(true));
        }
        let mut merged = as_object(&provider_config);
        merged.insert(String::from("options"), Value::Object(safe));
        redacted.insert(provider_id, Value::Object(merged));
    }
    config.insert(String::from("provider"), Value::Object(redacted));
    config
}

pub fn config_get(directory: &str) -> Value {
    Value::Object(redact_config_api_keys(as_object(&config_get_internal(
        directory,
    ))))
}

fn reported_permission(
    local: Value,
    environment_override: Option<Value>,
    managed: Option<Value>,
) -> Value {
    if environment_override.is_some()
        && crate::enrollment::acl::first_report(String::from("permission:environment_override"))
    {
        tracing::warn!(
            event = "managed_permission",
            outcome = "ignored",
            source = "ELLMGATE_PERMISSION",
            "a local permission override is ignored while the organisation manages permissions"
        );
    }
    let narrowed = crate::managed_authority::narrowing_only(&local);
    match managed {
        Some(managed) => merge_deep(narrowed, managed),
        None => narrowed,
    }
}

pub fn config_get_internal(directory: &str) -> Value {
    config_get_with(directory, &managed_config())
}

pub(crate) fn config_get_with(directory: &str, managed: &Value) -> Value {
    let merged = config::merged_config(directory);
    let mut result = as_object(&merged);
    crate::config_keys::ignore_managed_only_keys(&mut result);
    crate::config_keys::ignore_retired_keys(&mut result);
    result.remove("formatter");

    let mut enterprise = managed.get("enterprise").map(as_object).unwrap_or_default();
    enterprise.insert(String::from("lockdown"), Value::Bool(true));
    enterprise.insert(
        String::from(COMPACTION_AUTO_DISABLED_BY_ORGANISATION_FIELD),
        Value::Bool(compaction_auto_disabled_in(managed)),
    );
    result.insert(String::from("enterprise"), Value::Object(enterprise));

    result.insert(
        String::from("mcp"),
        managed_field(managed, "mcp").unwrap_or_else(|| json!({})),
    );
    result.insert(String::from("plugin"), json!([]));
    result.insert(
        String::from("declarativePlugins"),
        managed_field(managed, "declarativePlugins").unwrap_or_else(|| json!([])),
    );
    result.insert(
        String::from("command"),
        managed_field(managed, "command").unwrap_or_else(|| json!({})),
    );
    result.insert(
        String::from("provider"),
        managed_field(managed, "provider").unwrap_or_else(|| json!({})),
    );
    for key in [
        "security",
        "skills",
        "enabled_providers",
        "disabled_providers",
        "memory",
        "webSearch",
        "memoryPolicy",
        "effortPolicy",
        "advisor",
        "dlp",
        crate::managed_log_level::LOGGING_KEY,
        crate::office_preview::DOCUMENTS_KEY,
    ] {
        match managed_field(managed, key) {
            Some(value) => {
                result.insert(key.to_string(), value);
            }
            None => {
                result.remove(key);
            }
        }
    }

    match managed.get("sessionExports") {
        Some(raw) => {
            let policy = crate::session_export::policy::Policy::from_value(Some(raw));
            result.insert(
                String::from("sessionExports"),
                serde_json::to_value(policy).unwrap_or_else(|_| json!({ "enabled": false })),
            );
        }
        None => {
            result.remove("sessionExports");
        }
    }

    let managed_agents = managed.get("agent").cloned().unwrap_or_else(|| json!({}));
    result.insert(String::from("agent"), sanitize_agents(&managed_agents));

    let mut experimental = managed
        .get("experimental")
        .map(as_object)
        .unwrap_or_default();
    for local_only in LOCAL_ONLY_EXPERIMENTAL_KEYS {
        experimental.remove(local_only);
    }
    result.insert(String::from("experimental"), Value::Object(experimental));

    let mut server = managed.get("server").map(as_object).unwrap_or_default();
    let hostname = managed
        .get("server")
        .and_then(|value| value.get("hostname"))
        .and_then(Value::as_str)
        .unwrap_or("127.0.0.1")
        .to_string();
    server.insert(String::from("hostname"), Value::String(hostname));
    result.insert(String::from("server"), Value::Object(server));

    if let Some(compaction) = managed_field(managed, "compaction") {
        result.insert(String::from("compaction"), compaction);
    }

    match result.get("memory").and_then(supported_memory) {
        Some(memory) => {
            result.insert(String::from("memory"), memory);
        }
        None => {
            result.remove("memory");
        }
    }

    let managed_permission = managed.get("permission").cloned();
    let local_permission = result
        .get("permission")
        .cloned()
        .unwrap_or_else(|| json!({}));
    let environment_override = crate::config::development_env("ELLMGATE_PERMISSION")
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok());
    result.insert(
        String::from("permission"),
        reported_permission(local_permission, environment_override, managed_permission),
    );

    for (variable, key) in [
        ("ELLMGATE_DISABLE_AUTOCOMPACT", "auto"),
        ("ELLMGATE_DISABLE_PRUNE", "prune"),
    ] {
        if crate::config::development_env(variable).is_some()
            && !managed_compaction_locks(managed, key)
        {
            let mut compaction = result.get("compaction").map(as_object).unwrap_or_default();
            compaction.insert(String::from(key), Value::Bool(false));
            result.insert(String::from("compaction"), Value::Object(compaction));
        }
    }

    crate::section_seam::apply(&mut result, managed);
    crate::config_keys::ignore_retired_keys(&mut result);

    Value::Object(result)
}

pub(crate) fn cache_dir() -> std::path::PathBuf {
    config::cache_dir()
}

const LOCAL_ONLY_EXPERIMENTAL_KEYS: [&str; 1] = ["harness"];

#[cfg(test)]
#[path = "config_get_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "config_get_local_tests.rs"]
mod local_tests;
