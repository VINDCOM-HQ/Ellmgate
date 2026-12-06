use std::fmt;
use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::{Context, Result, anyhow};

use crate::recovery_quarantine::{self as quarantine, Prune, Quarantine, SetAsideRecord};
use crate::unreadable::{StorageUnavailable, UnreadableReason, unreadable, unreadable_reason};
use crate::{
    Binding, KeySource, SecureStore, account_for, in_use_lock, lock_exclusive, private_fs,
    record_account_marker, recovery_absence, root_id_of, stored_account_id, unlock,
};

pub use crate::recovery_absence::ABSENCE_CONFIRM_SECONDS;
pub use crate::recovery_quarantine::{RecoveryMarker, utc_stamp};
pub use crate::recovery_sweep::sweep_set_aside;

pub const MAX_RECENT_RECOVERIES: usize = 5;
pub const RETENTION_DAYS: u64 = quarantine::RETENTION_SECONDS / 86_400;
pub const NEWEST_RETENTION_DAYS: u64 = quarantine::NEWEST_RETENTION_SECONDS / 86_400;
const RECOVERY_LOCK_SUFFIX: &str = ".recovery.lock";
const DAY_SECONDS: u64 = 86_400;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CredentialDisposition {
    Kept,
    Absent,
}

impl CredentialDisposition {
    pub const fn code(self) -> &'static str {
        match self {
            Self::Kept => "kept",
            Self::Absent => "absent",
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Recovery {
    pub reason: UnreadableReason,
    pub set_aside: String,
    pub credential: CredentialDisposition,
    pub recovered_at: u64,
}

#[derive(Debug)]
pub struct Recovered<T> {
    pub value: T,
    pub recovery: Option<Recovery>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum RecoveryRefused {
    Disabled(&'static str),
    MachineScope,
    OutsideUserScope,
    Repeated { recent: usize },
    KeyRecordedElsewhere,
    AbsenceUnconfirmed,
    AbsencePending,
    InUse,
    KeySourceNotDefinitive,
}

impl RecoveryRefused {
    fn leaves_store_unavailable(&self) -> bool {
        matches!(
            self,
            Self::KeyRecordedElsewhere
                | Self::AbsenceUnconfirmed
                | Self::AbsencePending
                | Self::InUse
                | Self::KeySourceNotDefinitive
        )
    }
}

impl fmt::Display for RecoveryRefused {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Disabled(reason) => write!(
                formatter,
                "local data that cannot be opened is not set aside automatically here ({reason}); ask your IT administrator to repair it"
            ),
            Self::MachineScope => formatter.write_str(
                "this local data belongs to the machine-wide Ellmgate installation and is never set aside by a user's Ellmgate; ask your IT administrator to repair it",
            ),
            Self::OutsideUserScope => formatter.write_str(
                "this local data is outside the user's Ellmgate data folder, so it is not set aside automatically; ask your IT administrator to repair it",
            ),
            Self::Repeated { recent } => write!(
                formatter,
                "local data on this device was already set aside {recent} times in the last {RETENTION_DAYS} days, so it is not set aside again; ask your IT administrator to check the operating-system credential store"
            ),
            Self::KeyRecordedElsewhere => formatter.write_str(
                "this local data records a different encryption key that may still be in the operating-system credential store, so it was not set aside; ask your IT administrator to check whether the user profile or the Ellmgate data folder was moved",
            ),
            Self::AbsenceUnconfirmed => formatter.write_str(
                "the operating-system credential store did not confirm that the encryption key is missing, so the local data was not set aside; unlock the credential store and try again",
            ),
            Self::AbsencePending => formatter.write_str(
                "the encryption key for this local data was not found in the operating-system credential store, so nothing was changed yet; if it is still missing when Ellmgate opens this data again a few minutes from now, the local data is set aside and replaced by an empty store",
            ),
            Self::InUse => formatter.write_str(
                "another Ellmgate app on this device is still using this local data, so it was not set aside; quit every Ellmgate app (Desktop, terminal and VS Code windows) and start again",
            ),
            Self::KeySourceNotDefinitive => formatter.write_str(
                "the storage key source could not confirm that this local data's own encryption key is unusable, so nothing was set aside; ask your IT administrator to check the storage key configuration",
            ),
        }
    }
}

impl std::error::Error for RecoveryRefused {}

#[derive(Clone, Debug)]
pub struct RecoveryPolicy {
    user_root: Option<PathBuf>,
    machine_roots: Vec<PathBuf>,
    disabled: &'static str,
    set_aside_cap: Option<u64>,
}

impl RecoveryPolicy {
    pub fn user_scope(user_root: PathBuf) -> Self {
        Self {
            user_root: Some(user_root),
            machine_roots: default_machine_roots(),
            disabled: "",
            set_aside_cap: None,
        }
    }

    pub fn disabled(reason: &'static str) -> Self {
        Self {
            user_root: None,
            machine_roots: Vec::new(),
            disabled: reason,
            set_aside_cap: None,
        }
    }

    pub fn with_machine_roots(self, machine_roots: Vec<PathBuf>) -> Self {
        Self {
            machine_roots,
            ..self
        }
    }

    pub fn with_set_aside_retention_days(self, days: Option<u64>) -> Self {
        Self {
            set_aside_cap: days.map(|days| days.saturating_mul(DAY_SECONDS)),
            ..self
        }
    }

    pub fn user_root(&self) -> Option<&Path> {
        self.user_root.as_deref()
    }

    pub(crate) fn check_scope(&self, root: &Path) -> std::result::Result<(), RecoveryRefused> {
        let Some(user_root) = &self.user_root else {
            return Err(RecoveryRefused::Disabled(self.disabled));
        };
        let canonical_root = root.canonicalize().ok();
        let canonical_user = user_root.canonicalize().ok();
        let under_machine = |candidate: &Path| {
            self.machine_roots.iter().any(|machine| {
                candidate.starts_with(machine)
                    || machine
                        .canonicalize()
                        .is_ok_and(|machine| candidate.starts_with(machine))
            })
        };
        let candidates = [
            Some(root),
            canonical_root.as_deref(),
            Some(user_root.as_path()),
        ];
        if candidates.into_iter().flatten().any(under_machine)
            || canonical_user.as_deref().is_some_and(under_machine)
        {
            return Err(RecoveryRefused::MachineScope);
        }
        match (canonical_root, canonical_user) {
            (Some(root), Some(user)) if root != user && root.starts_with(&user) => Ok(()),
            _ => Err(RecoveryRefused::OutsideUserScope),
        }
    }
}

fn default_machine_roots() -> Vec<PathBuf> {
    let machine = crate::managed_paths::machine_dir().ok();
    #[cfg(target_os = "windows")]
    let program_data = crate::machine_trust::program_data_dir().ok();
    #[cfg(not(target_os = "windows"))]
    let program_data: Option<PathBuf> = None;
    [machine, program_data].into_iter().flatten().collect()
}

impl SecureStore {
    pub fn open_recovering(
        root: PathBuf,
        binding: Binding,
        policy: &RecoveryPolicy,
    ) -> Result<Recovered<Self>> {
        Self::open_recovering_then(root, binding, policy, Ok)
    }

    pub fn open_recovering_then<T>(
        root: PathBuf,
        binding: Binding,
        policy: &RecoveryPolicy,
        then: impl FnMut(SecureStore) -> Result<T>,
    ) -> Result<Recovered<T>> {
        let source = crate::os_key_source::default_key_source()?;
        run(
            Request {
                root,
                binding,
                policy,
                source,
                now: now_seconds(),
            },
            then,
        )
    }

    pub fn recovery_marker(&self) -> Result<Option<RecoveryMarker>> {
        quarantine::read_marker(&self.root)
    }
}

pub fn was_recovered(root: &Path) -> bool {
    let marked = quarantine::marker_present(root);
    let set_aside = match (root.parent(), quarantine::store_name(root)) {
        (Some(parent), Ok(store)) => quarantine::quarantines(parent, store)
            .map(|found| !found.is_empty())
            .unwrap_or(true),
        _ => true,
    };
    marked || set_aside
}

pub(crate) fn now_seconds() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or_default()
}

pub(crate) struct Request<'a> {
    pub(crate) root: PathBuf,
    pub(crate) binding: Binding,
    pub(crate) policy: &'a RecoveryPolicy,
    pub(crate) source: Arc<dyn KeySource>,
    pub(crate) now: u64,
}

pub(crate) fn run<T>(
    request: Request<'_>,
    mut then: impl FnMut(SecureStore) -> Result<T>,
) -> Result<Recovered<T>> {
    #[cfg(any(test, feature = "deny-real-data"))]
    crate::real_data_guard::assert_not_real_user_data(&request.root);
    let Some((parent, store)) = lock_scope(&request) else {
        return attempt_or_recover(&request, None, &mut then);
    };
    let lock = open_recovery_lock(&recovery_lock_file(&parent, &store))
        .map_err(|error| error.context(StorageUnavailable))?;
    let in_use = in_use_lock::in_use_path(&parent, &store);
    let result = attempt_or_recover(&request, Some(&in_use), &mut then);
    let unlocked = unlock(&lock);
    let value = result?;
    unlocked?;
    Ok(value)
}

fn lock_scope(request: &Request<'_>) -> Option<(PathBuf, String)> {
    let user_root = request.policy.user_root()?;
    let inside = request.root != user_root && request.root.starts_with(user_root);
    if !inside && request.policy.check_scope(&request.root).is_err() {
        return None;
    }
    let parent = request.root.parent()?;
    let store = quarantine::store_name(&request.root).ok()?;
    Some((parent.to_path_buf(), store.to_string()))
}

pub(crate) fn recovery_lock_file(parent: &Path, store: &str) -> PathBuf {
    parent.join(format!(".{store}{RECOVERY_LOCK_SUFFIX}"))
}

pub(crate) fn open_recovery_lock(path: &Path) -> Result<File> {
    if let Some(parent) = path.parent()
        && !parent.is_dir()
    {
        private_fs::create_private_root(parent)?;
    }
    let lock = private_fs::open_lock_file(path)?;
    lock_exclusive(&lock)?;
    Ok(lock)
}

struct Opened<T> {
    value: T,
    account: String,
}

fn open_held(request: &Request<'_>, in_use: Option<&Path>) -> Result<SecureStore> {
    let held = in_use.map(in_use_lock::hold).transpose()?;
    let store = SecureStore::open_with_source(
        request.root.clone(),
        request.binding.clone(),
        Arc::clone(&request.source),
    )?;
    Ok(store.holding(held))
}

fn attempt<T>(
    request: &Request<'_>,
    in_use: Option<&Path>,
    recorded: Option<&str>,
    then: &mut impl FnMut(SecureStore) -> Result<T>,
) -> Result<Opened<T>> {
    let store = open_held(request, in_use)?;
    if store.probe_existing_data().key_rejected() {
        if let Some(recorded) = recorded.filter(|recorded| *recorded != store.account) {
            let _ = record_account_marker(&store.root, recorded);
        }
        return Err(unreadable(UnreadableReason::KeyRejected));
    }
    recovery_absence::clear(&store.root);
    let account = store.account.clone();
    Ok(Opened {
        value: then(store)?,
        account,
    })
}

fn refusal(cause: anyhow::Error, refused: RecoveryRefused) -> anyhow::Error {
    if refused.leaves_store_unavailable() {
        return cause.context(refused).context(StorageUnavailable);
    }
    cause.context(refused)
}

fn attempt_or_recover<T>(
    request: &Request<'_>,
    in_use: Option<&Path>,
    then: &mut impl FnMut(SecureStore) -> Result<T>,
) -> Result<Recovered<T>> {
    let recorded = stored_account_id(&request.root);
    let recorded_account = recorded.as_ref().ok().and_then(Option::as_deref);
    let cause = match attempt(request, in_use, recorded_account, then) {
        Ok(opened) => {
            prune_expired(request, &opened.account);
            return Ok(Recovered {
                value: opened.value,
                recovery: None,
            });
        }
        Err(error) => error,
    };
    let Some(reason) = unreadable_reason(&cause) else {
        return Err(cause.context(StorageUnavailable));
    };
    let checked = request
        .policy
        .check_scope(&request.root)
        .and_then(|()| check_recent(request))
        .and_then(|()| confirm_definitive(request, reason, recorded));
    if let Err(refused) = checked {
        return Err(refusal(cause, refused));
    }
    recover(request, in_use, reason, then).map_err(|error| {
        match error.downcast::<RecoveryRefused>() {
            Ok(refused) => refusal(cause, refused),
            Err(error) => cause
                .context(format!("{error:#}"))
                .context(StorageUnavailable),
        }
    })
}

fn check_recent(request: &Request<'_>) -> std::result::Result<(), RecoveryRefused> {
    let (Some(parent), Ok(store)) = (request.root.parent(), quarantine::store_name(&request.root))
    else {
        return Ok(());
    };
    match quarantine::recent_count(parent, store, request.now) {
        Ok(recent) if recent >= MAX_RECENT_RECOVERIES => Err(RecoveryRefused::Repeated { recent }),
        _ => Ok(()),
    }
}

fn computed_account(request: &Request<'_>) -> Result<String> {
    let canonical = request
        .root
        .canonicalize()
        .context("could not resolve the unreadable local data")?;
    let generation = quarantine::root_generation(&canonical)?;
    account_for(
        &root_id_of(&canonical),
        &request.binding,
        generation.as_deref(),
    )
}

fn confirm_definitive(
    request: &Request<'_>,
    reason: UnreadableReason,
    recorded: Result<Option<String>>,
) -> std::result::Result<(), RecoveryRefused> {
    if reason == UnreadableReason::IncompatibleData {
        return Ok(());
    }
    if reason == UnreadableReason::KeyMalformed && !request.source.malformed_is_definitive() {
        return Err(RecoveryRefused::KeySourceNotDefinitive);
    }
    let recorded = recorded.map_err(|_| RecoveryRefused::KeyRecordedElsewhere)?;
    let computed = computed_account(request).map_err(|_| RecoveryRefused::KeyRecordedElsewhere)?;
    let gone = |account: &str| matches!(request.source.exists(account), Ok(false));
    let elsewhere = recorded.filter(|recorded| *recorded != computed);
    let recorded_present = || elsewhere.as_deref().is_some_and(|recorded| !gone(recorded));
    if recorded_present() {
        return Err(RecoveryRefused::KeyRecordedElsewhere);
    }
    if reason != UnreadableReason::KeyMissing {
        return Ok(());
    }
    request
        .source
        .confirm_absence()
        .map_err(|_| RecoveryRefused::AbsenceUnconfirmed)?;
    if !gone(&computed) {
        return Err(RecoveryRefused::AbsenceUnconfirmed);
    }
    if recorded_present() {
        return Err(RecoveryRefused::KeyRecordedElsewhere);
    }
    let canonical = request
        .root
        .canonicalize()
        .map_err(|_| RecoveryRefused::AbsenceUnconfirmed)?;
    match recovery_absence::confirmed(&canonical, &computed, request.now) {
        Ok(true) => Ok(()),
        Ok(false) => Err(RecoveryRefused::AbsencePending),
        Err(_) => Err(RecoveryRefused::AbsenceUnconfirmed),
    }
}

fn prune_rules<'a>(request: &'a Request<'_>, live_account: &'a str) -> Prune<'a> {
    Prune {
        now: request.now,
        source: request.source.as_ref(),
        live_account,
        cap: request.policy.set_aside_cap,
    }
}

fn prune_expired(request: &Request<'_>, live_account: &str) {
    if request.policy.check_scope(&request.root).is_err() {
        return;
    }
    if let (Some(parent), Ok(store)) =
        (request.root.parent(), quarantine::store_name(&request.root))
    {
        let _ = quarantine::prune(parent, store, prune_rules(request, live_account));
    }
}

fn set_aside_record(
    request: &Request<'_>,
    reason: UnreadableReason,
    canonical: &Path,
) -> Result<SetAsideRecord> {
    let generation = quarantine::root_generation(canonical)?;
    let account = account_for(
        &root_id_of(canonical),
        &request.binding,
        generation.as_deref(),
    )?;
    Ok(SetAsideRecord {
        v: 2,
        reason: reason.code().to_string(),
        set_aside_at: request.now,
        key_account: Some(account),
        key_present: reason != UnreadableReason::KeyMissing,
        key_generation: generation,
        recorded_account: stored_account_id(canonical).ok().flatten(),
    })
}

fn move_unused_aside(root: &Path, in_use: &Path, now: u64) -> Result<Quarantine> {
    let claim =
        in_use_lock::claim(in_use)?.ok_or_else(|| anyhow::Error::new(RecoveryRefused::InUse))?;
    let moved = quarantine::move_aside(root, now);
    let _ = claim.release();
    moved
}

fn recover<T>(
    request: &Request<'_>,
    in_use: Option<&Path>,
    reason: UnreadableReason,
    then: &mut impl FnMut(SecureStore) -> Result<T>,
) -> Result<Recovered<T>> {
    let Some(in_use) = in_use else {
        return Err(anyhow::Error::new(RecoveryRefused::OutsideUserScope));
    };
    let root = &request.root;
    let parent = root
        .parent()
        .ok_or_else(|| anyhow!("local storage directory has no parent"))?;
    let store = quarantine::store_name(root)?;
    let recent = quarantine::recent_count(parent, store, request.now)?;
    if recent >= MAX_RECENT_RECOVERIES {
        return Err(anyhow::Error::new(RecoveryRefused::Repeated { recent }));
    }
    let canonical = root
        .canonicalize()
        .context("could not resolve the unreadable local data")?;
    let record = set_aside_record(request, reason, &canonical)?;
    let fresh_generation = quarantine::new_generation()?;
    let fresh_account = account_for(
        &root_id_of(&canonical),
        &request.binding,
        Some(&fresh_generation),
    )?;
    let credential = match reason {
        UnreadableReason::KeyMissing => CredentialDisposition::Absent,
        _ => CredentialDisposition::Kept,
    };
    let moved = move_unused_aside(root, in_use, request.now)?;
    let _ = quarantine::write_record(&moved, &record);
    let recovery = Recovery {
        reason,
        set_aside: moved.name.clone(),
        credential,
        recovered_at: request.now,
    };
    let opened = match start_fresh(request, in_use, &recovery, fresh_generation, then) {
        Ok(opened) => opened,
        Err(error) => return Err(roll_back(request, &moved, &fresh_account, error)),
    };
    if let Some(user_root) = request.policy.user_root() {
        let _ = crate::recovery_notice::record_notice(user_root, store, &recovery);
    }
    let _ = quarantine::prune(parent, store, prune_rules(request, &opened.account));
    Ok(Recovered {
        value: opened.value,
        recovery: Some(recovery),
    })
}

fn start_fresh<T>(
    request: &Request<'_>,
    in_use: &Path,
    recovery: &Recovery,
    generation: String,
    then: &mut impl FnMut(SecureStore) -> Result<T>,
) -> Result<Opened<T>> {
    let marker = RecoveryMarker {
        v: 2,
        reason: recovery.reason.code().to_string(),
        recovered_at: recovery.recovered_at,
        set_aside: recovery.set_aside.clone(),
        generation: Some(generation),
    };
    quarantine::mark_fresh_root(&request.root, &marker)?;
    let store = open_held(request, Some(in_use))?;
    let account = store.account.clone();
    Ok(Opened {
        value: then(store)?,
        account,
    })
}

fn roll_back(
    request: &Request<'_>,
    moved: &Quarantine,
    fresh_account: &str,
    error: anyhow::Error,
) -> anyhow::Error {
    let restored = remove_fresh_root(&request.root).and_then(|()| {
        let _ = request.source.forget(fresh_account);
        quarantine::restore(moved, &request.root)
    });
    match restored {
        Ok(()) => error,
        Err(restore) => error.context(format!(
            "{restore:#}; the unreadable local data is in {}",
            moved.name
        )),
    }
}

fn remove_fresh_root(root: &Path) -> Result<()> {
    match ellmgate_safe_remove::remove_dir_all_checked(root) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error).context("could not remove the new empty local data"),
    }
}

#[cfg(any(test, feature = "test-support"))]
#[path = "recovery_testing.rs"]
pub mod testing;

#[cfg(test)]
#[path = "recovery_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "recovery_safety_tests.rs"]
mod safety_tests;

#[cfg(test)]
#[path = "recovery_guard_tests.rs"]
mod guard_tests;

#[cfg(test)]
#[path = "legacy_key_tests.rs"]
mod legacy_key_tests;
