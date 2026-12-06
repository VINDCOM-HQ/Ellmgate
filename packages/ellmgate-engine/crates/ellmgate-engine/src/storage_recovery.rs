use std::path::{Path, PathBuf};

use anyhow::Result;
use ellmgate_local_storage::recovery::utc_stamp;
use ellmgate_local_storage::{Binding, Recovered, Recovery, RecoveryPolicy, SecureStore};

const BOT_HOST: &str = "a headless bot host";
const SESSION_STORES: [&str; 2] = ["sessions", "identity-sessions"];
const RETENTION_DAYS_ENV: &str = "ELLMGATE_LOCAL_SESSION_RETENTION_DAYS";
const MAX_RETENTION_DAYS: u64 = 36_500;

pub(crate) fn policy_for(bot_host: bool, user_root: PathBuf) -> RecoveryPolicy {
    if bot_host {
        return RecoveryPolicy::disabled(BOT_HOST);
    }
    RecoveryPolicy::user_scope(user_root)
}

fn policy(store: &str) -> RecoveryPolicy {
    let policy = policy_for(
        crate::bot_mode::current().is_bot(),
        crate::storage::data_dir(),
    );
    if SESSION_STORES.contains(&store) {
        return policy.with_set_aside_retention_days(session_retention_days());
    }
    policy
}

pub(crate) fn session_retention_days_from(
    managed: Option<u64>,
    environment: Option<&str>,
) -> Option<u64> {
    let valid = |days: &u64| (1..=MAX_RETENTION_DAYS).contains(days);
    managed.filter(valid).or_else(|| {
        environment
            .and_then(|value| value.parse().ok())
            .filter(valid)
    })
}

fn session_retention_days() -> Option<u64> {
    session_retention_days_from(
        crate::config_get::managed_local_session_retention_days(),
        crate::config::development_env(RETENTION_DAYS_ENV).as_deref(),
    )
}

pub(crate) fn session_set_aside_cap(
    data: &Path,
    days: Option<u64>,
) -> impl Fn(&Path, &str) -> Option<u64> + use<> {
    let storage = data.join(crate::storage::STORAGE_DIR);
    let identities = storage.join(crate::storage::IDENTITIES_DIR);
    move |parent: &Path, store: &str| {
        days.filter(|_| {
            (parent == storage && store == crate::storage::LOCAL_NAMESPACE) || parent == identities
        })
    }
}

pub(crate) fn sweep_in(
    data: &Path,
    bot_host: bool,
    days: Option<u64>,
    sweep: impl FnOnce(&RecoveryPolicy, &dyn Fn(&Path, &str) -> Option<u64>) -> usize,
) -> usize {
    let cap = session_set_aside_cap(data, days);
    sweep(&policy_for(bot_host, data.to_path_buf()), &cap)
}

#[cfg(not(test))]
pub(crate) fn sweep_set_aside(data: &Path) {
    sweep_in(
        data,
        crate::bot_mode::current().is_bot(),
        session_retention_days(),
        |policy, cap| ellmgate_local_storage::recovery::sweep_set_aside(policy, cap).unwrap_or(0),
    );
}

#[cfg(not(any(test, feature = "testing")))]
pub(crate) fn open(root: PathBuf, binding: Binding, store: &'static str) -> Result<SecureStore> {
    open_then(root, binding, store, Ok)
}

pub(crate) fn open_then<T>(
    root: PathBuf,
    binding: Binding,
    store: &'static str,
    then: impl FnMut(SecureStore) -> Result<T>,
) -> Result<T> {
    settle(
        store,
        SecureStore::open_recovering_then(root, binding, &policy(store), then),
    )
}

pub(crate) fn settle<T>(store: &'static str, opened: Result<Recovered<T>>) -> Result<T> {
    let opened = opened?;
    if let Some(recovery) = &opened.recovery {
        report(store, recovery);
    }
    Ok(opened.value)
}

fn report(store: &'static str, recovery: &Recovery) {
    tracing::warn!(
        event = "local_storage_recovered",
        store,
        reason = recovery.reason.code(),
        credential = recovery.credential.code(),
        set_aside_at = utc_stamp(recovery.recovered_at),
        "local data on this device could not be opened and was set aside; sign in or enrol again"
    );
}

#[cfg(test)]
#[path = "storage_recovery_tests.rs"]
pub(crate) mod tests;
