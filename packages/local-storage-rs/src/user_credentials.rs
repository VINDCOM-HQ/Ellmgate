use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use anyhow::{Result, anyhow};

use crate::{Binding, RecoveryPolicy, SecureStore};

pub const CREDENTIALS_DIRECTORY: &str = "credentials";
pub const SECURE_DIRECTORY: &str = crate::layout::SECURE_DIR;

fn layout_data_root() -> Option<PathBuf> {
    crate::layout::UserLayout::resolve()
        .ok()
        .map(|layout| layout.secure)
}

#[cfg(any(not(debug_assertions), test))]
fn managed_os_user() -> Option<String> {
    crate::os_account::account_name().ok()
}

#[cfg(debug_assertions)]
pub fn data_root() -> Option<PathBuf> {
    let root = layout_data_root();
    #[cfg(any(test, feature = "deny-real-data"))]
    if let Some(root) = &root {
        crate::real_data_guard::assert_not_real_user_data(root);
    }
    root
}

#[cfg(not(debug_assertions))]
pub fn data_root() -> Option<PathBuf> {
    layout_data_root()
}

#[cfg(debug_assertions)]
pub fn os_user() -> Option<String> {
    ["USER", "USERNAME"]
        .iter()
        .find_map(|name| std::env::var(name).ok().filter(|value| !value.is_empty()))
}

#[cfg(not(debug_assertions))]
pub fn os_user() -> Option<String> {
    managed_os_user()
}

pub fn app_data_root() -> Option<PathBuf> {
    data_root().and_then(|secure| secure.parent().map(Path::to_path_buf))
}

pub fn binding_for(issuer: &str, deployment: &str, user: &str) -> Result<Binding> {
    Binding::enterprise(deployment.to_string(), issuer.to_string(), user.to_string())
}

pub fn binding(issuer: &str, deployment: &str) -> Result<Binding> {
    let user = os_user().ok_or_else(|| anyhow!("operating-system user identity is unavailable"))?;
    binding_for(issuer, deployment, &user)
}

pub fn store_root(issuer: &str, deployment: &str) -> Result<PathBuf> {
    let base = data_root().ok_or_else(|| anyhow!("per-user data directory is unavailable"))?;
    Ok(base
        .join(CREDENTIALS_DIRECTORY)
        .join(binding(issuer, deployment)?.namespace()?))
}

fn recovery_policy() -> RecoveryPolicy {
    app_data_root().map_or_else(
        || RecoveryPolicy::disabled("the per-user data folder is unavailable"),
        RecoveryPolicy::user_scope,
    )
}

type StoreKey = (String, String);

fn opened_stores() -> &'static Mutex<HashMap<StoreKey, SecureStore>> {
    static STORES: OnceLock<Mutex<HashMap<StoreKey, SecureStore>>> = OnceLock::new();
    STORES.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn open(issuer: &str, deployment: &str) -> Result<SecureStore> {
    let key = (issuer.to_string(), deployment.to_string());
    if let Ok(stores) = opened_stores().lock()
        && let Some(store) = stores.get(&key)
    {
        return Ok(store.clone());
    }
    let store = SecureStore::open_recovering(
        store_root(issuer, deployment)?,
        binding(issuer, deployment)?,
        &recovery_policy(),
    )?
    .value;
    if let Ok(mut stores) = opened_stores().lock() {
        stores.insert(key, store.clone());
    }
    Ok(store)
}

#[cfg(test)]
#[path = "user_credentials_tests.rs"]
mod tests;
