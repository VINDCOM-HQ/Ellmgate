use std::ffi::OsStr;
use std::io::Read;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result, anyhow, bail};
use zeroize::Zeroizing;

use crate::kek_envelope::{Kek, envelope_kek_id, unwrap_dek, validate_account, wrap_dek};
use crate::os_key_source::generate_key;
use crate::{KeySource, kek_file_platform, private_fs};

pub const WRAPPED_DEK_SUFFIX: &str = ".dek.wrapped";
const WRAPPED_DIR: &str = "wrapped-keys";
const WRAP_LOCK_FILE: &str = ".wrap.lock";
const MAX_WRAPPED_BYTES: u64 = 256;
const MISSING_DEK: &str =
    "the wrapped storage key for this account is missing from the bot host data directory";

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KekFileConfig {
    kek_path: PathBuf,
    data_dir: PathBuf,
}

impl KekFileConfig {
    pub fn new(kek_path: PathBuf, data_dir: PathBuf) -> Result<Self> {
        if !kek_path.is_absolute() || kek_path.file_name().is_none() {
            bail!("the key-encryption key file must be an absolute file path")
        }
        if !data_dir.is_absolute() {
            bail!("the bot host data directory must be an absolute path")
        }
        Ok(Self { kek_path, data_dir })
    }

    pub fn kek_path(&self) -> &Path {
        &self.kek_path
    }

    pub fn data_dir(&self) -> &Path {
        &self.data_dir
    }
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct RewrapSummary {
    pub rewrapped: usize,
    pub already_current: usize,
    pub remaining: usize,
}

#[derive(Debug)]
pub struct RewrapIncomplete(pub RewrapSummary);

impl std::fmt::Display for RewrapIncomplete {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "{} wrapped storage keys are still not under the new key-encryption key",
            self.0.remaining
        )
    }
}

impl std::error::Error for RewrapIncomplete {}

pub struct KekFile {
    config: KekFileConfig,
    wrapped_dir: PathBuf,
}

impl KekFile {
    pub fn open(config: KekFileConfig) -> Result<Self> {
        kek_file_platform::ensure_supported()?;
        let wrapped_dir = config.data_dir.join(WRAPPED_DIR);
        private_fs::create_private_root(&wrapped_dir)?;
        let source = Self {
            config,
            wrapped_dir,
        };
        source.current_kek()?;
        Ok(source)
    }

    fn read_kek(&self, path: &Path) -> Result<Kek> {
        kek_file_platform::read_key(path, &self.config.data_dir).map(Kek::new)
    }

    fn current_kek(&self) -> Result<Kek> {
        self.read_kek(&self.config.kek_path)
    }

    fn wrapped_name(account: &str) -> Result<String> {
        validate_account(account)?;
        Ok(format!("{account}{WRAPPED_DEK_SUFFIX}"))
    }

    fn read_wrapped(&self, account: &str) -> Result<Option<Vec<u8>>> {
        let path = self.wrapped_dir.join(Self::wrapped_name(account)?);
        let Some(file) = crate::open_regular_file(&path)? else {
            return Ok(None);
        };
        let mut bytes = Vec::new();
        file.take(MAX_WRAPPED_BYTES)
            .read_to_end(&mut bytes)
            .context("could not read a wrapped storage key")?;
        Ok(Some(bytes))
    }

    fn write_wrapped(&self, account: &str, envelope: &[u8]) -> Result<()> {
        let name = Self::wrapped_name(account)?;
        let directory = private_fs::open_private_dirs(&self.wrapped_dir, &self.wrapped_dir)?;
        private_fs::atomic_write(&directory, OsStr::new(&name), envelope)
    }

    fn exclusive<R>(&self, operation: impl FnOnce() -> Result<R>) -> Result<R> {
        let lock = private_fs::open_lock_file(&self.wrapped_dir.join(WRAP_LOCK_FILE))?;
        crate::lock_exclusive(&lock)?;
        let result = operation();
        let unlocked = crate::unlock(&lock);
        let value = result?;
        unlocked?;
        Ok(value)
    }

    pub fn dek(&self, account: &str, allow_create: bool) -> Result<Zeroizing<[u8; 32]>> {
        self.exclusive(|| self.dek_unlocked(account, allow_create))
    }

    fn dek_unlocked(&self, account: &str, allow_create: bool) -> Result<Zeroizing<[u8; 32]>> {
        let kek = self.current_kek()?;
        if let Some(envelope) = self.read_wrapped(account)? {
            return unwrap_dek(&kek, account, &envelope);
        }
        if !allow_create {
            bail!(MISSING_DEK)
        }
        let generated = generate_key()?;
        self.write_wrapped(account, &wrap_dek(&kek, account, &generated)?)?;
        let stored = self
            .read_wrapped(account)?
            .ok_or_else(|| anyhow!("could not verify the wrapped storage key"))?;
        unwrap_dek(&kek, account, &stored)
    }

    pub fn forget_dek(&self, account: &str) -> Result<()> {
        let path = self.wrapped_dir.join(Self::wrapped_name(account)?);
        self.exclusive(|| {
            crate::reject_symlink(&path)?;
            match std::fs::remove_file(&path) {
                Ok(()) => Ok(()),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
                Err(error) => Err(error).context("could not remove a wrapped storage key"),
            }
        })
    }

    fn wrapped_accounts(&self) -> Result<Vec<String>> {
        let entries = std::fs::read_dir(&self.wrapped_dir)
            .context("could not list the wrapped storage keys")?;
        let mut accounts = Vec::new();
        for entry in entries {
            let name = entry
                .context("could not list the wrapped storage keys")?
                .file_name();
            let Some(account) = name
                .to_str()
                .and_then(|name| name.strip_suffix(WRAPPED_DEK_SUFFIX))
            else {
                continue;
            };
            validate_account(account)?;
            accounts.push(account.to_string());
        }
        accounts.sort();
        Ok(accounts)
    }

    pub fn accounts(&self) -> Result<Vec<String>> {
        self.exclusive(|| self.wrapped_accounts())
    }

    fn under(&self, kek: &Kek, account: &str) -> Result<bool> {
        let Some(envelope) = self.read_wrapped(account)? else {
            return Ok(false);
        };
        Ok(envelope_kek_id(&envelope).is_ok_and(|id| id == kek.id)
            && unwrap_dek(kek, account, &envelope).is_ok())
    }

    pub fn rewrap(data_dir: PathBuf, from: &Path, to: &Path) -> Result<RewrapSummary> {
        Self::rewrap_with(data_dir, from, to, &mut || Ok(()))
    }

    pub(crate) fn rewrap_with(
        data_dir: PathBuf,
        from: &Path,
        to: &Path,
        after_each: &mut dyn FnMut() -> Result<()>,
    ) -> Result<RewrapSummary> {
        let source = Self::open(KekFileConfig::new(from.to_path_buf(), data_dir)?)?;
        source.exclusive(|| source.rewrap_unlocked(from, to, after_each))
    }

    fn rewrap_unlocked(
        &self,
        from: &Path,
        to: &Path,
        after_each: &mut dyn FnMut() -> Result<()>,
    ) -> Result<RewrapSummary> {
        let current = self.read_kek(from)?;
        let next = self.read_kek(to)?;
        if next.id == current.id {
            bail!("the new key-encryption key is the same as the current one")
        }
        let mut summary = RewrapSummary::default();
        for account in self.wrapped_accounts()? {
            let Some(envelope) = self.read_wrapped(&account)? else {
                continue;
            };
            match envelope_kek_id(&envelope) {
                Ok(id) if id == next.id => summary.already_current += 1,
                Ok(id) if id == current.id => {
                    let dek = unwrap_dek(&current, &account, &envelope)?;
                    self.write_wrapped(&account, &wrap_dek(&next, &account, &dek)?)?;
                    summary.rewrapped += 1;
                    after_each()?;
                }
                _ => {}
            }
        }
        for account in self.wrapped_accounts()? {
            if !self.under(&next, &account)? {
                summary.remaining += 1;
            }
        }
        if summary.remaining > 0 {
            return Err(anyhow::Error::new(RewrapIncomplete(summary)));
        }
        Ok(summary)
    }
}

impl KeySource for KekFile {
    fn load_or_create(&self, account: &str, allow_create: bool) -> Result<Zeroizing<[u8; 32]>> {
        self.dek(account, allow_create)
    }

    fn forget(&self, account: &str) -> Result<()> {
        self.forget_dek(account)
    }
}

#[cfg(test)]
#[path = "kek_file_tests.rs"]
mod tests;
