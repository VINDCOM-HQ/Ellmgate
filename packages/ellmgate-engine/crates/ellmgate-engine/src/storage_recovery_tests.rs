use std::path::PathBuf;
use std::sync::Arc;

use ellmgate_engine_store::SessionOrigin;
use ellmgate_local_storage::recovery::testing::FakeCredentials;
use ellmgate_local_storage::recovery_notice::{NOTICE_TEXT, take_notices};
use ellmgate_local_storage::{RecoveryRefused, UnreadableReason, is_unavailable};
use serde_json::json;

use super::*;
use crate::storage::Storage;

const NOW: u64 = 1_800_000_000;

#[derive(Clone, Default)]
struct CapturedLog(Arc<std::sync::Mutex<Vec<u8>>>);

impl std::io::Write for CapturedLog {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        if let Ok(mut buffer) = self.0.lock() {
            buffer.extend_from_slice(bytes);
        }
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for CapturedLog {
    type Writer = CapturedLog;

    fn make_writer(&'a self) -> Self::Writer {
        self.clone()
    }
}

pub(crate) fn logged<T>(run: impl FnOnce() -> T) -> (T, String) {
    let captured = CapturedLog::default();
    let subscriber = tracing_subscriber::fmt()
        .with_writer(captured.clone())
        .with_ansi(false)
        .with_max_level(tracing::Level::TRACE)
        .finish();
    let value = tracing::subscriber::with_default(subscriber, run);
    let text = captured
        .0
        .lock()
        .map(|buffer| String::from_utf8_lossy(&buffer).into_owned())
        .unwrap_or_default();
    (value, text)
}

struct Device {
    base: PathBuf,
    credentials: Arc<FakeCredentials>,
}

impl Device {
    fn new(name: &str) -> Self {
        let base = std::env::temp_dir().join(format!(
            "ellmgate-storage-recovery-{name}-{}-{}",
            std::process::id(),
            crate::id_mint::scratch_token()
        ));
        std::fs::create_dir_all(&base).expect("device data folder");
        Self {
            base,
            credentials: FakeCredentials::new(),
        }
    }

    fn storage_root(&self) -> PathBuf {
        self.base.join("storage")
    }

    fn open(&self) -> anyhow::Result<Storage> {
        settle(
            "sessions",
            Storage::recovering_at(
                self.storage_root(),
                self.base.clone(),
                &self.credentials,
                NOW,
            ),
        )
    }

    fn only_account(&self) -> String {
        let accounts = self.credentials.accounts();
        assert_eq!(accounts.len(), 1, "{accounts:?}");
        accounts[0].clone()
    }

    fn set_aside(&self) -> Vec<PathBuf> {
        std::fs::read_dir(self.storage_root())
            .expect("list")
            .flatten()
            .map(|entry| entry.path())
            .filter(|path| {
                path.file_name()
                    .is_some_and(|name| name.to_string_lossy().starts_with("local.unreadable-"))
            })
            .collect()
    }
}

impl Drop for Device {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.base);
    }
}

fn with_session(device: &Device) {
    let storage = device.open().expect("open");
    storage
        .repository()
        .expect("repository")
        .create_session(
            "global",
            &json!({ "id": "sn_1", "title": "kept-safe" }),
            SessionOrigin::Local,
        )
        .expect("session");
}

#[test]
fn a_session_store_with_a_malformed_key_starts_fresh_and_logs_one_warning() {
    let device = Device::new("malformed-key");
    with_session(&device);
    device
        .credentials
        .put(&device.only_account(), b"corrupt-storage-key");

    let (storage, log) = logged(|| device.open());
    let storage = storage.expect("the engine starts instead of failing");
    assert!(
        storage
            .repository()
            .expect("repository")
            .sessions("global")
            .expect("sessions")
            .is_empty()
    );
    let set_aside = device.set_aside();
    assert_eq!(set_aside.len(), 1);
    assert!(set_aside[0].join("ellmgate.db").is_file());

    assert_eq!(log.matches("local_storage_recovered").count(), 1, "{log}");
    assert!(log.contains("WARN"), "{log}");
    assert!(log.contains("store=\"sessions\""), "{log}");
    assert!(log.contains("reason=\"key_malformed\""), "{log}");
    assert!(log.contains("credential=\"kept\""), "{log}");
    assert!(
        !log.contains(&device.base.to_string_lossy().into_owned()),
        "{log}"
    );
    for account in device.credentials.accounts() {
        assert!(!log.contains(&account), "{log}");
    }
    assert!(!log.contains("corrupt-storage-key"), "{log}");

    let notices = take_notices(&device.base, "tui").expect("notices");
    assert_eq!(notices.len(), 1);
    assert_eq!(notices[0].store, "local");
    assert_eq!(notices[0].text(), NOTICE_TEXT);
    assert!(take_notices(&device.base, "tui").expect("again").is_empty());

    drop(storage);
    let (again, log) = logged(|| device.open());
    again.expect("plain reopen");
    assert!(!log.contains("local_storage_recovered"), "{log}");
    assert_eq!(device.set_aside().len(), 1);
}

#[test]
fn a_database_without_its_sentinel_is_set_aside_with_its_key() {
    let device = Device::new("no-sentinel");
    with_session(&device);
    let key = device.credentials.get(&device.only_account());
    std::fs::remove_file(
        device
            .storage_root()
            .join("local")
            .join("meta")
            .join("store.json"),
    )
    .expect("drop the sentinel");

    let opened = Storage::recovering_at(
        device.storage_root(),
        device.base.clone(),
        &device.credentials,
        NOW,
    )
    .expect("recovered");
    let recovery = opened.recovery.expect("recovery");
    assert_eq!(recovery.reason, UnreadableReason::IncompatibleData);
    assert!(opened.value.ensure_access().is_ok());
    let kept = device
        .credentials
        .accounts()
        .into_iter()
        .filter_map(|account| device.credentials.get(&account))
        .any(|secret| Some(secret) == key);
    assert!(kept, "the key that opens the set-aside data is kept");
}

#[test]
fn a_locked_credential_store_fails_closed_without_touching_sessions() {
    let device = Device::new("locked");
    with_session(&device);
    device.credentials.set_locked(true);
    let (failed, log) = logged(|| device.open());
    let error = match failed {
        Ok(_) => panic!("a locked credential store must fail closed"),
        Err(error) => error,
    };
    assert!(is_unavailable(&error), "{error:#}");
    assert!(device.set_aside().is_empty());
    assert!(!log.contains("local_storage_recovered"), "{log}");
    device.credentials.set_locked(false);
    let storage = device.open().expect("unlocked");
    assert_eq!(
        storage
            .repository()
            .expect("repository")
            .sessions("global")
            .expect("sessions")
            .len(),
        1
    );
}

#[test]
fn a_bot_host_never_sets_local_data_aside() {
    let device = Device::new("bot");
    with_session(&device);
    device.credentials.remove(&device.only_account());
    let policy = policy_for(true, device.base.clone());
    let refused = device.credentials.open_recovering(
        device.storage_root().join("local"),
        ellmgate_local_storage::Binding::local(String::from("ellmgate-test-user"))
            .expect("binding"),
        &policy,
        NOW,
    );
    let error = match refused {
        Ok(_) => panic!("a bot host must not recover"),
        Err(error) => error,
    };
    assert_eq!(
        error.downcast_ref::<RecoveryRefused>(),
        Some(&RecoveryRefused::Disabled(BOT_HOST))
    );
    assert!(device.set_aside().is_empty());
    assert!(policy_for(false, device.base.clone()).user_root().is_some());
}

fn sentinel_path(device: &Device) -> PathBuf {
    device
        .storage_root()
        .join("local")
        .join("meta")
        .join("store.json")
}

fn rewrite_sentinel(device: &Device, sentinel: serde_json::Value) {
    let secure = device
        .credentials
        .open_recovering(
            device.storage_root().join("local"),
            ellmgate_local_storage::Binding::local(String::from("ellmgate-test-user"))
                .expect("binding"),
            &policy_for(false, device.base.clone()).with_machine_roots(Vec::new()),
            NOW,
        )
        .expect("the store opens")
        .value;
    secure
        .write_json(&crate::store::sqlite::SENTINEL_KEY, &sentinel)
        .expect("sentinel");
}

#[test]
fn a_sentinel_from_a_newer_build_is_never_set_aside() {
    let device = Device::new("newer-sentinel");
    with_session(&device);
    rewrite_sentinel(
        &device,
        json!({
            "format": "ellmgate.store",
            "schema": 7,
            "database": "ellmgate.db",
            "storeId": "unused",
            "addedByANewerBuild": true,
        }),
    );
    let (failed, log) = logged(|| device.open());
    let error = match failed {
        Ok(_) => panic!("a newer sentinel must fail closed"),
        Err(error) => error,
    };
    assert!(is_unavailable(&error), "{error:#}");
    assert_eq!(ellmgate_local_storage::unreadable_reason(&error), None);
    assert!(device.set_aside().is_empty());
    assert!(sentinel_path(&device).is_file());
    assert!(!log.contains("local_storage_recovered"), "{log}");
}

#[test]
fn a_sentinel_for_an_unknown_format_is_never_set_aside() {
    let device = Device::new("unknown-format");
    with_session(&device);
    rewrite_sentinel(
        &device,
        json!({
            "format": "ellmgate.store.v9",
            "schema": 1,
            "database": "ellmgate.db",
            "storeId": "unused",
        }),
    );
    let error = match device.open() {
        Ok(_) => panic!("an unknown sentinel format must fail closed"),
        Err(error) => error,
    };
    assert!(is_unavailable(&error), "{error:#}");
    assert!(device.set_aside().is_empty());
}

#[test]
fn a_legacy_schema_zero_sentinel_is_set_aside() {
    let device = Device::new("schema-zero");
    with_session(&device);
    rewrite_sentinel(
        &device,
        json!({
            "format": "ellmgate.store",
            "schema": 0,
            "database": "ellmgate.db",
            "storeId": "unused",
        }),
    );
    let opened = Storage::recovering_at(
        device.storage_root(),
        device.base.clone(),
        &device.credentials,
        NOW,
    )
    .expect("recovered");
    assert_eq!(
        opened.recovery.expect("recovery").reason,
        UnreadableReason::IncompatibleData
    );
    assert_eq!(device.set_aside().len(), 1);
}

fn identity() -> crate::storage::StorageBinding {
    crate::storage::StorageBinding {
        tenant_id: String::from("tenant-a"),
        issuer: String::from("https://issuer.example"),
        subject: String::from("user-1"),
    }
}

fn open_identity(device: &Device) -> anyhow::Result<ellmgate_local_storage::Recovered<Storage>> {
    Storage::recovering_identity_at(
        device.storage_root(),
        device.base.clone(),
        &device.credentials,
        NOW,
        identity(),
    )
}

fn identity_root(device: &Device) -> PathBuf {
    let namespace = ellmgate_local_storage::Binding::enterprise(
        String::from("tenant-a"),
        String::from("https://issuer.example"),
        String::from("user-1"),
    )
    .expect("binding")
    .namespace()
    .expect("namespace");
    device.storage_root().join("identities").join(namespace)
}

#[test]
fn an_identity_store_whose_database_belongs_to_another_store_is_set_aside_and_usable() {
    let device = Device::new("identity-mismatch");
    let first = open_identity(&device).expect("identity store");
    assert!(first.recovery.is_none());
    first
        .value
        .repository()
        .expect("repository")
        .create_session(
            "global",
            &json!({ "id": "sn_1", "title": "kept-safe" }),
            SessionOrigin::Local,
        )
        .expect("session");
    drop(first);
    let root = identity_root(&device);
    let secure = device
        .credentials
        .open_recovering(
            root.clone(),
            ellmgate_local_storage::Binding::enterprise(
                String::from("tenant-a"),
                String::from("https://issuer.example"),
                String::from("user-1"),
            )
            .expect("binding"),
            &policy_for(false, device.base.clone()).with_machine_roots(Vec::new()),
            NOW,
        )
        .expect("open")
        .value;
    secure
        .write_json(
            &crate::store::sqlite::SENTINEL_KEY,
            &json!({
                "format": "ellmgate.store",
                "schema": 1,
                "database": "ellmgate.db",
                "storeId": ellmgate_engine_store::new_store_id().expect("store id"),
            }),
        )
        .expect("sentinel");
    drop(secure);

    let reopened = open_identity(&device).expect("recovered instead of failing");
    assert_eq!(
        reopened.recovery.expect("recovery").reason,
        UnreadableReason::IncompatibleData
    );
    let repository = reopened
        .value
        .repository()
        .expect("the store is not faulted");
    assert!(repository.sessions("global").expect("sessions").is_empty());
    let parent = root.parent().expect("parent");
    let set_aside = std::fs::read_dir(parent)
        .expect("list")
        .flatten()
        .filter(|entry| entry.file_name().to_string_lossy().contains(".unreadable-"))
        .count();
    assert_eq!(set_aside, 1);
}

fn session_database(device: &Device) -> PathBuf {
    device.storage_root().join("local").join("ellmgate.db")
}

#[test]
fn a_corrupt_session_database_is_set_aside_and_the_engine_starts() {
    let device = Device::new("corrupt-database");
    with_session(&device);
    std::fs::write(session_database(&device), vec![0x5au8; 8192]).expect("damage the database");

    let opened = Storage::recovering_at(
        device.storage_root(),
        device.base.clone(),
        &device.credentials,
        NOW,
    )
    .expect("the engine starts instead of failing at every start");
    assert_eq!(
        opened.recovery.expect("recovery").reason,
        UnreadableReason::IncompatibleData
    );
    assert!(
        opened
            .value
            .repository()
            .expect("the fresh store is not faulted")
            .sessions("global")
            .expect("sessions")
            .is_empty()
    );
    let set_aside = device.set_aside();
    assert_eq!(set_aside.len(), 1);
    assert_eq!(
        std::fs::read(set_aside[0].join("ellmgate.db")).expect("the damaged database is kept"),
        vec![0x5au8; 8192]
    );
    let claimed = crate::recovery_notices::claim_in(&device.base).expect("claim");
    assert_eq!(claimed.len(), 1);
    assert_eq!(
        claimed[0].store,
        ellmgate_engine_api::recovery_notice::RecoveredStore::Sessions
    );
    assert_eq!(
        claimed[0].reason,
        ellmgate_engine_api::recovery_notice::RecoveryNoticeReason::IncompatibleData
    );
}

#[test]
fn a_busy_session_database_fails_closed_without_setting_it_aside() {
    let device = Device::new("busy-database");
    with_session(&device);
    let blocker = rusqlite::Connection::open(session_database(&device)).expect("blocker");
    blocker
        .execute_batch("BEGIN IMMEDIATE")
        .expect("hold the write lock");

    let (failed, log) = logged(|| device.open());
    assert!(failed.is_err(), "a busy database must fail closed");
    assert!(device.set_aside().is_empty());
    assert!(!log.contains("local_storage_recovered"), "{log}");

    blocker.execute_batch("ROLLBACK").expect("release");
    drop(blocker);
    let storage = device.open().expect("opens once the lock is gone");
    assert_eq!(
        storage
            .repository()
            .expect("repository")
            .sessions("global")
            .expect("sessions")
            .len(),
        1
    );
}

#[test]
fn a_session_store_whose_key_an_earlier_build_kept_raw_opens_with_its_sessions() {
    let device = Device::new("legacy-raw-key");
    with_session(&device);
    let account = device.only_account();
    let stored = device.credentials.get(&account).expect("stored key");
    let raw = hex::decode(stored.trim_ascii()).expect("hex key");
    device.credentials.put(&account, &raw);

    let (storage, log) = logged(|| device.open());
    let storage = storage.expect("the raw key still opens the sessions");
    assert_eq!(
        storage
            .repository()
            .expect("repository")
            .sessions("global")
            .expect("sessions")
            .len(),
        1
    );
    assert!(device.set_aside().is_empty());
    assert!(!log.contains("local_storage_recovered"), "{log}");
    assert_eq!(device.credentials.get(&account), Some(raw));
}

#[test]
fn a_running_engine_keeps_its_session_store_from_being_set_aside_by_another() {
    let device = Device::new("held-sessions");
    with_session(&device);
    let running = device.open().expect("the first engine");
    device
        .credentials
        .put(&device.only_account(), b"corrupt-storage-key");

    let error = match device.open() {
        Ok(_) => panic!("a store another engine holds is never set aside"),
        Err(error) => error,
    };
    assert!(is_unavailable(&error), "{error:#}");
    assert_eq!(
        error.downcast_ref::<RecoveryRefused>(),
        Some(&RecoveryRefused::InUse)
    );
    assert!(device.set_aside().is_empty());

    drop(running);
    let storage = device.open().expect("recovered once the first engine quit");
    assert!(storage.ensure_access().is_ok());
    assert_eq!(device.set_aside().len(), 1);
}

#[test]
fn managed_session_retention_wins_and_invalid_values_are_ignored() {
    assert_eq!(session_retention_days_from(Some(7), Some("3")), Some(7));
    assert_eq!(session_retention_days_from(Some(0), Some("3")), Some(3));
    assert_eq!(session_retention_days_from(None, Some("soon")), None);
    assert_eq!(session_retention_days_from(Some(40_000), None), None);
    assert_eq!(session_retention_days_from(None, None), None);
}

fn set_aside_in(parent: &std::path::Path) -> usize {
    std::fs::read_dir(parent)
        .map(|entries| {
            entries
                .flatten()
                .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
                .filter(|entry| entry.file_name().to_string_lossy().contains(".unreadable-"))
                .count()
        })
        .unwrap_or_default()
}

#[test]
fn the_start_up_sweep_applies_session_retention_to_identity_stores_never_opened_again() {
    let device = Device::new("sweep");
    drop(open_identity(&device).expect("identity store"));
    let identity_account = device.only_account();
    device
        .credentials
        .put(&identity_account, b"corrupt-storage-key");
    let recovered = open_identity(&device).expect("identity recovered");
    assert!(recovered.recovery.is_some());
    drop(recovered);

    let policy = policy_for(false, device.base.clone()).with_machine_roots(Vec::new());
    let trust_root = device.base.join("config-trust");
    let trust_binding = Binding::local(String::from("config-trust-v1")).expect("binding");
    let trust = device
        .credentials
        .open_recovering(trust_root.clone(), trust_binding.clone(), &policy, NOW)
        .expect("trust store")
        .value;
    trust.write_json(&["anchor"], &1).expect("write");
    let trust_account = trust.account_id().to_string();
    drop(trust);
    device
        .credentials
        .put(&trust_account, b"corrupt-storage-key");
    let trust = device
        .credentials
        .open_recovering(trust_root, trust_binding, &policy, NOW)
        .expect("trust recovered");
    assert!(trust.recovery.is_some());
    drop(trust);

    let later = NOW + 8 * 86_400;
    let sweep = |policy: &RecoveryPolicy, cap: &dyn Fn(&std::path::Path, &str) -> Option<u64>| {
        device.credentials.sweep_set_aside(
            &policy.clone().with_machine_roots(Vec::new()),
            later,
            cap,
        )
    };
    assert_eq!(sweep_in(&device.base, true, Some(7), sweep), 0);
    assert_eq!(sweep_in(&device.base, false, Some(7), sweep), 1);
    assert_eq!(set_aside_in(&device.storage_root().join("identities")), 0);
    assert_eq!(set_aside_in(&device.base), 1);
    assert_eq!(device.credentials.get(&identity_account), None);
    assert!(device.credentials.get(&trust_account).is_some());
}
