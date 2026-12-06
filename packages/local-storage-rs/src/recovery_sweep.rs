use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use anyhow::Result;

use crate::recovery::{RecoveryPolicy, now_seconds, open_recovery_lock, recovery_lock_file};
use crate::recovery_quarantine::{
    self as quarantine, Prune, QUARANTINE_INFIX, quarantine_stamp, tombstone_stamp,
};
use crate::{KeySource, reject_symlink, stored_account_id, unlock};

const MAX_SWEEP_DEPTH: usize = 2;
const MAX_SWEEP_DIRECTORIES: usize = 256;
const MAX_SWEEP_ENTRIES: usize = 4096;

pub type RetentionCap<'a> = &'a dyn Fn(&Path, &str) -> Option<u64>;

pub fn sweep_set_aside(policy: &RecoveryPolicy, cap_days: RetentionCap<'_>) -> Result<usize> {
    let source = crate::os_key_source::default_key_source()?;
    Ok(sweep_with(policy, now_seconds(), source.as_ref(), cap_days))
}

pub(crate) fn sweep_with(
    policy: &RecoveryPolicy,
    now: u64,
    source: &dyn KeySource,
    cap_days: RetentionCap<'_>,
) -> usize {
    let Some(user_root) = policy.user_root() else {
        return 0;
    };
    #[cfg(any(test, feature = "deny-real-data"))]
    crate::real_data_guard::assert_not_real_user_data(user_root);
    set_aside_stores(user_root)
        .into_iter()
        .map(|(parent, store)| {
            let cap = cap_days(&parent, &store).map(|days| days.saturating_mul(86_400));
            sweep_store(policy, &parent, &store, now, source, cap).unwrap_or(0)
        })
        .sum()
}

fn sweep_store(
    policy: &RecoveryPolicy,
    parent: &Path,
    store: &str,
    now: u64,
    source: &dyn KeySource,
    cap: Option<u64>,
) -> Result<usize> {
    let found = quarantine::quarantines(parent, store)?;
    if let Some((_, folder)) = found.first()
        && policy.check_scope(folder).is_err()
    {
        return Ok(0);
    }
    let lock = open_recovery_lock(&recovery_lock_file(parent, store))?;
    let live_account = stored_account_id(&parent.join(store))
        .ok()
        .flatten()
        .unwrap_or_default();
    let pruned = quarantine::prune(
        parent,
        store,
        Prune {
            now,
            source,
            live_account: &live_account,
            cap,
        },
    );
    let unlocked = unlock(&lock);
    let pruned = pruned?;
    unlocked?;
    Ok(pruned)
}

fn store_of_folder(name: &str) -> Option<&str> {
    let (store, _) = name.split_once(QUARANTINE_INFIX)?;
    quarantine_stamp(store, name).map(|_| store)
}

fn store_of_tombstone(name: &str) -> Option<&str> {
    let (store, _) = name.strip_prefix('.')?.split_once(QUARANTINE_INFIX)?;
    tombstone_stamp(store, name).map(|_| store)
}

fn set_aside_stores(user_root: &Path) -> BTreeSet<(PathBuf, String)> {
    let mut found = BTreeSet::new();
    let mut pending = vec![(user_root.to_path_buf(), 0usize)];
    let mut listed = 0usize;
    while let Some((directory, depth)) = pending.pop() {
        if listed >= MAX_SWEEP_DIRECTORIES {
            break;
        }
        listed += 1;
        let Ok(entries) = std::fs::read_dir(&directory) else {
            continue;
        };
        for entry in entries.flatten().take(MAX_SWEEP_ENTRIES) {
            let (Ok(kind), Some(name)) = (
                entry.file_type(),
                entry.file_name().to_str().map(str::to_string),
            ) else {
                continue;
            };
            if kind.is_symlink() || reject_symlink(&entry.path()).is_err() {
                continue;
            }
            let store = if kind.is_dir() {
                store_of_folder(&name)
            } else {
                store_of_tombstone(&name)
            };
            if let Some(store) = store {
                found.insert((directory.clone(), store.to_string()));
            } else if kind.is_dir() && depth < MAX_SWEEP_DEPTH {
                pending.push((entry.path(), depth + 1));
            }
        }
    }
    found
}

#[cfg(test)]
#[path = "recovery_sweep_tests.rs"]
mod tests;
