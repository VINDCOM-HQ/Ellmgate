use std::path::Path;

use anyhow::Result;
use ellmgate_engine_api::Timestamp;
use ellmgate_engine_api::recovery_notice::{RecoveredStore, RecoveryNotice, RecoveryNoticeReason};
use ellmgate_local_storage::recovery_notice::{RecoveryNotice as StoredNotice, take_notices};

pub(crate) const CLAIMANT: &str = "engine-api";

pub(crate) fn notice_of(stored: &StoredNotice) -> Option<RecoveryNotice> {
    Some(RecoveryNotice {
        store: RecoveredStore::from_store_name(&stored.store),
        reason: RecoveryNoticeReason::from_code(&stored.reason)?,
        recovered_at: Timestamp::from_millis(stored.recovered_at.saturating_mul(1000)),
        message: stored.text().to_string(),
    })
}

#[cfg(not(any(test, feature = "testing")))]
pub(crate) fn notices_root() -> std::path::PathBuf {
    crate::storage::data_dir()
}

#[cfg(any(test, feature = "testing"))]
pub(crate) fn notices_root() -> std::path::PathBuf {
    crate::test_store::process_root("recovery-notices")
}

pub(crate) fn claim_in(root: &Path) -> Result<Vec<RecoveryNotice>> {
    Ok(take_notices(root, CLAIMANT)?
        .iter()
        .filter_map(notice_of)
        .collect())
}

#[cfg(test)]
#[path = "recovery_notices_tests.rs"]
mod tests;
