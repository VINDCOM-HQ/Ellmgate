use super::testing::FakeCredentials;
use super::tests::{
    DAY, NOW, Scratch, assert_unchanged, binding, expect_refused, failed, plant_quarantine,
    recovered, reopen, reopen_at, seeded,
};
use super::*;
use crate::recovery_absence::SIGHTING_FILE;
use crate::recovery_quarantine::GENERATION_FILE;
use crate::{ACCOUNT_MARKER, is_unavailable};

#[test]
fn a_credential_store_that_shows_keys_only_after_a_write_is_never_treated_as_missing_a_key() {
    let scratch = Scratch::new("hidden-until-write");
    let credentials = FakeCredentials::new();
    let account = seeded(&scratch, &credentials);
    credentials.set_hidden_until_store(true);

    let error = failed(
        reopen(&scratch, &credentials),
        "the key appears after the probe",
    );
    assert!(is_unavailable(&error), "{error:#}");
    assert_eq!(
        expect_refused(Err(error)),
        RecoveryRefused::AbsenceUnconfirmed
    );
    assert_unchanged(&scratch);
    assert!(!scratch.root().join(SIGHTING_FILE).exists());

    let opened = reopen(&scratch, &credentials).expect("the key is visible now");
    assert!(opened.recovery.is_none());
    assert_eq!(opened.value.account_id(), account);
}

#[test]
fn a_missing_key_is_set_aside_only_when_it_stays_missing_across_two_opens() {
    let scratch = Scratch::new("two-sightings");
    let credentials = FakeCredentials::new();
    let account = seeded(&scratch, &credentials);
    let key = credentials.get(&account).expect("key");
    credentials.remove(&account);

    for offset in [0, ABSENCE_CONFIRM_SECONDS - 1] {
        assert_eq!(
            expect_refused(reopen_at(&scratch, &credentials, NOW + offset)),
            RecoveryRefused::AbsencePending
        );
        assert_unchanged(&scratch);
    }
    credentials.put(&account, &key);
    let opened = reopen_at(&scratch, &credentials, NOW + 150).expect("the key came back");
    assert!(opened.recovery.is_none());
    drop(opened);
    assert!(!scratch.root().join(SIGHTING_FILE).exists());

    credentials.remove(&account);
    let again = NOW + 300;
    assert_eq!(
        expect_refused(reopen_at(&scratch, &credentials, again)),
        RecoveryRefused::AbsencePending
    );
    let stale = again + 2 * DAY;
    assert_eq!(
        expect_refused(reopen_at(&scratch, &credentials, stale)),
        RecoveryRefused::AbsencePending
    );
    let (_, recovery) = recovered(reopen_at(
        &scratch,
        &credentials,
        stale + ABSENCE_CONFIRM_SECONDS,
    ));
    assert_eq!(recovery.reason, UnreadableReason::KeyMissing);
    assert!(!scratch.root().join(SIGHTING_FILE).exists());
}

#[test]
fn a_store_another_process_still_holds_is_never_set_aside() {
    let scratch = Scratch::new("held");
    let credentials = FakeCredentials::new();
    let account = seeded(&scratch, &credentials);
    let held = reopen(&scratch, &credentials).expect("held").value;
    credentials.put(&account, b"raw");

    let error = failed(reopen(&scratch, &credentials), "the store is in use");
    assert!(is_unavailable(&error), "{error:#}");
    assert_eq!(expect_refused(Err(error)), RecoveryRefused::InUse);
    assert_unchanged(&scratch);

    drop(held);
    let (_, recovery) = recovered(reopen(&scratch, &credentials));
    assert_eq!(recovery.reason, UnreadableReason::KeyMalformed);
}

#[test]
fn two_devices_with_the_same_profile_path_never_share_a_key_account() {
    let scratch = Scratch::new("roaming");
    let roaming = FakeCredentials::new();
    let first = seeded(&scratch, &roaming);
    let first_device = scratch.base.join("first-device");
    std::fs::rename(scratch.root(), &first_device).expect("first device");
    let second = seeded(&scratch, &roaming);
    assert_ne!(first, second);
    let second_device = scratch.base.join("second-device");
    std::fs::rename(scratch.root(), &second_device).expect("second device");

    for (device, account) in [(&first_device, &first), (&second_device, &second)] {
        std::fs::rename(device, scratch.root()).expect("device data in place");
        let opened = reopen(&scratch, &roaming).expect("each device opens its own data");
        assert!(opened.recovery.is_none());
        assert_eq!(opened.value.account_id(), account.as_str());
        drop(opened);
        std::fs::rename(scratch.root(), device).expect("device data away");
    }
    assert!(scratch.quarantines().is_empty());
}

#[test]
fn a_store_created_before_generations_keeps_its_path_derived_account() {
    let scratch = Scratch::new("legacy-account");
    let credentials = FakeCredentials::new();
    let account = seeded(&scratch, &credentials);
    let key = credentials.get(&account).expect("key");
    let canonical = scratch.root().canonicalize().expect("canonical");
    std::fs::remove_file(canonical.join(GENERATION_FILE)).expect("no generation");
    let legacy = account_for(&root_id_of(&canonical), &binding(), None).expect("account");
    credentials.put(&legacy, &key);
    std::fs::write(canonical.join(ACCOUNT_MARKER), &legacy).expect("marker");

    let opened = reopen(&scratch, &credentials).expect("legacy store opens");
    assert!(opened.recovery.is_none());
    assert_eq!(opened.value.account_id(), legacy);
    assert!(!canonical.join(GENERATION_FILE).exists());
}

#[test]
fn discarding_a_store_removes_its_set_aside_folders_and_their_device_keys() {
    let scratch = Scratch::new("discard");
    let credentials = FakeCredentials::new();
    let account = seeded(&scratch, &credentials);
    credentials.put(&account, b"raw");
    let (store, _) = recovered(reopen(&scratch, &credentials));
    assert_eq!(scratch.quarantines().len(), 1);

    store.discard().expect("discard");
    assert!(scratch.quarantines().is_empty());
    assert!(!scratch.root().exists());
    assert!(
        credentials.accounts().is_empty(),
        "{:?}",
        credentials.accounts()
    );
}

#[test]
fn a_retention_cap_below_thirty_days_prunes_on_open_and_still_counts_recoveries() {
    let scratch = Scratch::new("cap");
    let credentials = FakeCredentials::new();
    seeded(&scratch, &credentials);
    let old = plant_quarantine(&scratch, 5, None, None);
    let young = plant_quarantine(&scratch, 1, None, None);
    let policy = scratch.policy().with_set_aside_retention_days(Some(3));

    let opened = credentials
        .open_recovering(scratch.root(), binding(), &policy, NOW)
        .expect("open");
    assert!(opened.recovery.is_none());
    assert!(!old.exists());
    assert!(young.exists());
    assert_eq!(
        crate::recovery_quarantine::recent_count(&scratch.base, "config-trust", NOW)
            .expect("count"),
        2
    );
}
