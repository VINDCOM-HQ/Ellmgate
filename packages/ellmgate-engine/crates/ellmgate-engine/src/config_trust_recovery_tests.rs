use std::path::PathBuf;
use std::sync::Arc;

use ellmgate_local_storage::recovery::testing::FakeCredentials;
use ellmgate_local_storage::{Binding, RecoveryPolicy, SecureStore, UnreadableReason};

use super::tests::{
    CountingEffects, DEPLOYMENT_A, DEPLOYMENT_B, NOW, bound, key, resolve, seed, seed_user_record,
    stored, target,
};
use super::*;

static RECOVERED_TRUST_TESTS: std::sync::Mutex<()> = std::sync::Mutex::new(());

pub(super) struct Device {
    base: PathBuf,
    credentials: Arc<FakeCredentials>,
    _serial: std::sync::MutexGuard<'static, ()>,
}

impl Device {
    pub(super) fn new(name: &str) -> Self {
        let serial = RECOVERED_TRUST_TESTS
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let base = std::env::temp_dir().join(format!(
            "ellmgate-trust-recovery-{name}-{}-{}",
            std::process::id(),
            crate::id_mint::scratch_token()
        ));
        std::fs::create_dir_all(&base).expect("device data folder");
        Self {
            base,
            credentials: FakeCredentials::new(),
            _serial: serial,
        }
    }

    pub(super) fn open(&self) -> (SecureStore, bool) {
        let opened = self
            .credentials
            .open_recovering(
                self.base.join("config-trust"),
                Binding::local(String::from(STORE_BINDING)).expect("binding"),
                &RecoveryPolicy::user_scope(self.base.clone()).with_machine_roots(Vec::new()),
                NOW,
            )
            .expect("the trust store opens");
        (opened.value, opened.recovery.is_some())
    }

    pub(super) fn corrupt_key(&self, store: &SecureStore) {
        self.credentials
            .put(store.account_id(), b"corrupt-storage-key");
    }
}

impl Drop for Device {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.base);
    }
}

fn enrolled_device(name: &str) -> (Device, SecureStore) {
    let device = Device::new(name);
    let (store, recovered) = device.open();
    assert!(!recovered);
    seed(&store, &bound(DEPLOYMENT_A));
    seed_user_record(&store, DEPLOYMENT_A);
    (device, store)
}

pub(super) fn recovered_device(name: &str) -> (Device, SecureStore) {
    let (device, store) = enrolled_device(name);
    device.corrupt_key(&store);
    drop(store);
    let (fresh, recovered) = device.open();
    assert!(recovered);
    (device, fresh)
}

#[test]
fn a_device_whose_trust_store_was_never_set_aside_still_allows_first_use() {
    let device = Device::new("control");
    let (store, _) = device.open();
    let resolved =
        resolve(&store, TrustInputs::default(), &CountingEffects::default()).expect("resolve");
    assert_eq!(resolved.anchor, None);
    assert!(resolved.first_use_allowed);
}

#[test]
fn a_recovered_trust_store_ends_unenrolled_and_refuses_first_use_trust() {
    let (_device, store) = recovered_device("unenrolled");
    assert_eq!(stored(&store), None);
    assert_eq!(
        record::load_user_record(&store, &target(), NOW).expect("read"),
        None
    );
    let resolved =
        resolve(&store, TrustInputs::default(), &CountingEffects::default()).expect("resolve");
    assert_eq!(resolved.anchor, None);
    assert!(!resolved.first_use_allowed);
    assert_eq!(stored(&store), None);
}

#[test]
fn after_recovery_only_a_pinned_key_or_a_new_enrolment_establishes_trust() {
    let (_device, store) = recovered_device("pinned");
    let pinned = TrustInputs {
        enrollment_key: Some(key('E')),
        ..TrustInputs::default()
    };
    let resolved = resolve(&store, pinned, &CountingEffects::default()).expect("resolve");
    assert_eq!(resolved.anchor.expect("pinned anchor").keys, vec![key('E')]);
    assert!(!resolved.first_use_allowed);

    seed_user_record(&store, DEPLOYMENT_B);
    let resolved =
        resolve(&store, TrustInputs::default(), &CountingEffects::default()).expect("resolve");
    assert_eq!(
        resolved
            .anchor
            .expect("re-enrolled anchor")
            .deployment_id
            .as_deref(),
        Some(DEPLOYMENT_B)
    );
    assert!(!resolved.first_use_allowed);
}

#[test]
fn the_first_use_refusal_survives_a_removed_marker_while_the_set_aside_folder_exists() {
    let (device, store) = recovered_device("marker-removed");
    std::fs::remove_file(store.root().join(".recovered")).expect("remove marker");
    let resolved =
        resolve(&store, TrustInputs::default(), &CountingEffects::default()).expect("resolve");
    assert!(!resolved.first_use_allowed);
    assert!(
        std::fs::read_dir(&device.base)
            .expect("list")
            .flatten()
            .any(|entry| entry
                .file_name()
                .to_string_lossy()
                .starts_with("config-trust.unreadable-"))
    );
}

#[test]
fn a_missing_key_over_an_existing_trust_store_is_recovered_the_same_way() {
    let (device, store) = enrolled_device("missing");
    device.credentials.remove(store.account_id());
    drop(store);
    let open_at = |now: u64| {
        device.credentials.open_recovering(
            device.base.join("config-trust"),
            Binding::local(String::from(STORE_BINDING)).expect("binding"),
            &RecoveryPolicy::user_scope(device.base.clone()).with_machine_roots(Vec::new()),
            now,
        )
    };
    let pending = match open_at(NOW) {
        Ok(_) => panic!("a key seen missing once is not set aside yet"),
        Err(error) => error,
    };
    assert_eq!(
        pending.downcast_ref::<ellmgate_local_storage::RecoveryRefused>(),
        Some(&ellmgate_local_storage::RecoveryRefused::AbsencePending)
    );
    let opened = open_at(NOW + ellmgate_local_storage::recovery::ABSENCE_CONFIRM_SECONDS)
        .expect("recovered");
    let recovery = opened.recovery.expect("recovery");
    assert_eq!(recovery.reason, UnreadableReason::KeyMissing);
    let resolved = resolve(
        &opened.value,
        TrustInputs::default(),
        &CountingEffects::default(),
    )
    .expect("resolve");
    assert!(!resolved.first_use_allowed);
}

#[test]
fn a_transient_credential_store_failure_keeps_the_enrolment_and_its_anchor() {
    let (device, store) = enrolled_device("transient");
    drop(store);
    device.credentials.set_locked(true);
    let failed = device.credentials.open_recovering(
        device.base.join("config-trust"),
        Binding::local(String::from(STORE_BINDING)).expect("binding"),
        &RecoveryPolicy::user_scope(device.base.clone()).with_machine_roots(Vec::new()),
        NOW,
    );
    assert!(failed.is_err());
    device.credentials.set_locked(false);
    let (store, recovered) = device.open();
    assert!(!recovered);
    assert_eq!(stored(&store), Some(bound(DEPLOYMENT_A)));
    assert!(!ellmgate_local_storage::recovery::was_recovered(
        store.root()
    ));
}

fn remove_set_aside_folders(device: &Device) {
    for entry in std::fs::read_dir(&device.base).expect("list").flatten() {
        if entry
            .file_name()
            .to_string_lossy()
            .starts_with("config-trust.unreadable-")
        {
            std::fs::remove_dir_all(entry.path()).expect("prune");
        }
    }
}

#[test]
fn the_first_use_refusal_outlives_the_pruned_set_aside_folder() {
    let (device, store) = recovered_device("pruned");
    remove_set_aside_folders(&device);
    assert!(store.root().join(".recovered").is_file());
    let resolved =
        resolve(&store, TrustInputs::default(), &CountingEffects::default()).expect("resolve");
    assert_eq!(resolved.anchor, None);
    assert!(!resolved.first_use_allowed);
}

#[test]
fn a_first_use_refused_by_recovery_is_logged_once_without_paths() {
    let (device, store) = recovered_device("logged");
    let (resolved, log) = crate::storage_recovery::tests::logged(|| {
        let first = resolve(&store, TrustInputs::default(), &CountingEffects::default());
        let second = resolve(&store, TrustInputs::default(), &CountingEffects::default());
        first.and(second)
    });
    assert!(!resolved.expect("resolve").first_use_allowed);
    assert_eq!(log.matches("first_use_refused").count(), 1, "{log}");
    assert!(log.contains("WARN"), "{log}");
    assert!(log.contains("reason=\"store_recovered\""), "{log}");
    assert!(
        !log.contains(&device.base.to_string_lossy().into_owned()),
        "{log}"
    );
}
