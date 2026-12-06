use std::path::{Path, PathBuf};
use std::sync::Arc;

use super::testing::FakeCredentials;
use super::*;
use crate::recovery_notice::take_notices;
use crate::recovery_quarantine::{
    QUARANTINE_INFIX, RECOVERED_MARKER, SET_ASIDE_RECORD, SetAsideRecord, utc_stamp,
};
use crate::{is_unavailable, stored_account_id};

pub(super) const NOW: u64 = 1_800_000_000;
pub(super) const DAY: u64 = 86_400;

pub(super) struct Scratch {
    pub(super) base: PathBuf,
}

impl Scratch {
    pub(super) fn new(name: &str) -> Self {
        let mut random = [0u8; 6];
        getrandom::getrandom(&mut random).expect("random");
        let base = std::env::temp_dir().join(format!(
            "ellmgate-recovery-{name}-{}-{}",
            std::process::id(),
            hex::encode(random)
        ));
        std::fs::create_dir_all(&base).expect("scratch");
        Self { base }
    }

    pub(super) fn root(&self) -> PathBuf {
        self.base.join("config-trust")
    }

    pub(super) fn policy(&self) -> RecoveryPolicy {
        RecoveryPolicy::user_scope(self.base.clone()).with_machine_roots(Vec::new())
    }

    pub(super) fn quarantines(&self) -> Vec<PathBuf> {
        let mut found = std::fs::read_dir(&self.base)
            .expect("list")
            .flatten()
            .map(|entry| entry.path())
            .filter(|path| {
                path.file_name()
                    .and_then(|name| name.to_str())
                    .is_some_and(|name| name.starts_with("config-trust.unreadable-"))
            })
            .collect::<Vec<_>>();
        found.sort();
        found
    }

    pub(super) fn seeded_record(&self) -> bool {
        self.root().join("anchor-v2").join("console.json").is_file()
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.base);
    }
}

pub(super) fn binding() -> Binding {
    Binding::local(String::from("test-user")).expect("binding")
}

pub(super) fn seeded(scratch: &Scratch, credentials: &Arc<FakeCredentials>) -> String {
    let opened = credentials
        .open_recovering(scratch.root(), binding(), &scratch.policy(), NOW)
        .expect("create the store");
    assert!(opened.recovery.is_none());
    opened
        .value
        .write_json(&["anchor-v2", "console"], &"pinned-anchor")
        .expect("write");
    opened.value.account_id().to_string()
}

pub(super) fn reopen(
    scratch: &Scratch,
    credentials: &Arc<FakeCredentials>,
) -> Result<Recovered<SecureStore>> {
    reopen_at(scratch, credentials, NOW)
}

pub(super) fn reopen_at(
    scratch: &Scratch,
    credentials: &Arc<FakeCredentials>,
    now: u64,
) -> Result<Recovered<SecureStore>> {
    credentials.open_recovering(scratch.root(), binding(), &scratch.policy(), now)
}

pub(super) fn reopen_after_confirmed_absence(
    scratch: &Scratch,
    credentials: &Arc<FakeCredentials>,
) -> Result<Recovered<SecureStore>> {
    assert_eq!(
        expect_refused(reopen(scratch, credentials)),
        RecoveryRefused::AbsencePending
    );
    assert!(scratch.quarantines().is_empty());
    reopen_at(scratch, credentials, NOW + ABSENCE_CONFIRM_SECONDS)
}

pub(super) fn recovered(result: Result<Recovered<SecureStore>>) -> (SecureStore, Recovery) {
    let opened = result.expect("the store is recovered");
    let recovery = opened.recovery.expect("a recovery is reported");
    (opened.value, recovery)
}

pub(super) fn failed<T>(result: Result<T>, reason: &str) -> anyhow::Error {
    match result {
        Ok(_) => panic!("{reason}"),
        Err(error) => error,
    }
}

pub(super) fn set_aside_record(quarantine: &Path) -> SetAsideRecord {
    let raw = std::fs::read(quarantine.join(SET_ASIDE_RECORD)).expect("set-aside record");
    serde_json::from_slice(&raw).expect("set-aside record json")
}

pub(super) fn assert_unchanged(scratch: &Scratch) {
    assert!(scratch.quarantines().is_empty());
    assert!(!scratch.root().join(RECOVERED_MARKER).exists());
    assert!(scratch.seeded_record());
    assert!(
        take_notices(&scratch.base, "test")
            .expect("notices")
            .is_empty()
    );
}

fn assert_fresh(store: &SecureStore, original_account: &str) {
    assert_eq!(store.list_all().expect("list"), Vec::<Vec<String>>::new());
    let marker = store.recovery_marker().expect("marker").expect("marked");
    assert!(marker.generation.is_some());
    assert!(was_recovered(store.root()));
    assert_ne!(store.account_id(), original_account);
}

#[test]
fn a_malformed_key_is_left_in_place_and_the_fresh_store_gets_its_own_key() {
    let scratch = Scratch::new("malformed");
    let credentials = FakeCredentials::new();
    let account = seeded(&scratch, &credentials);
    let malformed = b"raw-legacy-key-of-the-wrong-shape".to_vec();
    credentials.put(&account, &malformed);

    let (store, recovery) = recovered(reopen(&scratch, &credentials));
    assert_eq!(recovery.reason, UnreadableReason::KeyMalformed);
    assert_eq!(recovery.credential, CredentialDisposition::Kept);
    assert_eq!(recovery.recovered_at, NOW);
    assert_eq!(
        recovery.set_aside,
        format!("config-trust.unreadable-{}", utc_stamp(NOW))
    );
    assert_fresh(&store, &account);

    let quarantine = scratch.quarantines().pop().expect("set-aside folder");
    assert!(quarantine.join("anchor-v2").join("console.json").is_file());
    assert_eq!(
        stored_account_id(&quarantine).expect("marker"),
        Some(account.clone())
    );
    let record = set_aside_record(&quarantine);
    assert_eq!(record.reason, "key_malformed");
    assert_eq!(record.key_account.as_deref(), Some(account.as_str()));
    assert!(record.key_present);
    assert!(record.key_generation.is_some());
    assert_eq!(record.recorded_account.as_deref(), Some(account.as_str()));
    assert_eq!(credentials.get(&account), Some(malformed));
    let fresh_key = credentials.get(store.account_id()).expect("a new key");
    assert_eq!(fresh_key.len(), 64);
}

#[test]
fn a_recovered_store_keeps_opening_with_its_own_key_without_another_recovery() {
    let scratch = Scratch::new("stable");
    let credentials = FakeCredentials::new();
    let account = seeded(&scratch, &credentials);
    credentials.put(&account, b"raw-legacy-key-of-the-wrong-shape");
    let (store, _) = recovered(reopen(&scratch, &credentials));
    store
        .write_json(&["anchor-v2", "console"], &"new")
        .expect("write");
    let fresh = store.account_id().to_string();
    for _ in 0..3 {
        let opened = reopen(&scratch, &credentials).expect("reopen");
        assert!(opened.recovery.is_none());
        assert_eq!(opened.value.account_id(), fresh);
        assert_eq!(
            opened
                .value
                .read_json::<String>(&["anchor-v2", "console"])
                .expect("read"),
            Some(String::from("new"))
        );
    }
    assert_eq!(scratch.quarantines().len(), 1);
}

#[test]
fn a_missing_key_keeps_the_key_reference_with_the_set_aside_data() {
    let scratch = Scratch::new("missing");
    let credentials = FakeCredentials::new();
    let account = seeded(&scratch, &credentials);
    credentials.remove(&account);

    let (store, recovery) = recovered(reopen_after_confirmed_absence(&scratch, &credentials));
    assert_eq!(recovery.reason, UnreadableReason::KeyMissing);
    assert_eq!(recovery.credential, CredentialDisposition::Absent);
    assert_fresh(&store, &account);
    let quarantine = scratch.quarantines().pop().expect("set-aside folder");
    assert_eq!(
        stored_account_id(&quarantine).expect("marker"),
        Some(account.clone())
    );
    let record = set_aside_record(&quarantine);
    assert_eq!(record.key_account.as_deref(), Some(account.as_str()));
    assert!(!record.key_present);
    assert_eq!(record.recorded_account.as_deref(), Some(account.as_str()));
    assert_eq!(credentials.accounts(), vec![store.account_id().to_string()]);
}

#[test]
fn a_well_formed_key_that_does_not_open_the_data_is_rejected_and_left_in_place() {
    let scratch = Scratch::new("rejected");
    let credentials = FakeCredentials::new();
    let account = seeded(&scratch, &credentials);
    let other = "ab".repeat(32);
    credentials.put(&account, other.as_bytes());

    let (store, recovery) = recovered(reopen(&scratch, &credentials));
    assert_eq!(recovery.reason, UnreadableReason::KeyRejected);
    assert_eq!(recovery.credential, CredentialDisposition::Kept);
    assert_fresh(&store, &account);
    assert_eq!(credentials.get(&account), Some(other.into_bytes()));
}

#[test]
fn data_the_caller_cannot_use_is_set_aside_with_its_still_valid_key() {
    let scratch = Scratch::new("incompatible");
    let credentials = FakeCredentials::new();
    let account = seeded(&scratch, &credentials);
    let original_key = credentials.get(&account).expect("key");
    let opened =
        credentials
            .open_recovering_then(scratch.root(), binding(), &scratch.policy(), NOW, |store| {
                match store.read_json::<String>(&["anchor-v2", "console"])? {
                    Some(_) => Err(crate::unreadable::unreadable(
                        UnreadableReason::IncompatibleData,
                    )),
                    None => Ok(store),
                }
            })
            .expect("recovered");
    let recovery = opened.recovery.expect("recovery");
    assert_eq!(recovery.reason, UnreadableReason::IncompatibleData);
    assert_ne!(opened.value.account_id(), account);
    let quarantine = scratch.quarantines().pop().expect("set-aside folder");
    assert!(set_aside_record(&quarantine).key_present);
    assert_eq!(credentials.get(&account), Some(original_key));
}

#[test]
fn a_locked_credential_store_fails_closed_and_changes_nothing() {
    let scratch = Scratch::new("locked");
    let credentials = FakeCredentials::new();
    let account = seeded(&scratch, &credentials);
    let writes = credentials.writes();
    credentials.set_locked(true);

    let error = failed(
        reopen(&scratch, &credentials),
        "a locked store fails closed",
    );
    assert!(is_unavailable(&error), "{error:#}");
    assert_eq!(unreadable_reason(&error), None);
    assert_unchanged(&scratch);
    assert_eq!(credentials.writes(), writes);

    credentials.set_locked(false);
    let opened = reopen(&scratch, &credentials).expect("unlocked");
    assert!(opened.recovery.is_none());
    assert_eq!(
        opened
            .value
            .read_json::<String>(&["anchor-v2", "console"])
            .expect("read"),
        Some(String::from("pinned-anchor"))
    );
    assert_eq!(credentials.accounts(), vec![account]);
}

#[test]
fn a_fresh_store_that_cannot_be_created_puts_the_data_back() {
    let scratch = Scratch::new("rollback");
    let credentials = FakeCredentials::new();
    let account = seeded(&scratch, &credentials);
    credentials.put(&account, &[0x24; 32]);
    credentials.set_refuse_store(true);

    let error = failed(reopen(&scratch, &credentials), "fresh key refused");
    assert!(is_unavailable(&error), "{error:#}");
    assert_unchanged(&scratch);
    assert_eq!(credentials.accounts(), vec![account.clone()]);
    assert_eq!(credentials.get(&account), Some(vec![0x24; 32]));
}

pub(super) fn expect_refused(result: Result<Recovered<SecureStore>>) -> RecoveryRefused {
    let error = failed(result, "recovery is refused");
    assert!(unreadable_reason(&error).is_some(), "{error:#}");
    error
        .downcast_ref::<RecoveryRefused>()
        .cloned()
        .unwrap_or_else(|| panic!("not a refusal: {error:#}"))
}

#[test]
fn machine_scope_and_disabled_policies_never_set_data_aside() {
    let scratch = Scratch::new("scope");
    let credentials = FakeCredentials::new();
    let account = seeded(&scratch, &credentials);
    credentials.remove(&account);

    let machine = RecoveryPolicy::user_scope(scratch.base.clone())
        .with_machine_roots(vec![scratch.base.clone()]);
    let refused =
        expect_refused(credentials.open_recovering(scratch.root(), binding(), &machine, NOW));
    assert_eq!(refused, RecoveryRefused::MachineScope);
    assert!(refused.to_string().contains("IT administrator"));

    let disabled = RecoveryPolicy::disabled("bot host");
    let refused =
        expect_refused(credentials.open_recovering(scratch.root(), binding(), &disabled, NOW));
    assert_eq!(refused, RecoveryRefused::Disabled("bot host"));

    let elsewhere = Scratch::new("scope-elsewhere");
    let outside = RecoveryPolicy::user_scope(elsewhere.base.clone()).with_machine_roots(Vec::new());
    let refused =
        expect_refused(credentials.open_recovering(scratch.root(), binding(), &outside, NOW));
    assert_eq!(refused, RecoveryRefused::OutsideUserScope);

    let own_root = RecoveryPolicy::user_scope(scratch.root()).with_machine_roots(Vec::new());
    let refused =
        expect_refused(credentials.open_recovering(scratch.root(), binding(), &own_root, NOW));
    assert_eq!(refused, RecoveryRefused::OutsideUserScope);

    assert_unchanged(&scratch);
}

pub(super) fn plant_quarantine(
    scratch: &Scratch,
    age_days: u64,
    key_account: Option<&str>,
    key_generation: Option<&str>,
) -> PathBuf {
    let stamp = utc_stamp(NOW - age_days * DAY);
    let path = scratch
        .base
        .join(format!("config-trust{QUARANTINE_INFIX}{stamp}"));
    std::fs::create_dir_all(&path).expect("planted");
    let record = SetAsideRecord {
        v: 2,
        reason: String::from("key_missing"),
        set_aside_at: NOW - age_days * DAY,
        key_account: key_account.map(str::to_string),
        key_present: key_account.is_some(),
        key_generation: key_generation.map(str::to_string),
        recorded_account: None,
    };
    std::fs::write(
        path.join(SET_ASIDE_RECORD),
        serde_json::to_vec(&record).expect("json"),
    )
    .expect("record");
    path
}

#[test]
fn repeated_recoveries_within_the_retention_window_are_refused() {
    let scratch = Scratch::new("repeated");
    let credentials = FakeCredentials::new();
    let account = seeded(&scratch, &credentials);
    for age in 0..MAX_RECENT_RECOVERIES as u64 {
        plant_quarantine(&scratch, age + 1, None, None);
    }
    credentials.remove(&account);
    let refused = expect_refused(reopen(&scratch, &credentials));
    assert_eq!(
        refused,
        RecoveryRefused::Repeated {
            recent: MAX_RECENT_RECOVERIES
        }
    );
    assert!(scratch.seeded_record());
}

#[test]
fn the_notice_is_recorded_once_and_taken_once_per_reader() {
    let scratch = Scratch::new("notice");
    let credentials = FakeCredentials::new();
    let account = seeded(&scratch, &credentials);
    credentials.put(&account, b"not-a-key");
    let (_, recovery) = recovered(reopen(&scratch, &credentials));

    let notices = take_notices(&scratch.base, "tui").expect("notices");
    assert_eq!(notices.len(), 1);
    assert_eq!(notices[0].store, "config-trust");
    assert_eq!(notices[0].reason, recovery.reason.code());
    assert_eq!(notices[0].recovered_at, NOW);
    assert_eq!(notices[0].text(), crate::recovery_notice::NOTICE_TEXT);
    assert!(
        take_notices(&scratch.base, "tui")
            .expect("again")
            .is_empty()
    );

    let reopened = reopen(&scratch, &credentials).expect("plain reopen");
    assert!(reopened.recovery.is_none());
    assert!(
        take_notices(&scratch.base, "tui")
            .expect("after reopen")
            .is_empty()
    );
    assert_eq!(scratch.quarantines().len(), 1);
}

#[test]
fn a_store_that_was_never_set_aside_is_not_reported_as_recovered() {
    let scratch = Scratch::new("never");
    let credentials = FakeCredentials::new();
    seeded(&scratch, &credentials);
    assert!(!was_recovered(&scratch.root()));
    let store = reopen(&scratch, &credentials).expect("open").value;
    assert_eq!(store.recovery_marker().expect("marker"), None);
}

#[test]
fn a_new_store_on_a_fresh_device_is_created_without_any_recovery() {
    let scratch = Scratch::new("fresh");
    let credentials = FakeCredentials::new();
    let opened = reopen(&scratch, &credentials).expect("open");
    assert!(opened.recovery.is_none());
    assert!(!was_recovered(&scratch.root()));
    assert!(scratch.quarantines().is_empty());
}

#[cfg(unix)]
#[test]
fn a_symlinked_store_root_is_never_set_aside() {
    let scratch = Scratch::new("symlink");
    let credentials = FakeCredentials::new();
    let real = scratch.base.join("real-store");
    let opened = credentials
        .open_recovering(real.clone(), binding(), &scratch.policy(), NOW)
        .expect("real store");
    opened.value.write_json(&["a"], &1).expect("write");
    let account = opened.value.account_id().to_string();
    credentials.remove(&account);
    std::os::unix::fs::symlink(&real, scratch.root()).expect("symlink");
    let error = failed(reopen(&scratch, &credentials), "symlink refused");
    assert!(is_unavailable(&error), "{error:#}");
    assert!(scratch.quarantines().is_empty());
    assert!(real.join("a.json").is_file());
}
