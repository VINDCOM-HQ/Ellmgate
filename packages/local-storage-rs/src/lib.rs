use std::fs::{File, OpenOptions};
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use anyhow::{Context, Result, anyhow, bail};
use serde::Serialize;
use serde::de::DeserializeOwned;
use sha2::{Digest, Sha256};

#[cfg(unix)]
pub mod account_home;
pub mod bwrap_probe;
pub mod device_key;
mod in_use_lock;
mod input_error;
#[cfg(feature = "insecure-test-storage")]
mod insecure_test_storage;
pub mod installer_keyvault;
mod kek_envelope;
pub mod kek_file;
mod kek_file_platform;
#[cfg(any(target_os = "linux", test))]
mod kek_file_policy;
mod key_source_select;
pub mod layout;
pub mod login_shell;
pub mod machine_attestation;
#[cfg(unix)]
pub mod machine_log_helper;
pub mod machine_trust;
pub mod managed_paths;
pub mod os_account;
mod os_key_source;
mod private_fs;
pub mod privilege;
#[cfg(target_os = "windows")]
pub mod process_job;
#[cfg(unix)]
pub mod provided_key;
pub mod real_data_guard;
mod record_locks;
mod record_version;
pub mod recovery;
mod recovery_absence;
pub mod recovery_notice;
mod recovery_probe;
mod recovery_quarantine;
mod recovery_sweep;
pub mod release_engine;
pub mod release_executable;
#[cfg(any(target_os = "windows", test))]
mod replace_retry;
mod row_store;
pub mod scratch_file;
pub mod sidecar_env;
#[cfg(test)]
pub(crate) mod test_env_lock;
#[cfg(all(test, unix))]
pub(crate) mod test_executable;
pub mod unreadable;
pub mod user_credentials;
pub mod user_runtime;
#[cfg(target_os = "windows")]
mod windows_acl;

pub use input_error::{StorageInputError, is_input_error};
pub use key_source_select::{KeySourceSelection, configure_key_source};
pub use recovery::{CredentialDisposition, Recovered, Recovery, RecoveryPolicy, RecoveryRefused};
pub use row_store::RowStoreMaterial;
pub use unreadable::{UnreadableReason, is_unavailable, unreadable_reason};

use input_error::input_error;

#[cfg(feature = "insecure-test-storage")]
pub use insecure_test_storage::{
    KEY_DIR_ENV as INSECURE_TEST_STORAGE_KEY_DIR_ENV, active as insecure_test_storage_active,
};

const MAGIC: &[u8; 8] = b"ELMGST01";
const ACCOUNT_MARKER: &str = ".account";
const KEY_LOCK_FILE: &str = ".key.lock";
const GENERATION_DOMAIN: &[u8] = b"ellmgate.local-storage.generation.v1";
const SERVICE: &str = "com.ellmgate.local-storage";
const MISSING_KEY: &str = "the encryption key for existing local storage is missing from the operating-system credential store";
const SAVE_FAILED: &str =
    "could not save the local storage encryption key in the operating-system credential store";
const VERIFY_FAILED: &str =
    "could not verify the local storage encryption key in the operating-system credential store";
const ZERO_KEY: &str = "refusing an all-zero local storage encryption key; nothing was changed";
const INVALID_KEY: &str =
    "the operating-system credential store contains an invalid Ellmgate storage key";

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Binding {
    Enterprise {
        tenant_id: String,
        issuer: String,
        subject: String,
    },
    Local {
        os_user: String,
    },
}

impl Binding {
    pub fn enterprise(tenant_id: String, issuer: String, subject: String) -> Result<Self> {
        validate_identity("tenant_id", &tenant_id)?;
        validate_identity("issuer", &issuer)?;
        validate_identity("subject", &subject)?;
        Ok(Self::Enterprise {
            tenant_id,
            issuer,
            subject,
        })
    }

    pub fn local(os_user: String) -> Result<Self> {
        validate_identity("os_user", &os_user)?;
        Ok(Self::Local { os_user })
    }

    fn stable_bytes(&self) -> Result<Vec<u8>> {
        serde_json::to_vec(self).context("could not encode the local storage identity binding")
    }

    pub fn namespace(&self) -> Result<String> {
        Ok(hex::encode(Sha256::digest(self.stable_bytes()?)))
    }
}

impl Serialize for Binding {
    fn serialize<S>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        match self {
            Self::Enterprise {
                tenant_id,
                issuer,
                subject,
            } => ("enterprise-v1", tenant_id, issuer, subject).serialize(serializer),
            Self::Local { os_user } => ("local-v1", os_user).serialize(serializer),
        }
    }
}

fn validate_identity(name: &str, value: &str) -> Result<()> {
    if value.trim().is_empty() || value.contains('\0') {
        bail!("local storage {name} must be a non-empty value")
    }
    Ok(())
}

trait KeySource: Send + Sync {
    fn load_or_create(
        &self,
        account: &str,
        allow_create: bool,
    ) -> Result<zeroize::Zeroizing<[u8; 32]>>;
    fn forget(&self, account: &str) -> Result<()>;
    fn exists(&self, account: &str) -> Result<bool> {
        let _ = account;
        bail!("this storage key source cannot look up another key")
    }
    fn confirm_absence(&self) -> Result<()> {
        bail!("this storage key source cannot confirm that a key is missing")
    }
    fn malformed_is_definitive(&self) -> bool {
        false
    }
}

fn root_id_of(canonical: &Path) -> [u8; 32] {
    Sha256::digest(canonical.as_os_str().as_encoded_bytes()).into()
}

fn account_for(root_id: &[u8; 32], binding: &Binding, generation: Option<&str>) -> Result<String> {
    let mut account_hash = Sha256::new();
    account_hash.update(root_id);
    account_hash.update(binding.stable_bytes()?);
    if let Some(generation) = generation {
        account_hash.update(GENERATION_DOMAIN);
        account_hash.update(generation.as_bytes());
    }
    Ok(hex::encode(account_hash.finalize()))
}

#[derive(Clone)]
pub struct SecureStore {
    root: PathBuf,
    root_id: [u8; 32],
    binding: Binding,
    account: String,
    source: Arc<dyn KeySource>,
    key: zeroize::Zeroizing<[u8; 32]>,
    _in_use: Option<in_use_lock::InUse>,
}

impl SecureStore {
    pub fn open(root: PathBuf, binding: Binding) -> Result<Self> {
        Self::open_with_source(root, binding, os_key_source::default_key_source()?)
    }

    fn open_with_source(
        root: PathBuf,
        binding: Binding,
        source: Arc<dyn KeySource>,
    ) -> Result<Self> {
        #[cfg(any(test, feature = "deny-real-data"))]
        real_data_guard::assert_not_real_user_data(&root);
        prepare_root(&root)?;
        let canonical = root
            .canonicalize()
            .context("could not resolve the local storage directory")?;
        let root_id = root_id_of(&canonical);
        let lock = private_fs::open_lock_file(&canonical.join(KEY_LOCK_FILE))?;
        lock_exclusive(&lock)?;
        let loaded = load_key(&canonical, &root_id, &binding, source.as_ref());
        let unlocked = unlock(&lock);
        let (account, key) = loaded?;
        unlocked?;
        let _ = record_account_marker(&canonical, &account);
        Ok(Self {
            root: canonical,
            root_id,
            binding,
            account,
            source,
            key,
            _in_use: None,
        })
    }

    fn holding(self, in_use: Option<in_use_lock::InUse>) -> Self {
        Self {
            _in_use: in_use,
            ..self
        }
    }

    pub fn account_id(&self) -> &str {
        &self.account
    }

    pub fn discard(self) -> Result<()> {
        if let (Some(parent), Ok(store)) = (
            self.root.parent(),
            recovery_quarantine::store_name(&self.root),
        ) {
            recovery_quarantine::discard_all(
                parent,
                store,
                recovery_quarantine::Prune {
                    now: recovery::now_seconds(),
                    source: self.source.as_ref(),
                    live_account: &self.account,
                    cap: None,
                },
            )?;
        }
        match ellmgate_safe_remove::remove_dir_all_checked(&self.root) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error).context("could not remove local storage data"),
        }
        self.source.forget(&self.account)
    }

    #[cfg(any(test, feature = "test-support"))]
    pub fn open_with_key(root: PathBuf, binding: Binding, key: [u8; 32]) -> Result<Self> {
        struct FixedKey(zeroize::Zeroizing<[u8; 32]>);
        impl KeySource for FixedKey {
            fn load_or_create(&self, _: &str, _: bool) -> Result<zeroize::Zeroizing<[u8; 32]>> {
                Ok(self.0.clone())
            }
            fn forget(&self, _: &str) -> Result<()> {
                Ok(())
            }
        }
        Self::open_with_source(
            root,
            binding,
            Arc::new(FixedKey(zeroize::Zeroizing::new(key))),
        )
    }

    pub fn with_exclusive_lock<R>(&self, operation: impl FnOnce() -> Result<R>) -> Result<R> {
        let lock = private_fs::open_lock_file(&self.root.join(KEY_LOCK_FILE))?;
        lock_exclusive(&lock)?;
        let result = operation();
        let unlocked = unlock(&lock);
        let value = result?;
        unlocked?;
        Ok(value)
    }

    pub fn read_json<T: DeserializeOwned>(&self, key: &[&str]) -> Result<Option<T>> {
        let Some(bytes) = self.read_bytes(key)? else {
            return Ok(None);
        };
        serde_json::from_slice(&bytes)
            .map_err(|_| input_error("stored data is not valid JSON"))
            .map(Some)
    }

    pub fn write_json<T: Serialize>(&self, key: &[&str], value: &T) -> Result<()> {
        let bytes = serde_json::to_vec(value)
            .map_err(|_| input_error("could not encode local storage data"))?;
        self.write_bytes(key, &bytes)
    }

    pub fn read_bytes(&self, key: &[&str]) -> Result<Option<Vec<u8>>> {
        let path = self.path(key)?;
        let _record = record_locks::reading(&path);
        let mut file = match open_regular_file(&path)? {
            Some(file) => file,
            None => return Ok(None),
        };
        let mut envelope = Vec::new();
        file.read_to_end(&mut envelope)
            .context("could not read encrypted local storage data")?;
        decrypt(&self.key, &self.aad(key)?, &envelope).map(Some)
    }

    pub fn write_bytes(&self, key: &[&str], plaintext: &[u8]) -> Result<()> {
        let path = self.path(key)?;
        let parent = path
            .parent()
            .ok_or_else(|| anyhow!("local storage path has no parent"))?;
        let name = path
            .file_name()
            .ok_or_else(|| anyhow!("local storage path has no file name"))?;
        let directory = private_fs::open_private_dirs(&self.root, parent)?;
        reject_symlink(&path)?;
        let envelope = encrypt(&self.key, &self.aad(key)?, plaintext)?;
        let _record = record_locks::writing(&path);
        private_fs::atomic_write(&directory, name, &envelope)
    }

    pub fn list(&self, key: &[&str]) -> Result<Vec<Vec<String>>> {
        let dir = self.dir(key)?;
        reject_symlink(&dir)?;
        let entries = match std::fs::read_dir(&dir) {
            Ok(entries) => entries,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(error) => return Err(error).context("could not list local storage data"),
        };
        let mut keys = Vec::new();
        for entry in entries {
            let entry = entry.context("could not inspect local storage data")?;
            reject_symlink(&entry.path())?;
            if entry
                .file_type()
                .context("could not inspect local storage entry type")?
                .is_symlink()
            {
                bail!("refusing to follow a symlink in local storage")
            }
            if !entry
                .file_type()
                .context("could not inspect local storage entry type")?
                .is_file()
            {
                continue;
            }
            let name = entry.file_name();
            let name = name
                .to_str()
                .ok_or_else(|| anyhow!("local storage entry name is not valid Unicode"))?;
            if let Some(stem) = name.strip_suffix(".json") {
                validate_part(stem)?;
                let mut full = key
                    .iter()
                    .map(|part| (*part).to_string())
                    .collect::<Vec<_>>();
                full.push(stem.to_string());
                keys.push(full);
            }
        }
        keys.sort();
        Ok(keys)
    }

    pub fn list_recursive(&self, key: &[&str]) -> Result<Vec<Vec<String>>> {
        let start = self.dir(key)?;
        reject_symlink(&start)?;
        if !start.exists() {
            return Ok(Vec::new());
        }
        collect_records(
            start,
            key.iter()
                .map(|part| (*part).to_string())
                .collect::<Vec<_>>(),
        )
    }

    pub fn list_all(&self) -> Result<Vec<Vec<String>>> {
        reject_symlink(&self.root)?;
        collect_records(self.root.clone(), Vec::new())
    }
    pub fn remove(&self, key: &[&str]) -> Result<()> {
        let path = self.path(key)?;
        reject_symlink(&path)?;
        let _record = record_locks::writing(&path);
        match std::fs::remove_file(&path) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error).context("could not remove local storage data"),
        }
    }

    fn path(&self, key: &[&str]) -> Result<PathBuf> {
        Ok(PathBuf::from(format!("{}.json", self.dir(key)?.display())))
    }

    fn dir(&self, key: &[&str]) -> Result<PathBuf> {
        validate_key(key)?;
        let mut path = self.root.clone();
        reject_symlink(&path)?;
        for part in key {
            path.push(part);
            reject_symlink(&path)?;
        }
        Ok(path)
    }

    fn aad(&self, key: &[&str]) -> Result<Vec<u8>> {
        let mut aad = Vec::new();
        aad.extend_from_slice(MAGIC);
        aad.extend_from_slice(&self.root_id);
        aad.extend_from_slice(&self.binding.stable_bytes()?);
        validate_key(key)?;
        for part in key {
            aad.extend_from_slice(&(part.len() as u64).to_be_bytes());
            aad.extend_from_slice(part.as_bytes());
        }
        Ok(aad)
    }
}

fn load_key(
    root: &Path,
    root_id: &[u8; 32],
    binding: &Binding,
    source: &dyn KeySource,
) -> Result<(String, zeroize::Zeroizing<[u8; 32]>)> {
    let existing_encrypted_data = contains_encrypted_data(root)?;
    let generation = match recovery_quarantine::root_generation(root)? {
        Some(generation) => Some(generation),
        None if is_new_root(root)? => Some(recovery_quarantine::establish_generation(root)?),
        None => None,
    };
    let account = account_for(root_id, binding, generation.as_deref())?;
    let key = source.load_or_create(&account, !existing_encrypted_data)?;
    if *key == [0u8; 32] {
        bail!(ZERO_KEY)
    }
    Ok((account, key))
}

fn is_new_root(root: &Path) -> Result<bool> {
    for entry in std::fs::read_dir(root).context("could not inspect existing local storage")? {
        let entry = entry.context("could not inspect existing local storage")?;
        if entry.file_name() != KEY_LOCK_FILE {
            return Ok(false);
        }
    }
    Ok(true)
}

fn collect_records(start: PathBuf, prefix: Vec<String>) -> Result<Vec<Vec<String>>> {
    let mut pending = vec![(start, prefix)];
    let mut keys = Vec::new();
    while let Some((dir, prefix)) = pending.pop() {
        for entry in std::fs::read_dir(dir).context("could not list local storage data")? {
            let entry = entry.context("could not inspect local storage data")?;
            reject_symlink(&entry.path())?;
            let kind = entry
                .file_type()
                .context("could not inspect local storage entry type")?;
            if kind.is_symlink() {
                bail!("refusing to follow a symlink in local storage")
            }
            let name = entry.file_name();
            let name = name
                .to_str()
                .ok_or_else(|| anyhow!("local storage entry name is not valid Unicode"))?;
            if kind.is_dir() {
                validate_part(name)?;
                let mut child = prefix.clone();
                child.push(name.to_string());
                pending.push((entry.path(), child));
            } else if kind.is_file()
                && let Some(stem) = name.strip_suffix(".json")
            {
                validate_part(stem)?;
                let mut full = prefix.clone();
                full.push(stem.to_string());
                keys.push(full);
            }
        }
    }
    keys.sort();
    Ok(keys)
}

fn validate_key(key: &[&str]) -> Result<()> {
    if key.is_empty() {
        return Err(input_error("local storage key cannot be empty"));
    }
    if key.iter().any(|part| !is_valid_part(part)) {
        return Err(input_error("invalid local storage key component"));
    }
    Ok(())
}

fn validate_part(part: &str) -> Result<()> {
    if !is_valid_part(part) {
        bail!("invalid local storage key component")
    }
    Ok(())
}

fn is_valid_part(part: &str) -> bool {
    let path = Path::new(part);
    let device = part
        .split('.')
        .next()
        .unwrap_or_default()
        .to_ascii_uppercase();
    let reserved = matches!(device.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || ["COM", "LPT"].iter().any(|prefix| {
            device.strip_prefix(prefix).is_some_and(|suffix| {
                suffix.len() == 1 && matches!(suffix.as_bytes()[0], b'1'..=b'9')
            })
        });
    !(part.is_empty()
        || part.chars().any(char::is_control)
        || part.contains(':')
        || part.ends_with(['.', ' '])
        || reserved
        || path.is_absolute()
        || path.components().count() != 1
        || !matches!(path.components().next(), Some(Component::Normal(_)))
        || part.contains('/')
        || part.contains('\\'))
}

fn encrypt(key: &[u8; 32], aad: &[u8], plaintext: &[u8]) -> Result<Vec<u8>> {
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| anyhow!("invalid encryption key"))?;
    let mut nonce = [0u8; 12];
    getrandom::getrandom(&mut nonce)
        .map_err(|_| anyhow!("could not generate an encryption nonce"))?;
    let ciphertext = cipher
        .encrypt(
            Nonce::from_slice(&nonce),
            Payload {
                msg: plaintext,
                aad,
            },
        )
        .map_err(|_| anyhow!("could not encrypt local storage data"))?;
    let mut envelope = Vec::with_capacity(MAGIC.len() + nonce.len() + ciphertext.len());
    envelope.extend_from_slice(MAGIC);
    envelope.extend_from_slice(&nonce);
    envelope.extend_from_slice(&ciphertext);
    Ok(envelope)
}

fn decrypt(key: &[u8; 32], aad: &[u8], envelope: &[u8]) -> Result<Vec<u8>> {
    if envelope.len() < MAGIC.len() + 12 + 16 || &envelope[..MAGIC.len()] != MAGIC {
        bail!("local storage data is not a supported encrypted envelope")
    }
    let nonce_start = MAGIC.len();
    let ciphertext_start = nonce_start + 12;
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| anyhow!("invalid encryption key"))?;
    cipher
        .decrypt(
            Nonce::from_slice(&envelope[nonce_start..ciphertext_start]),
            Payload {
                msg: &envelope[ciphertext_start..],
                aad,
            },
        )
        .map_err(|_| anyhow!("local storage authentication failed"))
}

fn prepare_root(root: &Path) -> Result<()> {
    if root.as_os_str().is_empty() || !root.is_absolute() {
        bail!("local storage root must be an absolute path")
    }
    private_fs::create_private_root(root).map(drop)
}

#[cfg(unix)]
fn lock_exclusive(file: &File) -> Result<()> {
    use std::os::fd::AsRawFd;
    if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX) } == 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error())
            .context("could not lock the local storage encryption key")
    }
}

#[cfg(unix)]
fn unlock(file: &File) -> Result<()> {
    use std::os::fd::AsRawFd;
    if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_UN) } == 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error())
            .context("could not unlock the local storage encryption key")
    }
}

#[cfg(target_os = "windows")]
fn lock_exclusive(file: &File) -> Result<()> {
    windows_acl::lock_exclusive(file)
}

#[cfg(target_os = "windows")]
fn unlock(file: &File) -> Result<()> {
    windows_acl::unlock(file)
}

pub fn forget_account(account: &str) -> Result<()> {
    if account.len() != 64 || !account.chars().all(|value| value.is_ascii_hexdigit()) {
        bail!("that is not an Ellmgate local storage key account")
    }
    os_key_source::default_key_source()?.forget(account)
}

pub fn stored_account_id(root: &Path) -> Result<Option<String>> {
    let path = root.join(ACCOUNT_MARKER);
    let Some(mut file) = open_regular_file(&path)? else {
        return Ok(None);
    };
    let mut raw = String::new();
    file.read_to_string(&mut raw)
        .context("could not read the local storage key reference")?;
    let account = raw.trim();
    if account.len() != 64 || !account.chars().all(|value| value.is_ascii_hexdigit()) {
        return Ok(None);
    }
    Ok(Some(account.to_string()))
}

fn record_account_marker(root: &Path, account: &str) -> Result<()> {
    if stored_account_id(root)?.as_deref() == Some(account) {
        return Ok(());
    }
    reject_symlink(&root.join(ACCOUNT_MARKER))?;
    let directory = private_fs::open_private_dirs(root, root)?;
    private_fs::atomic_write(
        &directory,
        std::ffi::OsStr::new(ACCOUNT_MARKER),
        account.as_bytes(),
    )
}

pub fn has_stored_data(root: &Path) -> Result<bool> {
    if !root.is_dir() {
        return Ok(false);
    }
    reject_symlink(root)?;
    contains_encrypted_data(root)
}

fn contains_encrypted_data(root: &Path) -> Result<bool> {
    let mut pending = vec![root.to_path_buf()];
    while let Some(dir) = pending.pop() {
        let entries = match std::fs::read_dir(dir) {
            Ok(entries) => entries,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error).context("could not inspect existing local storage"),
        };
        for entry in entries {
            let entry = entry.context("could not inspect existing local storage")?;
            reject_symlink(&entry.path())?;
            let kind = entry
                .file_type()
                .context("could not inspect existing local storage")?;
            if kind.is_symlink() {
                bail!("refusing to follow a symlink in local storage")
            }
            if kind.is_dir() {
                pending.push(entry.path());
            } else if kind.is_file()
                && entry.file_name() != KEY_LOCK_FILE
                && entry.file_name() != ACCOUNT_MARKER
            {
                let mut magic = [0u8; 8];
                let mut file = match File::open(entry.path()) {
                    Ok(file) => file,
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
                    Err(error) => {
                        return Err(error).context("could not inspect existing local storage");
                    }
                };
                if file.read_exact(&mut magic).is_ok() && &magic == MAGIC {
                    return Ok(true);
                }
            }
        }
    }
    Ok(false)
}

fn reject_symlink(path: &Path) -> Result<()> {
    match std::fs::symlink_metadata(path) {
        Ok(metadata) => {
            if metadata.file_type().is_symlink() {
                bail!("refusing to follow a local storage symlink");
            }
            #[cfg(target_os = "windows")]
            {
                use std::os::windows::fs::MetadataExt;
                if metadata.file_attributes() & 0x400 != 0 {
                    bail!("refusing a local storage reparse point");
                }
            }
            Ok(())
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error).context("could not inspect a local storage path"),
    }
}

fn open_regular_file(path: &Path) -> Result<Option<File>> {
    reject_symlink(path)?;
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW);
    }
    let file = match options.open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error).context("could not open local storage data"),
    };
    let metadata = file
        .metadata()
        .context("could not inspect local storage data")?;
    if !metadata.is_file() {
        bail!("local storage entry is not a regular file")
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 {
            bail!("refusing a local storage reparse point");
        }
    }
    Ok(Some(file))
}

#[cfg(test)]
mod concurrency_tests;
#[cfg(test)]
mod discard_guard_tests;
#[cfg(all(test, unix))]
mod keychain_tests;

#[cfg(test)]
#[path = "lib_tests.rs"]
mod tests;
