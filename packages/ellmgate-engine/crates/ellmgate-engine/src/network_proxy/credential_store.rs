#[cfg(not(any(test, feature = "testing")))]
use std::sync::OnceLock;

use ellmgate_local_storage::SecureStore;
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use super::Credentials;

const STORE_BINDING: &str = "network-proxy-credentials-v1";
const KEY: [&str; 1] = ["managed-proxy"];

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Stored {
    url: String,
    username: String,
    password: String,
}

#[cfg(not(any(test, feature = "testing")))]
fn store() -> anyhow::Result<SecureStore> {
    static STORE: OnceLock<SecureStore> = OnceLock::new();
    if let Some(store) = STORE.get() {
        return Ok(store.clone());
    }
    let binding = ellmgate_local_storage::Binding::local(String::from(STORE_BINDING))?;
    let store = crate::storage_recovery::open(
        crate::storage::data_dir().join("network-proxy"),
        binding,
        "network-proxy",
    )?;
    let _ = STORE.set(store.clone());
    Ok(STORE.get().cloned().unwrap_or(store))
}

#[cfg(any(test, feature = "testing"))]
fn store() -> anyhow::Result<SecureStore> {
    crate::test_store::thread_store("network-proxy", STORE_BINDING, [0x5a; 32])
}

pub(super) fn save(url: &str, credentials: &Credentials) -> anyhow::Result<()> {
    let stored = Zeroizing::new(Stored {
        url: url.to_string(),
        username: credentials.username.clone(),
        password: credentials.password.to_string(),
    });
    store()?.write_json(&KEY, &*stored)
}

pub(super) fn clear() -> anyhow::Result<()> {
    store()?.remove(&KEY)
}

pub(super) fn load(url: &str) -> Option<Credentials> {
    let stored = Zeroizing::new(store().ok()?.read_json::<Stored>(&KEY).ok()??);
    (stored.url == url).then(|| Credentials {
        username: stored.username.clone(),
        password: Zeroizing::new(stored.password.clone()),
    })
}

impl zeroize::Zeroize for Stored {
    fn zeroize(&mut self) {
        self.password.zeroize();
        self.username.zeroize();
    }
}
