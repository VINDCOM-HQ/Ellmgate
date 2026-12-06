use ellmgate_local_storage::SecureStore;

pub const DESKTOP_ISSUER: &str = "ellmgate-desktop-credentials";
pub const DESKTOP_DEPLOYMENT: &str = "desktop";
const SIGN_IN_KEY: [&str; 2] = ["tokens", "sign-in"];
const UNAVAILABLE: &str = "the per-user credential store is unavailable";

fn write_sign_in(store: &SecureStore, data: &[u8]) -> Result<(), String> {
    if data.is_empty() {
        return Err("cannot store empty credential data".to_string());
    }
    store
        .write_bytes(&SIGN_IN_KEY, data)
        .map_err(|_| UNAVAILABLE.to_string())
}

fn load_sign_in(store: &SecureStore) -> Result<Option<Vec<u8>>, String> {
    store
        .read_bytes(&SIGN_IN_KEY)
        .map_err(|_| UNAVAILABLE.to_string())
}

fn remove_sign_in(store: &SecureStore) -> Result<(), String> {
    store
        .remove(&SIGN_IN_KEY)
        .map_err(|_| UNAVAILABLE.to_string())
}

#[cfg(not(test))]
fn user_store() -> Result<SecureStore, String> {
    ellmgate_local_storage::user_credentials::open(DESKTOP_ISSUER, DESKTOP_DEPLOYMENT)
        .map_err(|_| UNAVAILABLE.to_string())
}

#[cfg(test)]
fn user_store() -> Result<SecureStore, String> {
    static STORE: std::sync::OnceLock<Result<SecureStore, String>> = std::sync::OnceLock::new();
    STORE
        .get_or_init(|| {
            let root = std::env::temp_dir()
                .join(format!(
                    "ellmgate-desktop-credential-test-{}",
                    std::process::id()
                ))
                .join("secure");
            ellmgate_local_storage::Binding::local("test-user".to_string())
                .and_then(|binding| SecureStore::open_with_key(root, binding, [7; 32]))
                .map_err(|_| UNAVAILABLE.to_string())
        })
        .clone()
}

pub(crate) fn store_sign_in(data: &[u8]) -> Result<(), String> {
    write_sign_in(&user_store()?, data)
}

pub(crate) fn read_sign_in() -> Result<Option<Vec<u8>>, String> {
    load_sign_in(&user_store()?)
}

pub(crate) fn delete_sign_in() -> Result<(), String> {
    remove_sign_in(&user_store()?)
}

#[cfg(test)]
#[path = "credential_store_tests.rs"]
mod tests;
