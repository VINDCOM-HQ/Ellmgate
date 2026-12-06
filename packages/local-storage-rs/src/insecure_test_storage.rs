use std::ffi::OsString;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::{Context, Result, anyhow, bail};

use crate::device_key::RootSource;
use crate::os_key_source::{decode_key, decode_written_key, encode_key, generate_key};
use crate::unreadable::{UnreadableReason, unreadable};
use crate::{KeySource, reject_symlink};

#[cfg(not(debug_assertions))]
compile_error!(
    "the insecure-test-storage feature keeps storage keys in plain files and must never be built into a release binary"
);

pub const KEY_DIR_ENV: &str = "ELLMGATE_INSECURE_TEST_STORAGE_KEY_DIR";

const MAX_KEY_FILE_BYTES: u64 = 4096;

pub(crate) struct FileKeySource {
    dir: PathBuf,
}

pub(crate) fn from_environment() -> Result<Option<Arc<dyn KeySource>>> {
    from_value(std::env::var_os(KEY_DIR_ENV))
}

pub(crate) fn from_value(value: Option<OsString>) -> Result<Option<Arc<dyn KeySource>>> {
    let Some(raw) = value.filter(|value| !value.is_empty()) else {
        return Ok(None);
    };
    let dir = PathBuf::from(raw);
    if !dir.is_absolute() {
        bail!("{KEY_DIR_ENV} must be an absolute path")
    }
    reject_symlink(&dir)?;
    std::fs::create_dir_all(&dir).context("could not create the test storage key directory")?;
    restrict(&dir, 0o700)?;
    Ok(Some(Arc::new(FileKeySource { dir })))
}

const DEVICE_ROOT_FILE: &str = "device-root.key";

pub(crate) struct FileRootSource {
    dir: PathBuf,
}

pub(crate) fn root_from_environment() -> Result<Option<Box<dyn RootSource>>> {
    root_from_value(std::env::var_os(KEY_DIR_ENV))
}

pub(crate) fn root_from_value(value: Option<OsString>) -> Result<Option<Box<dyn RootSource>>> {
    let Some(raw) = value.filter(|value| !value.is_empty()) else {
        return Ok(None);
    };
    let dir = PathBuf::from(raw);
    if !dir.is_absolute() {
        bail!("{KEY_DIR_ENV} must be an absolute path")
    }
    reject_symlink(&dir)?;
    std::fs::create_dir_all(&dir).context("could not create the test storage key directory")?;
    restrict(&dir, 0o700)?;
    Ok(Some(Box::new(FileRootSource { dir })))
}

impl RootSource for FileRootSource {
    fn load(&self) -> Result<Option<String>> {
        let Some(raw) = read_key(&self.dir.join(DEVICE_ROOT_FILE))? else {
            return Ok(None);
        };
        Ok(String::from_utf8(raw).ok())
    }

    fn store(&self, value: &str) -> Result<()> {
        let path = self.dir.join(DEVICE_ROOT_FILE);
        match write_key(&path, value.as_bytes()) {
            Ok(()) => Ok(()),
            Err(_) if read_key(&path)?.is_some() => Ok(()),
            Err(error) => Err(error),
        }
    }
}

pub fn active() -> bool {
    std::env::var_os(KEY_DIR_ENV).is_some_and(|value| !value.is_empty())
}

impl FileKeySource {
    fn key_path(&self, account: &str) -> Result<PathBuf> {
        if account.len() != 64 || !account.chars().all(|value| value.is_ascii_hexdigit()) {
            bail!("invalid test storage key account")
        }
        Ok(self.dir.join(format!("{account}.key")))
    }
}

impl KeySource for FileKeySource {
    fn load_or_create(
        &self,
        account: &str,
        allow_create: bool,
    ) -> Result<zeroize::Zeroizing<[u8; 32]>> {
        let path = self.key_path(account)?;
        if let Some(existing) = read_key(&path)? {
            return decode_key(existing)
                .map_err(|_| anyhow!("the test storage key file does not hold a storage key"));
        }
        if !allow_create {
            return Err(unreadable(UnreadableReason::KeyMissing));
        }
        let generated = generate_key()?;
        write_key(&path, encode_key(&generated).as_bytes())?;
        let stored = read_key(&path)?
            .ok_or_else(|| anyhow!("could not verify the test storage key file"))?;
        decode_written_key(stored)
    }

    fn exists(&self, account: &str) -> Result<bool> {
        Ok(read_key(&self.key_path(account)?)?.is_some())
    }

    fn confirm_absence(&self) -> Result<()> {
        reject_symlink(&self.dir)?;
        if !self.dir.is_dir() {
            bail!("the test storage key directory is missing")
        }
        Ok(())
    }

    fn forget(&self, account: &str) -> Result<()> {
        let path = self.key_path(account)?;
        reject_symlink(&path)?;
        match std::fs::remove_file(path) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error).context("could not remove the test storage key file"),
        }
    }
}

fn read_key(path: &Path) -> Result<Option<Vec<u8>>> {
    let Some(file) = crate::open_regular_file(path)? else {
        return Ok(None);
    };
    let mut raw = Vec::new();
    file.take(MAX_KEY_FILE_BYTES + 1)
        .read_to_end(&mut raw)
        .context("could not read the test storage key file")?;
    if raw.len() as u64 > MAX_KEY_FILE_BYTES {
        bail!("the test storage key file is larger than a key can be");
    }
    Ok(Some(raw))
}

fn write_key(path: &Path, bytes: &[u8]) -> Result<()> {
    reject_symlink(path)?;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600).custom_flags(libc::O_NOFOLLOW);
    }
    let mut file = options
        .open(path)
        .context("could not create the test storage key file")?;
    file.write_all(bytes)
        .context("could not write the test storage key file")?;
    file.sync_all()
        .context("could not flush the test storage key file")
}

#[cfg(unix)]
fn restrict(path: &Path, mode: u32) -> Result<()> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode))
        .context("could not restrict the test storage key directory")
}

#[cfg(not(unix))]
fn restrict(_: &Path, _: u32) -> Result<()> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Binding, SecureStore};

    fn scratch(name: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!(
            "ellmgate-insecure-test-storage-{name}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&path);
        path
    }

    #[test]
    fn the_device_root_key_lives_in_the_key_directory_and_survives_a_reopen() {
        let keys = scratch("device-root").join("keys");
        let source = root_from_value(Some(keys.clone().into_os_string()))
            .unwrap()
            .unwrap();
        let root = crate::device_key::load_or_create_root_with(source.as_ref()).unwrap();
        assert!(keys.join(DEVICE_ROOT_FILE).is_file());
        let reopened = root_from_value(Some(keys.into_os_string()))
            .unwrap()
            .unwrap();
        assert_eq!(
            crate::device_key::load_or_create_root_with(reopened.as_ref()).unwrap(),
            root
        );
    }

    #[test]
    fn a_second_writer_of_the_device_root_key_keeps_the_first_key() {
        let keys = scratch("device-root-race").join("keys");
        let first = root_from_value(Some(keys.clone().into_os_string()))
            .unwrap()
            .unwrap();
        let second = root_from_value(Some(keys.into_os_string()))
            .unwrap()
            .unwrap();
        first.store(&"a".repeat(64)).unwrap();
        second.store(&"b".repeat(64)).unwrap();
        assert_eq!(second.load().unwrap(), Some("a".repeat(64)));
    }

    #[test]
    fn an_oversized_key_file_is_refused() {
        let keys = scratch("oversized").join("keys");
        std::fs::create_dir_all(&keys).unwrap();
        std::fs::write(
            keys.join(DEVICE_ROOT_FILE),
            vec![b'a'; MAX_KEY_FILE_BYTES as usize + 1],
        )
        .unwrap();
        let source = root_from_value(Some(keys.into_os_string()))
            .unwrap()
            .unwrap();
        assert!(source.load().is_err());
    }

    #[test]
    fn the_installer_pin_is_never_read_while_test_storage_is_active() {
        let keys = scratch("installer-pin").join("keys");
        let _guard = crate::test_env_lock::lock();
        unsafe { std::env::set_var(KEY_DIR_ENV, &keys) };
        let pin = crate::installer_keyvault::read_installer_value(
            "ellmgate-tui",
            "config-signing-public-key",
        );
        unsafe { std::env::remove_var(KEY_DIR_ENV) };
        assert_eq!(pin.unwrap(), None);
    }

    #[test]
    fn an_unset_or_empty_root_variable_selects_the_os_store() {
        assert!(root_from_value(None).unwrap().is_none());
        assert!(root_from_value(Some(OsString::new())).unwrap().is_none());
        assert!(root_from_value(Some(OsString::from("relative/keys"))).is_err());
    }

    #[test]
    fn an_unset_or_empty_variable_selects_nothing() {
        assert!(from_value(None).unwrap().is_none());
        assert!(from_value(Some(OsString::new())).unwrap().is_none());
    }

    #[test]
    fn a_relative_key_directory_is_refused() {
        assert!(from_value(Some(OsString::from("relative/keys"))).is_err());
    }

    #[test]
    fn keys_live_in_private_files_and_survive_a_reopen() {
        let base = scratch("reopen");
        let keys = base.join("keys");
        let data = base.join("data");
        let source = from_value(Some(keys.clone().into_os_string()))
            .unwrap()
            .unwrap();
        let binding = Binding::local(String::from("e2e-user")).unwrap();
        let store =
            SecureStore::open_with_source(data.clone(), binding.clone(), source.clone()).unwrap();
        store.write_bytes(&["session", "one"], b"secret").unwrap();
        let key_file = keys.join(format!("{}.key", store.account_id()));
        assert!(key_file.is_file());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                std::fs::metadata(&keys).unwrap().permissions().mode() & 0o777,
                0o700
            );
            assert_eq!(
                std::fs::metadata(&key_file).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        let reopened = SecureStore::open_with_source(data, binding, source).unwrap();
        assert_eq!(
            reopened.read_bytes(&["session", "one"]).unwrap(),
            Some(b"secret".to_vec())
        );
        reopened.discard().unwrap();
        assert!(!key_file.exists());
    }

    #[test]
    fn existing_ciphertext_without_its_key_file_is_not_rekeyed() {
        let base = scratch("missing");
        let keys = base.join("keys");
        let source = from_value(Some(keys.clone().into_os_string()))
            .unwrap()
            .unwrap();
        let binding = Binding::local(String::from("e2e-user")).unwrap();
        let store =
            SecureStore::open_with_source(base.join("data"), binding.clone(), source.clone())
                .unwrap();
        store.write_bytes(&["session", "one"], b"secret").unwrap();
        std::fs::remove_file(keys.join(format!("{}.key", store.account_id()))).unwrap();
        assert!(SecureStore::open_with_source(base.join("data"), binding, source).is_err());
    }
}
