use std::ffi::OsStr;
use std::io::Read;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result, anyhow, bail};
use serde::{Deserialize, Serialize};

use crate::{KeySource, open_regular_file, private_fs, reject_symlink};

pub(crate) const QUARANTINE_INFIX: &str = ".unreadable-";
pub(crate) const RECOVERED_MARKER: &str = ".recovered";
pub(crate) const SET_ASIDE_RECORD: &str = ".set-aside";
pub(crate) const GENERATION_FILE: &str = ".generation";
const TOMBSTONE_SUFFIX: &str = ".pruned";
pub(crate) const RETENTION_SECONDS: u64 = 30 * 24 * 60 * 60;
pub(crate) const NEWEST_RETENTION_SECONDS: u64 = 90 * 24 * 60 * 60;
const GENERATION_BYTES: usize = 16;
const MAX_RECORD_BYTES: u64 = 4096;
const MAX_NAME_ATTEMPTS: u32 = 32;

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct SetAsideRecord {
    pub(crate) v: u32,
    pub(crate) reason: String,
    pub(crate) set_aside_at: u64,
    pub(crate) key_account: Option<String>,
    #[serde(default)]
    pub(crate) key_present: bool,
    #[serde(default)]
    pub(crate) key_generation: Option<String>,
    #[serde(default)]
    pub(crate) recorded_account: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RecoveryMarker {
    pub v: u32,
    pub reason: String,
    pub recovered_at: u64,
    pub set_aside: String,
    #[serde(default)]
    pub generation: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct GenerationRecord {
    v: u32,
    generation: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct Quarantine {
    pub(crate) path: PathBuf,
    pub(crate) name: String,
}

pub fn utc_stamp(seconds: u64) -> String {
    let days = seconds / 86_400;
    let remainder = seconds % 86_400;
    let (year, month, day) = civil_from_days(days);
    format!(
        "{year:04}{month:02}{day:02}T{:02}{:02}{:02}Z",
        remainder / 3600,
        (remainder % 3600) / 60,
        remainder % 60
    )
}

fn civil_from_days(days: u64) -> (u64, u64, u64) {
    let shifted = days + 719_468;
    let era = shifted / 146_097;
    let day_of_era = shifted % 146_097;
    let year_of_era =
        (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_index = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_index + 2) / 5 + 1;
    let month = if month_index < 10 {
        month_index + 3
    } else {
        month_index - 9
    };
    let year = year_of_era + era * 400 + u64::from(month <= 2);
    (year, month, day)
}

fn days_from_civil(year: u64, month: u64, day: u64) -> Option<u64> {
    let year = year.checked_sub(u64::from(month <= 2))?;
    let era = year / 400;
    let year_of_era = year % 400;
    let month_index = if month > 2 { month - 3 } else { month + 9 };
    let day_of_year = (153 * month_index + 2) / 5 + day.checked_sub(1)?;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    (era * 146_097 + day_of_era).checked_sub(719_468)
}

pub(crate) fn parse_stamp(stamp: &str) -> Option<u64> {
    let bytes = stamp.as_bytes();
    if bytes.len() != 16 || bytes[8] != b'T' || bytes[15] != b'Z' {
        return None;
    }
    let number = |range: std::ops::Range<usize>| -> Option<u64> {
        let text = stamp.get(range)?;
        text.bytes()
            .all(|byte| byte.is_ascii_digit())
            .then(|| text.parse().ok())
            .flatten()
    };
    let (year, month, day) = (number(0..4)?, number(4..6)?, number(6..8)?);
    let (hour, minute, second) = (number(9..11)?, number(11..13)?, number(13..15)?);
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) || hour > 23 || minute > 59 {
        return None;
    }
    if second > 59 {
        return None;
    }
    let days = days_from_civil(year, month, day)?;
    let seconds = days * 86_400 + hour * 3600 + minute * 60 + second;
    (utc_stamp(seconds) == stamp).then_some(seconds)
}

pub(crate) fn store_name(root: &Path) -> Result<&str> {
    root.file_name()
        .and_then(OsStr::to_str)
        .filter(|name| !name.is_empty() && !name.contains(QUARANTINE_INFIX))
        .ok_or_else(|| anyhow!("local storage directory name cannot be set aside"))
}

pub(crate) fn quarantine_stamp(store: &str, entry: &str) -> Option<u64> {
    let rest = entry.strip_prefix(store)?.strip_prefix(QUARANTINE_INFIX)?;
    let stamp = rest.split_once('-').map_or(rest, |(stamp, _)| stamp);
    parse_stamp(stamp)
}

pub(crate) fn quarantines(parent: &Path, store: &str) -> Result<Vec<(u64, PathBuf)>> {
    let entries = match std::fs::read_dir(parent) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error).context("could not list set-aside local data"),
    };
    let mut found = Vec::new();
    for entry in entries {
        let entry = entry.context("could not list set-aside local data")?;
        let Some(stamp) = entry
            .file_name()
            .to_str()
            .and_then(|name| quarantine_stamp(store, name))
        else {
            continue;
        };
        if entry
            .file_type()
            .is_ok_and(|kind| kind.is_dir() && !kind.is_symlink())
            && reject_symlink(&entry.path()).is_ok()
        {
            found.push((stamp, entry.path()));
        }
    }
    found.sort_by(|left, right| right.cmp(left));
    Ok(found)
}

pub(crate) fn tombstone_stamp(store: &str, entry: &str) -> Option<u64> {
    let folder = entry.strip_prefix('.')?.strip_suffix(TOMBSTONE_SUFFIX)?;
    quarantine_stamp(store, folder)
}

fn tombstones(parent: &Path, store: &str) -> Result<Vec<(u64, PathBuf)>> {
    let entries = match std::fs::read_dir(parent) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error).context("could not list set-aside local data"),
    };
    Ok(entries
        .flatten()
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_file()))
        .filter_map(|entry| {
            let stamp = tombstone_stamp(store, entry.file_name().to_str()?)?;
            Some((stamp, entry.path()))
        })
        .collect())
}

pub(crate) fn recent_count(parent: &Path, store: &str, now: u64) -> Result<usize> {
    let recent = |found: Vec<(u64, PathBuf)>| {
        found
            .iter()
            .filter(|(stamp, _)| now.saturating_sub(*stamp) < RETENTION_SECONDS)
            .count()
    };
    Ok(recent(quarantines(parent, store)?) + recent(tombstones(parent, store)?))
}

pub(crate) fn move_aside(root: &Path, now: u64) -> Result<Quarantine> {
    let parent = root
        .parent()
        .ok_or_else(|| anyhow!("local storage directory has no parent"))?;
    let store = store_name(root)?;
    reject_symlink(root)?;
    let metadata =
        std::fs::symlink_metadata(root).context("could not inspect unreadable local data")?;
    if !metadata.is_dir() {
        bail!("unreadable local data is not a directory, so it was not set aside")
    }
    let stamp = utc_stamp(now);
    for attempt in 0..MAX_NAME_ATTEMPTS {
        let name = match attempt {
            0 => format!("{store}{QUARANTINE_INFIX}{stamp}"),
            n => format!("{store}{QUARANTINE_INFIX}{stamp}-{n}"),
        };
        let path = parent.join(&name);
        if std::fs::symlink_metadata(&path).is_ok() {
            continue;
        }
        std::fs::rename(root, &path).context("could not set the unreadable local data aside")?;
        return Ok(Quarantine { path, name });
    }
    bail!("could not choose a name to set the unreadable local data aside")
}

pub(crate) fn restore(quarantine: &Quarantine, root: &Path) -> Result<()> {
    reject_symlink(&quarantine.path)?;
    std::fs::rename(&quarantine.path, root).context("could not put the local data back")
}

pub(crate) fn write_record(quarantine: &Quarantine, record: &SetAsideRecord) -> Result<()> {
    let directory = private_fs::open_private_dirs(&quarantine.path, &quarantine.path)?;
    let bytes = serde_json::to_vec(record).context("could not encode the set-aside record")?;
    reject_symlink(&quarantine.path.join(SET_ASIDE_RECORD))?;
    private_fs::atomic_write(&directory, OsStr::new(SET_ASIDE_RECORD), &bytes)
}

pub(crate) fn read_small_json<T: serde::de::DeserializeOwned>(path: &Path) -> Result<Option<T>> {
    let Some(file) = open_regular_file(path)? else {
        return Ok(None);
    };
    let mut raw = Vec::new();
    file.take(MAX_RECORD_BYTES)
        .read_to_end(&mut raw)
        .context("could not read a local data recovery record")?;
    Ok(serde_json::from_slice(&raw).ok())
}

pub(crate) fn read_record(quarantine: &Path) -> Result<Option<SetAsideRecord>> {
    read_small_json(&quarantine.join(SET_ASIDE_RECORD))
}

pub(crate) fn mark_fresh_root(root: &Path, marker: &RecoveryMarker) -> Result<()> {
    let directory = private_fs::create_private_root(root)?;
    let path = root.join(RECOVERED_MARKER);
    reject_symlink(&path)?;
    let bytes = serde_json::to_vec(marker).context("could not encode the recovery marker")?;
    private_fs::atomic_write(&directory, OsStr::new(RECOVERED_MARKER), &bytes)
}

pub(crate) fn read_marker(root: &Path) -> Result<Option<RecoveryMarker>> {
    read_small_json(&root.join(RECOVERED_MARKER))
}

pub(crate) fn marker_present(root: &Path) -> bool {
    match std::fs::symlink_metadata(root.join(RECOVERED_MARKER)) {
        Ok(_) => true,
        Err(error) => error.kind() != std::io::ErrorKind::NotFound,
    }
}

pub(crate) fn root_generation(root: &Path) -> Result<Option<String>> {
    if marker_present(root) {
        let marker = read_marker(root)?.ok_or_else(|| {
            anyhow!(
                "the local data recovery marker cannot be read, so the encryption key for this local data cannot be found; ask your IT administrator to repair it"
            )
        })?;
        match marker.generation {
            Some(generation) if is_generation(&generation) => return Ok(Some(generation)),
            Some(_) => bail!("the local data recovery marker is not valid"),
            None => {}
        }
    }
    generation_file(root)
}

fn generation_file(root: &Path) -> Result<Option<String>> {
    let path = root.join(GENERATION_FILE);
    if let Err(error) = std::fs::symlink_metadata(&path)
        && error.kind() == std::io::ErrorKind::NotFound
    {
        return Ok(None);
    }
    match read_small_json::<GenerationRecord>(&path)? {
        Some(record) if record.v == 1 && is_generation(&record.generation) => {
            Ok(Some(record.generation))
        }
        _ => bail!(
            "the local data generation record cannot be read, so the encryption key for this local data cannot be found; ask your IT administrator to repair it"
        ),
    }
}

pub(crate) fn establish_generation(root: &Path) -> Result<String> {
    let generation = new_generation()?;
    let record = GenerationRecord {
        v: 1,
        generation: generation.clone(),
    };
    let bytes = serde_json::to_vec(&record).context("could not encode the generation record")?;
    reject_symlink(&root.join(GENERATION_FILE))?;
    let directory = private_fs::open_private_dirs(root, root)?;
    private_fs::atomic_write(&directory, OsStr::new(GENERATION_FILE), &bytes)?;
    Ok(generation)
}

pub(crate) fn new_generation() -> Result<String> {
    let mut random = [0u8; GENERATION_BYTES];
    getrandom::getrandom(&mut random)
        .map_err(|_| anyhow!("could not generate a new local storage generation"))?;
    Ok(hex::encode(random))
}

fn is_generation(value: &str) -> bool {
    value.len() == GENERATION_BYTES * 2 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

pub(crate) fn expired(index: usize, stamp: u64, now: u64, cap: Option<u64>) -> bool {
    let age = now.saturating_sub(stamp);
    let limit = match index {
        0 => NEWEST_RETENTION_SECONDS,
        _ => RETENTION_SECONDS,
    };
    age >= cap.map_or(limit, |cap| cap.min(limit))
}

#[derive(Clone, Copy)]
pub(crate) struct Prune<'a> {
    pub(crate) now: u64,
    pub(crate) source: &'a dyn KeySource,
    pub(crate) live_account: &'a str,
    pub(crate) cap: Option<u64>,
}

pub(crate) fn prune(parent: &Path, store: &str, rules: Prune<'_>) -> Result<usize> {
    let mut pruned = 0;
    for (index, (stamp, path)) in quarantines(parent, store)?.into_iter().enumerate() {
        if !expired(index, stamp, rules.now, rules.cap) {
            continue;
        }
        remove_set_aside(&path, rules)?;
        pruned += 1;
        if rules.now.saturating_sub(stamp) < RETENTION_SECONDS {
            leave_tombstone(&path);
        }
    }
    for (stamp, path) in tombstones(parent, store)? {
        if rules.now.saturating_sub(stamp) >= RETENTION_SECONDS {
            let _ = std::fs::remove_file(path);
        }
    }
    Ok(pruned)
}

pub(crate) fn discard_all(parent: &Path, store: &str, rules: Prune<'_>) -> Result<usize> {
    let found = quarantines(parent, store)?;
    for (_, path) in &found {
        remove_set_aside(path, rules)?;
    }
    Ok(found.len())
}

fn remove_set_aside(path: &Path, rules: Prune<'_>) -> Result<()> {
    let record = read_record(path)?;
    ellmgate_safe_remove::remove_dir_all_checked(path)
        .context("could not remove set-aside local data")?;
    if let Some(account) = record.and_then(machine_unique_account)
        && account != rules.live_account
    {
        let _ = rules.source.forget(&account);
    }
    Ok(())
}

fn leave_tombstone(path: &Path) {
    if let (Some(parent), Some(name)) = (path.parent(), path.file_name().and_then(OsStr::to_str)) {
        let _ = private_fs::open_lock_file(&parent.join(format!(".{name}{TOMBSTONE_SUFFIX}")));
    }
}

fn machine_unique_account(record: SetAsideRecord) -> Option<String> {
    record.key_generation.as_ref()?;
    record.key_account.filter(|account| is_account(account))
}

pub(crate) fn is_account(account: &str) -> bool {
    account.len() == 64 && account.chars().all(|value| value.is_ascii_hexdigit())
}

#[cfg(test)]
#[path = "recovery_quarantine_tests.rs"]
mod tests;
