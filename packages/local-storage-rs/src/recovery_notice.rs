use std::ffi::OsStr;
use std::io::Read;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};

use crate::recovery::Recovery;
use crate::recovery_quarantine::utc_stamp;
use crate::{open_regular_file, private_fs, reject_symlink};

pub const NOTICE_TEXT: &str =
    "Local data on this device could not be opened and was set aside; sign in or enrol again.";
pub const NOTICE_DIR: &str = "recovery-notices";
const NOTICE_SUFFIX: &str = ".json";
const MAX_NOTICE_BYTES: u64 = 4096;
const MAX_NOTICES: usize = 64;
pub const NOTICE_RETENTION_SECONDS: u64 = crate::recovery_quarantine::RETENTION_SECONDS;

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RecoveryNotice {
    pub v: u32,
    pub store: String,
    pub reason: String,
    pub recovered_at: u64,
}

impl RecoveryNotice {
    pub fn text(&self) -> &'static str {
        NOTICE_TEXT
    }
}

fn valid_label(store: &str) -> bool {
    !store.is_empty()
        && store.len() <= 128
        && store
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

fn random_suffix() -> Result<String> {
    let mut random = [0u8; 8];
    getrandom::getrandom(&mut random)
        .map_err(|_| anyhow::anyhow!("could not name a local data notice"))?;
    Ok(hex::encode(random))
}

pub fn record_notice(user_root: &Path, store: &str, recovery: &Recovery) -> Result<()> {
    #[cfg(any(test, feature = "deny-real-data"))]
    crate::real_data_guard::assert_not_real_user_data(user_root);
    if !valid_label(store) {
        bail!("local data notice label is not valid")
    }
    let notice = RecoveryNotice {
        v: 1,
        store: store.to_string(),
        reason: recovery.reason.code().to_string(),
        recovered_at: recovery.recovered_at,
    };
    let dir = user_root.join(NOTICE_DIR);
    reject_symlink(&dir)?;
    let private = private_fs::create_private_root(&dir)?;
    let name = format!(
        "{}-{}{NOTICE_SUFFIX}",
        utc_stamp(recovery.recovered_at),
        random_suffix()?
    );
    let bytes = serde_json::to_vec(&notice).context("could not encode a local data notice")?;
    private_fs::atomic_write(&private, OsStr::new(&name), &bytes)
}

pub fn take_notices(user_root: &Path, consumer: &str) -> Result<Vec<RecoveryNotice>> {
    take_notices_at(user_root, consumer, now_seconds())
}

pub(crate) fn take_notices_at(
    user_root: &Path,
    consumer: &str,
    now: u64,
) -> Result<Vec<RecoveryNotice>> {
    #[cfg(any(test, feature = "deny-real-data"))]
    crate::real_data_guard::assert_not_real_user_data(user_root);
    if !valid_label(consumer) {
        bail!("local data notice reader label is not valid")
    }
    let dir = user_root.join(NOTICE_DIR);
    reject_symlink(&dir)?;
    let entries = match std::fs::read_dir(&dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error).context("could not list local data notices"),
    };
    let mut taken = Vec::new();
    let mut first_failure = None;
    for entry in entries {
        let entry = entry.context("could not list local data notices")?;
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            continue;
        };
        let pending = name.ends_with(NOTICE_SUFFIX) && !name.starts_with('.');
        let regular = entry
            .file_type()
            .is_ok_and(|kind| kind.is_file() && !kind.is_symlink());
        if !pending || !regular || taken.len() >= MAX_NOTICES {
            continue;
        }
        match claim(&dir, name, consumer, now) {
            Ok(Some(notice)) => taken.push(notice),
            Ok(None) => {}
            Err(error) => {
                first_failure.get_or_insert(error);
            }
        }
    }
    if taken.is_empty()
        && let Some(error) = first_failure
    {
        return Err(error);
    }
    taken.sort_by_key(|notice| notice.recovered_at);
    Ok(taken)
}

fn now_seconds() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or_default()
}

fn seen_marker(dir: &Path, name: &str, consumer: &str) -> PathBuf {
    dir.join(format!(".{name}.seen-{consumer}"))
}

fn claim(dir: &Path, name: &str, consumer: &str, now: u64) -> Result<Option<RecoveryNotice>> {
    let source = dir.join(name);
    let notice = read_notice(&source)?;
    let expired = notice
        .as_ref()
        .is_none_or(|notice| now.saturating_sub(notice.recovered_at) >= NOTICE_RETENTION_SECONDS);
    if expired {
        remove_notice(dir, name);
        return Ok(None);
    }
    let marker = seen_marker(dir, name, consumer);
    reject_symlink(&marker)?;
    match std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&marker)
    {
        Ok(_) => Ok(notice),
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => Ok(None),
        Err(error) => Err(error).context("could not record that a local data notice was shown"),
    }
}

fn remove_notice(dir: &Path, name: &str) {
    let _ = std::fs::remove_file(dir.join(name));
    let prefix = format!(".{name}.seen-");
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let seen = entry
            .file_name()
            .to_str()
            .is_some_and(|candidate| candidate.starts_with(&prefix));
        let regular = entry
            .file_type()
            .is_ok_and(|kind| kind.is_file() && !kind.is_symlink());
        if seen && regular {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

fn read_notice(path: &Path) -> Result<Option<RecoveryNotice>> {
    let Some(file) = open_regular_file(path)? else {
        return Ok(None);
    };
    let mut raw = Vec::new();
    file.take(MAX_NOTICE_BYTES)
        .read_to_end(&mut raw)
        .context("could not read a local data notice")?;
    Ok(serde_json::from_slice(&raw).ok())
}

#[cfg(test)]
#[path = "recovery_notice_tests.rs"]
mod tests;
