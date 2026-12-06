use std::ffi::OsStr;
use std::path::Path;

use anyhow::Result;
use serde::{Deserialize, Serialize};

use crate::recovery_quarantine::read_small_json;
use crate::{private_fs, reject_symlink};

pub const ABSENCE_CONFIRM_SECONDS: u64 = 120;
pub(crate) const SIGHTING_LIFETIME_SECONDS: u64 = 24 * 60 * 60;
pub(crate) const SIGHTING_FILE: &str = ".key-absent";

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Sighting {
    v: u32,
    account: String,
    first_seen_at: u64,
}

pub(crate) fn confirmed(root: &Path, account: &str, now: u64) -> Result<bool> {
    let path = root.join(SIGHTING_FILE);
    let earlier = read_small_json::<Sighting>(&path)?.filter(|sighting| {
        sighting.v == 1
            && sighting.account == account
            && now >= sighting.first_seen_at
            && now - sighting.first_seen_at < SIGHTING_LIFETIME_SECONDS
    });
    if let Some(sighting) = earlier {
        return Ok(now - sighting.first_seen_at >= ABSENCE_CONFIRM_SECONDS);
    }
    let sighting = Sighting {
        v: 1,
        account: account.to_string(),
        first_seen_at: now,
    };
    let bytes = serde_json::to_vec(&sighting)?;
    reject_symlink(&path)?;
    let directory = private_fs::open_private_dirs(root, root)?;
    private_fs::atomic_write(&directory, OsStr::new(SIGHTING_FILE), &bytes)?;
    Ok(false)
}

pub(crate) fn clear(root: &Path) {
    let path = root.join(SIGHTING_FILE);
    if matches!(std::fs::symlink_metadata(&path), Ok(metadata) if metadata.is_file()) {
        let _ = std::fs::remove_file(path);
    }
}
