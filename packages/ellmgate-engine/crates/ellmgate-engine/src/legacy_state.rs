use std::path::{Path, PathBuf};

use ellmgate_local_storage::layout::{
    self, MANAGED_DIR, MANAGED_SANDBOX_DIR, UserLayout, legacy_config_dir, legacy_state_dir,
};

const STATE_ENTRIES: [&str; 5] = [
    crate::audit::queue::QUEUE_FILE,
    crate::audit::queue::LOCK_FILE,
    crate::serve_credential::FILE_NAME,
    "trust",
    "device-reports",
];

pub(crate) fn migrate(target: &UserLayout) {
    if layout::test_home().is_some() {
        return;
    }
    let Ok(home) = ellmgate_local_storage::managed_paths::account_home() else {
        return;
    };
    for (old, new) in moves(&home, target) {
        if let Err(error) = layout::migrate_legacy_entry(&old, &new) {
            tracing::warn!(error = %format!("{error:#}"), "could not move earlier engine state into the per-user folder");
        }
    }
}

pub(crate) fn moves(home: &Path, target: &UserLayout) -> Vec<(PathBuf, PathBuf)> {
    let old_state = legacy_state_dir(home);
    let state = STATE_ENTRIES
        .iter()
        .map(|name| (old_state.join(name), target.state.join(name)));
    let managed = linux_managed_moves(home, target);
    state.chain(managed).collect()
}

fn linux_managed_moves(home: &Path, target: &UserLayout) -> Vec<(PathBuf, PathBuf)> {
    if !cfg!(all(unix, not(target_os = "macos"))) {
        return Vec::new();
    }
    let old_config = legacy_config_dir(home);
    vec![
        (old_config.join(MANAGED_DIR), target.managed.clone()),
        (
            old_config.join(MANAGED_SANDBOX_DIR),
            target.sandbox_scratch.clone(),
        ),
    ]
}

#[cfg(test)]
#[path = "legacy_state_tests.rs"]
mod tests;
