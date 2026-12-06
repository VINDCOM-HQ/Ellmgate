use std::sync::Arc;

use anyhow::{Context, Result, anyhow, bail};
use ellmgate_keychain_helper_client::KeychainHelper;
use zeroize::Zeroizing;

use crate::unreadable::{UnreadableReason, unreadable};
use crate::{KeySource, SAVE_FAILED, SERVICE, VERIFY_FAILED, key_source_select};

pub(crate) trait CredentialStore: Send + Sync {
    fn load(&self, account: &str) -> Result<Option<Vec<u8>>>;
    fn store(&self, account: &str, secret: &[u8]) -> Result<()>;
    fn delete(&self, account: &str) -> Result<()>;
}

#[cfg(not(feature = "os-keystore"))]
pub(crate) const NO_OS_KEYSTORE: &str =
    "this build has no operating-system credential store; bot hosts use a key-encryption key file";

#[cfg(feature = "os-keystore")]
struct KeyringStore;

#[cfg(feature = "os-keystore")]
pub(crate) fn os_credential_store() -> Arc<dyn CredentialStore> {
    Arc::new(KeyringStore)
}

#[cfg(not(feature = "os-keystore"))]
struct NoCredentialStore;

#[cfg(not(feature = "os-keystore"))]
pub(crate) fn os_credential_store() -> Arc<dyn CredentialStore> {
    Arc::new(NoCredentialStore)
}

#[cfg(not(feature = "os-keystore"))]
impl CredentialStore for NoCredentialStore {
    fn load(&self, _: &str) -> Result<Option<Vec<u8>>> {
        bail!(NO_OS_KEYSTORE)
    }

    fn store(&self, _: &str, _: &[u8]) -> Result<()> {
        bail!(NO_OS_KEYSTORE)
    }

    fn delete(&self, _: &str) -> Result<()> {
        bail!(NO_OS_KEYSTORE)
    }
}

#[cfg(feature = "os-keystore")]
impl CredentialStore for KeyringStore {
    fn load(&self, account: &str) -> Result<Option<Vec<u8>>> {
        let entry = keyring::Entry::new(SERVICE, account)
            .context("the operating-system credential store is unavailable")?;
        match entry.get_secret() {
            Ok(secret) => Ok(Some(secret)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(error).context(
                "unlock or configure the operating-system credential store before using Ellmgate local storage",
            ),
        }
    }

    fn store(&self, account: &str, secret: &[u8]) -> Result<()> {
        let entry = keyring::Entry::new(SERVICE, account)
            .context("the operating-system credential store is unavailable")?;
        entry.set_secret(secret).context(
            "could not save the local storage encryption key in the operating-system credential store",
        )
    }

    fn delete(&self, account: &str) -> Result<()> {
        let entry = keyring::Entry::new(SERVICE, account)
            .context("the operating-system credential store is unavailable")?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(error).context(
                "could not remove the local storage encryption key from the operating-system credential store",
            ),
        }
    }
}

pub(crate) struct OsKeySource {
    pub(crate) helper: Option<KeychainHelper>,
    pub(crate) fallback: Arc<dyn CredentialStore>,
}

impl OsKeySource {
    pub(crate) fn from_environment() -> Self {
        Self {
            helper: if cfg!(target_os = "macos") {
                KeychainHelper::discover()
            } else {
                None
            },
            fallback: os_credential_store(),
        }
    }
}

impl KeySource for OsKeySource {
    fn forget(&self, account: &str) -> Result<()> {
        if let Some(helper) = &self.helper
            && helper.delete(SERVICE, account).is_ok()
        {
            return Ok(());
        }
        self.fallback.delete(account)
    }

    fn load_or_create(&self, account: &str, allow_create: bool) -> Result<Zeroizing<[u8; 32]>> {
        if let Some(helper) = &self.helper {
            match helper.load(SERVICE, account) {
                Ok(Some(secret)) => return decode_key(secret),
                Ok(None) => return create_key_with_helper(helper, account, allow_create),
                Err(_) => {}
            }
        }
        load_or_create_in(self.fallback.as_ref(), account, allow_create)
    }

    fn exists(&self, account: &str) -> Result<bool> {
        if let Some(helper) = &self.helper
            && let Ok(found) = helper.load(SERVICE, account)
        {
            return Ok(found.is_some());
        }
        Ok(self.fallback.load(account)?.is_some())
    }

    fn malformed_is_definitive(&self) -> bool {
        true
    }

    fn confirm_absence(&self) -> Result<()> {
        if let Some(helper) = &self.helper
            && helper.load(SERVICE, PROBE_ACCOUNT).is_ok()
        {
            return confirm_with_helper(helper);
        }
        confirm_in(self.fallback.as_ref())
    }
}

const LEGACY_RAW_KEY_BYTES: usize = 32;
const PROBE_ACCOUNT: &str = "ellmgate-local-storage-liveness-probe";
const ABSENCE_UNCONFIRMED: &str =
    "the operating-system credential store did not confirm that it can save and read keys";

fn probe_secret() -> Result<Zeroizing<String>> {
    Ok(encode_key(&*generate_key()?))
}

fn confirm_with_helper(helper: &KeychainHelper) -> Result<()> {
    let secret = probe_secret()?;
    helper
        .store(SERVICE, PROBE_ACCOUNT, secret.as_bytes())
        .map_err(|error| anyhow!(error).context(ABSENCE_UNCONFIRMED))?;
    let read = helper
        .load(SERVICE, PROBE_ACCOUNT)
        .map_err(|error| anyhow!(error).context(ABSENCE_UNCONFIRMED))
        .map(|found| found.map(Zeroizing::new));
    let removed = helper.delete(SERVICE, PROBE_ACCOUNT);
    if read?.as_deref().map(Vec::as_slice) != Some(secret.as_bytes()) || removed.is_err() {
        bail!(ABSENCE_UNCONFIRMED)
    }
    Ok(())
}

pub(crate) fn confirm_in(store: &dyn CredentialStore) -> Result<()> {
    let secret = probe_secret()?;
    store
        .store(PROBE_ACCOUNT, secret.as_bytes())
        .context(ABSENCE_UNCONFIRMED)?;
    let read = store
        .load(PROBE_ACCOUNT)
        .context(ABSENCE_UNCONFIRMED)
        .map(|found| found.map(Zeroizing::new));
    let removed = store.delete(PROBE_ACCOUNT);
    if read?.as_deref().map(Vec::as_slice) != Some(secret.as_bytes()) || removed.is_err() {
        bail!(ABSENCE_UNCONFIRMED)
    }
    Ok(())
}

fn create_key_with_helper(
    helper: &KeychainHelper,
    account: &str,
    allow_create: bool,
) -> Result<Zeroizing<[u8; 32]>> {
    if !allow_create {
        return Err(unreadable(UnreadableReason::KeyMissing));
    }
    let generated = generate_key()?;
    helper
        .store(SERVICE, account, encode_key(&generated).as_bytes())
        .map_err(|error| anyhow!(error).context(SAVE_FAILED))?;
    let stored = helper
        .load(SERVICE, account)
        .map_err(|error| anyhow!(error).context(VERIFY_FAILED))?
        .ok_or_else(|| anyhow!(VERIFY_FAILED))?;
    decode_written_key(stored)
}

pub(crate) fn load_or_create_in(
    store: &dyn CredentialStore,
    account: &str,
    allow_create: bool,
) -> Result<Zeroizing<[u8; 32]>> {
    match store.load(account)? {
        Some(secret) => decode_key(secret),
        None if !allow_create => Err(unreadable(UnreadableReason::KeyMissing)),
        None => {
            let generated = generate_key()?;
            store.store(account, encode_key(&generated).as_bytes())?;
            let stored = store.load(account)?.ok_or_else(|| anyhow!(VERIFY_FAILED))?;
            decode_written_key(stored)
        }
    }
}

pub(crate) fn generate_key() -> Result<Zeroizing<[u8; 32]>> {
    let mut generated = Zeroizing::new([0u8; 32]);
    getrandom::getrandom(generated.as_mut_slice())
        .map_err(|_| anyhow!("could not generate a local storage encryption key"))?;
    Ok(generated)
}

pub(crate) fn encode_key(key: &[u8; 32]) -> Zeroizing<String> {
    Zeroizing::new(hex::encode(key))
}

pub(crate) fn decode_key(secret: Vec<u8>) -> Result<Zeroizing<[u8; 32]>> {
    let secret = Zeroizing::new(secret);
    let mut key = Zeroizing::new([0u8; 32]);
    if secret.len() == LEGACY_RAW_KEY_BYTES {
        key.copy_from_slice(&secret);
        return Ok(key);
    }
    let encoded = secret.trim_ascii();
    hex::decode_to_slice(encoded, key.as_mut_slice())
        .map_err(|_| unreadable(UnreadableReason::KeyMalformed))?;
    Ok(key)
}

pub(crate) fn decode_written_key(secret: Vec<u8>) -> Result<Zeroizing<[u8; 32]>> {
    decode_key(secret).map_err(|_| anyhow!(VERIFY_FAILED))
}

pub(crate) fn default_key_source() -> Result<Arc<dyn KeySource>> {
    key_source_select::resolve(fallback_key_source)
}

fn fallback_key_source() -> Result<Arc<dyn KeySource>> {
    #[cfg(feature = "insecure-test-storage")]
    if let Some(source) = crate::insecure_test_storage::from_environment()? {
        return Ok(source);
    }
    Ok(Arc::new(OsKeySource::from_environment()))
}

#[cfg(all(test, not(feature = "os-keystore")))]
#[path = "os_key_source_tests.rs"]
mod tests;
