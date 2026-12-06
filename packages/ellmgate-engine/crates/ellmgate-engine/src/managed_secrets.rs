use std::collections::{BTreeMap, HashMap};

use ellmgate_local_storage::SecureStore;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};

pub(crate) const STORED_MARKER: &str = "secretsStored";
const STORE_BINDING: &str = "managed-config-secrets-v1";
const KEY: [&str; 1] = ["managed-config-secrets"];

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Secrets {
    #[serde(default)]
    plugins: BTreeMap<String, Value>,
}

impl Secrets {
    pub(crate) fn is_empty(&self) -> bool {
        self.plugins.is_empty()
    }
}

fn plugin_identity(entry: &Value) -> String {
    let name = entry
        .get("manifest")
        .and_then(|manifest| manifest.get("name"))
        .cloned()
        .unwrap_or(Value::Null);
    let hosts = entry.get("allowedHosts").cloned().unwrap_or(Value::Null);
    hex::encode(Sha256::digest(json!([name, hosts]).to_string().as_bytes()))
}

fn has_values(secrets: &Value) -> bool {
    secrets.as_object().is_some_and(|object| !object.is_empty())
}

fn plugin_entries(config: &mut Value) -> impl Iterator<Item = (String, &mut Map<String, Value>)> {
    let mut seen: HashMap<String, usize> = HashMap::new();
    config
        .get_mut("declarativePlugins")
        .and_then(Value::as_array_mut)
        .into_iter()
        .flatten()
        .filter_map(move |entry| {
            let identity = plugin_identity(entry);
            let occurrence = seen.entry(identity.clone()).or_default();
            let key = format!("{identity}:{occurrence}");
            *occurrence += 1;
            entry.as_object_mut().map(|object| (key, object))
        })
}

pub(crate) fn take(config: &mut Value) -> Secrets {
    let plugins = plugin_entries(config)
        .filter_map(|(key, object)| {
            let values = object
                .get("secrets")
                .filter(|values| has_values(values))?
                .clone();
            object.insert(String::from("secrets"), json!({}));
            object.insert(STORED_MARKER.to_string(), json!(true));
            Some((key, values))
        })
        .collect();
    Secrets { plugins }
}

pub(crate) fn merge(mut config: Value, secrets: &Secrets) -> Value {
    for (key, object) in plugin_entries(&mut config) {
        if object.remove(STORED_MARKER).is_none() {
            continue;
        }
        if let Some(values) = secrets.plugins.get(&key) {
            object.insert(String::from("secrets"), values.clone());
        }
    }
    config
}

#[cfg(not(any(test, feature = "testing")))]
fn store() -> anyhow::Result<SecureStore> {
    static STORE: std::sync::OnceLock<SecureStore> = std::sync::OnceLock::new();
    if let Some(store) = STORE.get() {
        return Ok(store.clone());
    }
    let binding = ellmgate_local_storage::Binding::local(String::from(STORE_BINDING))?;
    let store = crate::storage_recovery::open(
        crate::storage::data_dir().join("managed-secrets"),
        binding,
        "managed-secrets",
    )?;
    let _ = STORE.set(store.clone());
    Ok(STORE.get().cloned().unwrap_or(store))
}

#[cfg(all(feature = "testing", not(test)))]
fn store() -> anyhow::Result<SecureStore> {
    crate::test_store::thread_store("managed-secrets", STORE_BINDING, [0x6b; 32])
}

#[cfg(test)]
thread_local! {
    static UNAVAILABLE: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

#[cfg(test)]
pub(crate) fn make_store_unavailable(unavailable: bool) {
    UNAVAILABLE.with(|flag| flag.set(unavailable));
}

#[cfg(test)]
fn store() -> anyhow::Result<SecureStore> {
    if UNAVAILABLE.with(std::cell::Cell::get) {
        anyhow::bail!("the managed secret store is unavailable");
    }
    crate::test_store::thread_store("managed-secrets", STORE_BINDING, [0x6b; 32])
}

pub(crate) fn persist(secrets: &Secrets) -> anyhow::Result<()> {
    let store = store()?;
    if secrets.is_empty() {
        store.remove(&KEY)
    } else {
        store.write_json(&KEY, secrets)
    }
}

pub(crate) fn load() -> Secrets {
    store()
        .ok()
        .and_then(|store| store.read_json::<Secrets>(&KEY).ok().flatten())
        .unwrap_or_default()
}

#[cfg(test)]
#[path = "managed_secrets_tests.rs"]
mod tests;
