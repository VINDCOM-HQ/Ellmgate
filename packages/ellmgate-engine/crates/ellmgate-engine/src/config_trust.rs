use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, OnceLock, PoisonError};

use ellmgate_local_storage::SecureStore;

use crate::bot_mode::{self, BotMode};
use crate::config_signature::{self, PublicKey, TrustAnchor};
use crate::enrollment::acl::first_report;
use crate::enrollment::anchor::{self, Commit};
use crate::enrollment::console::{AdminConsole, read_enrollment_config};
use crate::enrollment::console_scoped::{
    Namespaces, console_key, read_console_scoped_unlocked, write_console_scoped_unlocked,
};
use crate::enrollment::policy::{PolicyInput, load_machine_policy};
use crate::enrollment::record::{
    self, MachineRecord, VerifiedRecord, load_machine_record, load_user_record,
};
use crate::enrollment::reroot::{Checkpoint, EngineEffects, Reroot, RerootEffects};

const ENROLLMENT_KEY_FIELD: &str = "configSigningPublicKey";
#[cfg(not(any(test, feature = "testing")))]
const INSTALLER_KEYVAULT_SERVICE: &str = "ellmgate-tui";
#[cfg(not(any(test, feature = "testing")))]
const INSTALLER_KEYVAULT_PIN: &str = "config-signing-public-key";
const STORE_BINDING: &str = "config-trust-v1";
pub(crate) const ANCHOR_NAMESPACES: Namespaces = Namespaces {
    current: "anchor-v2",
};

#[cfg(not(any(test, feature = "testing")))]
fn store() -> anyhow::Result<SecureStore> {
    static STORE: OnceLock<SecureStore> = OnceLock::new();
    if let Some(store) = STORE.get() {
        return Ok(store.clone());
    }
    let binding = ellmgate_local_storage::Binding::local(String::from(STORE_BINDING))?;
    let store = crate::storage_recovery::open(
        crate::storage::data_dir().join("config-trust"),
        binding,
        "config-trust",
    )?;
    let _ = STORE.set(store.clone());
    Ok(STORE.get().cloned().unwrap_or(store))
}

#[cfg(any(test, feature = "testing"))]
fn store() -> anyhow::Result<SecureStore> {
    crate::test_store::thread_store("config-trust", STORE_BINDING, [0x4d; 32])
}

#[cfg(debug_assertions)]
fn development_pin_from(raw: Option<String>) -> Option<PublicKey> {
    raw.and_then(|raw| config_signature::parse_pinned_key(&raw))
}

#[cfg(not(debug_assertions))]
fn development_pin_from(_: Option<String>) -> Option<PublicKey> {
    None
}

#[cfg(debug_assertions)]
fn development_pin_source() -> Option<String> {
    std::env::var("ELLMGATE_CONFIG_TRUST_ANCHOR").ok()
}

#[cfg(not(debug_assertions))]
fn development_pin_source() -> Option<String> {
    None
}

fn development_pin() -> Option<PublicKey> {
    development_pin_from(development_pin_source())
}

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub(crate) enum InstallerPin {
    #[default]
    Absent,
    Present(PublicKey),
    Unusable,
}

fn installer_pin_from(read: anyhow::Result<Option<String>>) -> InstallerPin {
    match read {
        Ok(Some(raw)) => match config_signature::parse_pinned_key(&raw) {
            Some(key) => InstallerPin::Present(key),
            None => {
                if first_report(String::from("installer_pin:malformed")) {
                    tracing::warn!(
                        event = "installer_pin",
                        outcome = "rejected",
                        reason = "malformed",
                        "the installer config signing key in the credential store is malformed; first-use trust is refused"
                    );
                }
                InstallerPin::Unusable
            }
        },
        Ok(None) => InstallerPin::Absent,
        Err(_) => {
            if first_report(String::from("installer_pin:unreadable")) {
                tracing::warn!(
                    event = "installer_pin",
                    outcome = "unavailable",
                    reason = "unreadable",
                    "the credential store could not be read for the installer config signing key; first-use trust is refused"
                );
            }
            InstallerPin::Unusable
        }
    }
}

#[cfg(not(any(test, feature = "testing")))]
fn read_installer_pin() -> anyhow::Result<Option<String>> {
    ellmgate_local_storage::installer_keyvault::read_installer_value(
        INSTALLER_KEYVAULT_SERVICE,
        INSTALLER_KEYVAULT_PIN,
    )
}

#[cfg(any(test, feature = "testing"))]
fn read_installer_pin() -> anyhow::Result<Option<String>> {
    Ok(None)
}

fn enrollment_pinned(dir: &Path) -> Option<PublicKey> {
    let value = read_enrollment_config(dir).ok().flatten()?;
    config_signature::public_key_from_value(value.get(ENROLLMENT_KEY_FIELD))
}

#[derive(Clone, Debug, Default)]
pub(crate) struct TrustInputs {
    pub(crate) machine_record: MachineRecord,
    pub(crate) policy: PolicyInput,
    pub(crate) installer: InstallerPin,
    pub(crate) enrollment_key: Option<PublicKey>,
    pub(crate) development_key: Option<PublicKey>,
    pub(crate) bot_mode: BotMode,
    pub(crate) store_recovered: bool,
}

impl TrustInputs {
    fn gather_with(
        console: &AdminConsole,
        dir: Option<&Path>,
        now: u64,
        installer: impl FnOnce() -> anyhow::Result<Option<String>>,
    ) -> Self {
        Self {
            machine_record: load_machine_record(console, now),
            policy: load_machine_policy(console),
            installer: installer_pin_from(installer()),
            enrollment_key: dir.and_then(enrollment_pinned),
            development_key: development_pin(),
            bot_mode: bot_mode::current(),
            store_recovered: false,
        }
    }

    fn after_recovery_of(self, store: &SecureStore) -> Self {
        Self {
            store_recovered: self.store_recovered || trust_store_was_set_aside(store),
            ..self
        }
    }

    fn allows_user_records(&self) -> bool {
        if self.bot_mode.is_bot() {
            return false;
        }
        match &self.policy {
            PolicyInput::Absent => true,
            PolicyInput::Usable(policy) => policy.allow_user_enrollment,
            PolicyInput::Rejected => false,
        }
    }

    fn expected_deployment(&self) -> Option<String> {
        self.policy
            .usable()
            .and_then(|policy| policy.expected_deployment_id.clone())
    }

    fn admits_user_record(&self, record: &VerifiedRecord) -> bool {
        let admitted = self
            .expected_deployment()
            .is_none_or(|expected| expected == record.deployment_id);
        if !admitted && first_report(String::from("record:user:policy_deployment")) {
            tracing::warn!(
                event = "enrollment_record",
                outcome = "rejected",
                source = "user",
                reason = "policy_deployment",
                "a user enrolment record names a different deployment than machine policy expects"
            );
        }
        admitted
    }

    fn first_use_allowed(&self) -> bool {
        !self.store_recovered && self.first_use_allowed_without_recovery()
    }

    fn first_use_refused_by_recovery(&self) -> bool {
        self.store_recovered && self.first_use_allowed_without_recovery()
    }

    fn first_use_allowed_without_recovery(&self) -> bool {
        !self.bot_mode.is_bot()
            && self.policy != PolicyInput::Rejected
            && self.installer != InstallerPin::Unusable
            && self.machine_record != MachineRecord::Rejected
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct Resolution {
    pub(crate) anchor: Option<TrustAnchor>,
    pub(crate) expected_deployment: Option<String>,
    pub(crate) first_use_allowed: bool,
    pub(crate) trust_set_aside: bool,
}

impl Resolution {
    pub(crate) fn bound_deployment(&self) -> Option<&str> {
        self.anchor
            .as_ref()
            .and_then(|anchor| anchor.deployment_id.as_deref())
    }

    fn pinned(anchor: TrustAnchor, inputs: &TrustInputs) -> Self {
        let expected_deployment = anchor
            .deployment_id
            .is_none()
            .then(|| inputs.expected_deployment())
            .flatten();
        Self {
            anchor: Some(anchor),
            expected_deployment,
            first_use_allowed: false,
            trust_set_aside: false,
        }
    }
}

#[derive(Debug, Eq, PartialEq)]
enum Decision {
    Reroot(TrustAnchor),
    Use(TrustAnchor),
    FirstUse(Resolution),
}

fn first_use(inputs: &TrustInputs) -> Resolution {
    let expected_deployment = inputs.expected_deployment();
    let installer = match &inputs.installer {
        InstallerPin::Present(key) => Some(key.clone()),
        InstallerPin::Absent | InstallerPin::Unusable => None,
    };
    let pinned_keys = inputs
        .policy
        .usable()
        .map(|policy| policy.pinned_keys.clone())
        .filter(|keys| !keys.is_empty())
        .or_else(|| {
            installer
                .or_else(|| inputs.enrollment_key.clone())
                .or_else(|| inputs.development_key.clone())
                .map(|key| vec![key])
        });
    let anchor = pinned_keys.and_then(|keys| {
        let first = keys.first()?.clone();
        Some(TrustAnchor {
            deployment_id: expected_deployment.clone(),
            keys,
            ..TrustAnchor::from_key(first)
        })
    });
    Resolution {
        first_use_allowed: anchor.is_none() && inputs.first_use_allowed(),
        trust_set_aside: anchor.is_none() && inputs.first_use_refused_by_recovery(),
        anchor,
        expected_deployment,
    }
}

fn decide(
    stored: Option<TrustAnchor>,
    record: Option<VerifiedRecord>,
    inputs: &TrustInputs,
) -> Decision {
    match (stored, record) {
        (Some(stored), Some(record)) if stored.accepts_reroot_to(&record) => {
            Decision::Reroot(TrustAnchor::from_record(&record, Some(&stored)))
        }
        (Some(stored), _) => Decision::Use(stored),
        (None, Some(record)) => Decision::Reroot(TrustAnchor::from_record(&record, None)),
        (None, None) => Decision::FirstUse(first_use(inputs)),
    }
}

fn load_stored_unlocked(
    store: &SecureStore,
    console: &AdminConsole,
) -> anyhow::Result<Option<TrustAnchor>> {
    read_console_scoped_unlocked(store, ANCHOR_NAMESPACES, console, TrustAnchor::is_valid)
}

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub(crate) struct Bound {
    pub(crate) deployment: Option<String>,
    pub(crate) enrollment: Option<String>,
}

impl Bound {
    pub(crate) fn of(anchor: Option<&TrustAnchor>) -> Self {
        Self {
            deployment: anchor.and_then(|anchor| anchor.deployment_id.clone()),
            enrollment: anchor.and_then(|anchor| anchor.enrollment_id().map(str::to_string)),
        }
    }
}

type AnchorStamp = Option<[u8; 32]>;

fn anchor_stamp(store: &SecureStore, console: &AdminConsole) -> anyhow::Result<AnchorStamp> {
    store.record_version(&[ANCHOR_NAMESPACES.current, &console_key(console)])
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct BoundEntry {
    console: String,
    bound: Bound,
    stamp: Option<AnchorStamp>,
}

#[derive(Default)]
pub(crate) struct TrustState {
    entry: Mutex<Option<BoundEntry>>,
    generation: AtomicU64,
}

impl TrustState {
    fn entry(&self) -> MutexGuard<'_, Option<BoundEntry>> {
        self.entry.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(crate) fn generation(&self) -> u64 {
        self.generation.load(Ordering::SeqCst)
    }

    fn remember(
        &self,
        store: &SecureStore,
        console: &AdminConsole,
        anchor: Option<&TrustAnchor>,
    ) -> u64 {
        let next = BoundEntry {
            console: console.url().to_string(),
            bound: Bound::of(anchor),
            stamp: anchor_stamp(store, console).ok(),
        };
        let mut entry = self.entry();
        let changed = entry
            .as_ref()
            .is_none_or(|current| current.console != next.console || current.bound != next.bound);
        *entry = Some(next);
        if changed {
            self.generation.fetch_add(1, Ordering::SeqCst);
        }
        self.generation()
    }

    fn cached(&self, console: &AdminConsole, stamp: &AnchorStamp) -> Option<Bound> {
        self.entry()
            .as_ref()
            .filter(|entry| entry.console == console.url() && entry.stamp.as_ref() == Some(stamp))
            .map(|entry| entry.bound.clone())
    }
}

fn trust_state() -> &'static TrustState {
    static STATE: OnceLock<TrustState> = OnceLock::new();
    STATE.get_or_init(TrustState::default)
}

pub(crate) fn generation() -> u64 {
    trust_state().generation()
}

fn bound_trust_in(state: &TrustState, store: &SecureStore, console: &AdminConsole) -> Bound {
    let Ok(stamp) = anchor_stamp(store, console) else {
        return Bound::default();
    };
    if let Some(bound) = state.cached(console, &stamp) {
        return bound;
    }
    store
        .with_exclusive_lock(|| {
            let stored = load_stored_unlocked(store, console)?;
            state.remember(store, console, stored.as_ref());
            Ok(Bound::of(stored.as_ref()))
        })
        .unwrap_or_default()
}

pub(crate) fn stored_anchor(console: &AdminConsole) -> Option<TrustAnchor> {
    let store = store().ok()?;
    store
        .with_exclusive_lock(|| load_stored_unlocked(&store, console))
        .ok()
        .flatten()
}

pub(crate) fn bound_trust(console: &AdminConsole) -> Bound {
    store()
        .map(|store| bound_trust_in(trust_state(), &store, console))
        .unwrap_or_default()
}

fn confirm_in(
    state: &TrustState,
    store: &SecureStore,
    console: &AdminConsole,
    expected: &Bound,
    generation: u64,
    on_changed: &dyn Fn() -> anyhow::Result<()>,
) -> anyhow::Result<bool> {
    store.with_exclusive_lock(|| {
        let stored = load_stored_unlocked(store, console)?;
        let unchanged = Bound::of(stored.as_ref()) == *expected && state.generation() == generation;
        if !unchanged {
            on_changed()?;
        }
        Ok(unchanged)
    })
}

pub(crate) fn confirm_binding_now(
    console: &AdminConsole,
    expected: &Bound,
    generation: u64,
    on_changed: &dyn Fn() -> anyhow::Result<()>,
) -> anyhow::Result<bool> {
    confirm_in(
        trust_state(),
        &store()?,
        console,
        expected,
        generation,
        on_changed,
    )
}

struct Resolver<'a> {
    state: &'a TrustState,
    store: &'a SecureStore,
    console: &'a AdminConsole,
    effects: &'a dyn RerootEffects,
    now: u64,
}

impl Resolver<'_> {
    fn reroot(&self) -> Reroot<'_> {
        Reroot {
            store: self.store,
            namespaces: ANCHOR_NAMESPACES,
            console: self.console,
            effects: self.effects,
        }
    }

    fn resolve(&self, inputs: TrustInputs, checkpoint: Checkpoint) -> anyhow::Result<Resolution> {
        let inputs = inputs.after_recovery_of(self.store);
        self.store.with_exclusive_lock(|| {
            inputs.require_bot_pin().map_err(anyhow::Error::new)?;
            if inputs.bot_mode.is_bot() {
                self.reroot()
                    .discard_pending_unless(|anchor| inputs.admits_reroot_target(anchor))?;
            }
            self.reroot().resume(&mut *checkpoint)?;
            let stored = load_stored_unlocked(self.store, self.console)?;
            let user = if inputs.allows_user_records() {
                load_user_record(self.store, self.console, self.now)?
                    .filter(|record| inputs.admits_user_record(record))
            } else {
                None
            };
            if inputs.policy == PolicyInput::Rejected && stored.is_some() {
                return Err(anyhow::Error::new(PolicyUnusable));
            }
            let machine = inputs
                .machine_record
                .verified()
                .filter(|record| inputs.admits_machine_record(record));
            let newest = record::newest(machine, user);
            let decision = decide(stored, newest, &inputs);
            if let Decision::Use(anchor) = &decision {
                inputs.admits_stored(anchor).map_err(anyhow::Error::new)?;
            }
            let (resolution, anchor) = match decision {
                Decision::Reroot(anchor) => {
                    let saved = self.reroot().begin(anchor, &mut *checkpoint)?;
                    (Resolution::pinned(saved.clone(), &inputs), Some(saved))
                }
                Decision::Use(anchor) => {
                    (Resolution::pinned(anchor.clone(), &inputs), Some(anchor))
                }
                Decision::FirstUse(resolution) => {
                    if resolution.trust_set_aside {
                        report_first_use_refused(self.store.root(), self.console);
                    }
                    (resolution, None)
                }
            };
            self.state
                .remember(self.store, self.console, anchor.as_ref());
            Ok(resolution)
        })
    }
}

fn report_first_use_refused(root: &Path, console: &AdminConsole) {
    static REPORTED: Mutex<Vec<(PathBuf, String)>> = Mutex::new(Vec::new());
    let seen = (root.to_path_buf(), console.url().to_string());
    let mut reported = REPORTED.lock().unwrap_or_else(PoisonError::into_inner);
    if reported.contains(&seen) {
        return;
    }
    reported.push(seen);
    drop(reported);
    tracing::warn!(
        event = "first_use_refused",
        reason = "store_recovered",
        console_host = %console.host(),
        "this device's trust store was set aside and the device has no enrolment with this admin console, so its signing key is not trusted on first use; enrol the device with this admin console, or deploy a pinned signing key"
    );
}

fn trust_store_was_set_aside(store: &SecureStore) -> bool {
    ellmgate_local_storage::recovery::was_recovered(store.root())
}

pub(crate) fn trust_set_aside_without_enrolment(console: Option<&AdminConsole>) -> bool {
    store().is_ok_and(|store| {
        set_aside_without_enrolment(&store, console, &|console| {
            load_machine_record(console, now_seconds())
                .verified()
                .is_some()
        })
    })
}

fn set_aside_without_enrolment(
    store: &SecureStore,
    console: Option<&AdminConsole>,
    machine_enrolled: &dyn Fn(&AdminConsole) -> bool,
) -> bool {
    trust_store_was_set_aside(store)
        && console.is_none_or(|console| {
            !machine_enrolled(console) && !holds_user_trust_for(store, console)
        })
}

fn holds_user_trust_for(store: &SecureStore, console: &AdminConsole) -> bool {
    let record = load_user_record(store, console, now_seconds())
        .map(|record| record.is_some())
        .unwrap_or(true);
    let anchor = store
        .with_exclusive_lock(|| load_stored_unlocked(store, console))
        .map(|anchor| anchor.is_some())
        .unwrap_or(true);
    record || anchor
}

#[derive(Debug)]
pub(crate) struct PolicyUnusable;

impl std::fmt::Display for PolicyUnusable {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(
            "the machine enrolment policy cannot be used, so the stored trust anchor is not used",
        )
    }
}

impl std::error::Error for PolicyUnusable {}

pub(crate) fn is_policy_unusable(error: &anyhow::Error) -> bool {
    error.downcast_ref::<PolicyUnusable>().is_some()
}

pub(crate) fn is_bot_trust_unpinned(error: &anyhow::Error) -> bool {
    error.downcast_ref::<bot::BotTrustUnpinned>().is_some()
}

#[cfg(test)]
pub(crate) fn bot_trust_unpinned_for_tests() -> anyhow::Error {
    bot::unpinned_for_tests()
}

fn now_seconds() -> u64 {
    crate::clock::now_ms() / 1000
}

fn resolve_anchor_now(console: &AdminConsole, dir: Option<&Path>) -> anyhow::Result<Resolution> {
    let now = now_seconds();
    let inputs = TrustInputs::gather_with(console, dir, now, read_installer_pin);
    Resolver {
        state: trust_state(),
        store: &store()?,
        console,
        effects: &EngineEffects,
        now,
    }
    .resolve(inputs, &mut |_| Ok(()))
}

pub(crate) async fn resolve_anchor(
    console: &AdminConsole,
    dir: Option<PathBuf>,
) -> anyhow::Result<Resolution> {
    let console = console.clone();
    crate::blocking::spawn_blocking(move || resolve_anchor_now(&console, dir.as_deref()))
        .await
        .map_err(|_| anyhow::anyhow!("trust resolution was interrupted"))?
}

#[derive(Debug)]
pub(crate) enum CommitError {
    Refused(anchor::CommitRefused),
    Storage(anyhow::Error),
}

impl std::fmt::Display for CommitError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Refused(refused) => refused.fmt(f),
            Self::Storage(error) => write!(f, "{error:#}"),
        }
    }
}

impl std::error::Error for CommitError {}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct Committed {
    pub(crate) anchor: TrustAnchor,
    pub(crate) generation: u64,
}

impl Committed {
    pub(crate) fn bound(&self) -> Bound {
        Bound::of(Some(&self.anchor))
    }
}

fn commit_in(
    state: &TrustState,
    store: &SecureStore,
    console: &AdminConsole,
    basis: Option<&TrustAnchor>,
    verified: TrustAnchor,
) -> Result<Committed, CommitError> {
    let mut refused = None;
    let committed = store.with_exclusive_lock(|| {
        let stored = load_stored_unlocked(store, console)?;
        let anchor = match anchor::commit(stored.as_ref(), basis, verified) {
            Ok(Commit::Write(anchor)) => {
                if !anchor.is_valid() {
                    anyhow::bail!("config trust anchor is malformed");
                }
                write_console_scoped_unlocked(store, ANCHOR_NAMESPACES, console, &anchor)?;
                anchor
            }
            Ok(Commit::Keep(anchor)) => anchor,
            Err(reason) => {
                refused = Some(reason);
                return Ok(None);
            }
        };
        let generation = state.remember(store, console, Some(&anchor));
        Ok(Some(Committed { anchor, generation }))
    });
    match (committed, refused) {
        (Ok(Some(committed)), _) => Ok(committed),
        (Ok(None), Some(reason)) => Err(CommitError::Refused(reason)),
        (Ok(None), None) => Err(CommitError::Storage(anyhow::anyhow!(
            "config trust anchor commit produced no result"
        ))),
        (Err(error), _) => Err(CommitError::Storage(error)),
    }
}

fn commit_verified_now(
    console: &AdminConsole,
    basis: Option<&TrustAnchor>,
    verified: TrustAnchor,
) -> Result<Committed, CommitError> {
    commit_in(
        trust_state(),
        &store().map_err(CommitError::Storage)?,
        console,
        basis,
        verified,
    )
}

pub(crate) async fn commit_verified(
    console: &AdminConsole,
    basis: Option<TrustAnchor>,
    verified: TrustAnchor,
) -> Result<Committed, CommitError> {
    let console = console.clone();
    crate::blocking::spawn_blocking(move || commit_verified_now(&console, basis.as_ref(), verified))
        .await
        .map_err(|_| CommitError::Storage(anyhow::anyhow!("trust commit was interrupted")))?
}

pub(crate) fn trust_store() -> anyhow::Result<SecureStore> {
    store()
}

#[path = "config_trust_bot.rs"]
mod bot;

#[cfg(test)]
#[path = "config_trust_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "config_trust_binding_tests.rs"]
mod binding_tests;

#[cfg(test)]
#[path = "config_trust_bot_tests.rs"]
mod bot_tests;

#[cfg(test)]
#[path = "config_trust_recovery_tests.rs"]
mod recovery_tests;

#[cfg(test)]
#[path = "config_trust_reenrol_tests.rs"]
mod reenrol_tests;
