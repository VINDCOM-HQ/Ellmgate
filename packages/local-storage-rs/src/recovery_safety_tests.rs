use std::path::PathBuf;
use std::sync::{Arc, mpsc};
use std::time::Duration;

use super::testing::FakeCredentials;
use super::tests::{
    NOW, Scratch, assert_unchanged, binding, expect_refused, failed, plant_quarantine, recovered,
    reopen, reopen_after_confirmed_absence, seeded,
};
use super::*;
use crate::recovery_quarantine::RECOVERED_MARKER;
use crate::{ACCOUNT_MARKER, is_unavailable, stored_account_id};

fn write_marker(scratch: &Scratch, account: &str) {
    std::fs::write(scratch.root().join(ACCOUNT_MARKER), account).expect("marker");
}

#[test]
fn a_missing_key_is_not_definitive_while_the_recorded_key_still_exists_elsewhere() {
    let scratch = Scratch::new("moved-key");
    let credentials = FakeCredentials::new();
    let account = seeded(&scratch, &credentials);
    let previous = "e".repeat(64);
    credentials.put(&previous, "ab".repeat(32).as_bytes());
    write_marker(&scratch, &previous);
    credentials.remove(&account);

    let error = failed(reopen(&scratch, &credentials), "refused");
    assert!(is_unavailable(&error), "{error:#}");
    assert_eq!(
        expect_refused(reopen(&scratch, &credentials)),
        RecoveryRefused::KeyRecordedElsewhere
    );
    assert_unchanged(&scratch);
    assert_eq!(
        stored_account_id(&scratch.root()).expect("marker"),
        Some(previous.clone())
    );
    assert!(credentials.get(&previous).is_some());
}

#[test]
fn a_recorded_key_that_no_longer_exists_does_not_block_recovery() {
    let scratch = Scratch::new("stale-reference");
    let credentials = FakeCredentials::new();
    let account = seeded(&scratch, &credentials);
    write_marker(&scratch, &"f".repeat(64));
    credentials.remove(&account);

    let (_, recovery) = recovered(reopen_after_confirmed_absence(&scratch, &credentials));
    assert_eq!(recovery.reason, UnreadableReason::KeyMissing);
    let quarantine = scratch.quarantines().pop().expect("set-aside folder");
    assert_eq!(
        stored_account_id(&quarantine).expect("marker"),
        Some("f".repeat(64))
    );
}

#[test]
fn a_rejected_key_beside_a_different_recorded_key_keeps_the_original_reference() {
    let scratch = Scratch::new("rejected-elsewhere");
    let credentials = FakeCredentials::new();
    let account = seeded(&scratch, &credentials);
    let previous = "e".repeat(64);
    credentials.put(&previous, "cd".repeat(32).as_bytes());
    credentials.put(&account, "ab".repeat(32).as_bytes());
    write_marker(&scratch, &previous);

    assert_eq!(
        expect_refused(reopen(&scratch, &credentials)),
        RecoveryRefused::KeyRecordedElsewhere
    );
    assert_unchanged(&scratch);
    assert_eq!(
        stored_account_id(&scratch.root()).expect("marker"),
        Some(previous)
    );
}

#[test]
fn a_credential_store_that_hides_entries_while_locked_is_never_treated_as_missing_a_key() {
    let scratch = Scratch::new("hidden");
    let credentials = FakeCredentials::new();
    let account = seeded(&scratch, &credentials);
    credentials.set_hidden(true);
    credentials.set_refuse_store(true);
    assert_eq!(
        expect_refused(reopen(&scratch, &credentials)),
        RecoveryRefused::AbsenceUnconfirmed
    );
    assert_unchanged(&scratch);

    credentials.set_refuse_store(false);
    let error = failed(reopen(&scratch, &credentials), "hidden entries");
    assert!(is_unavailable(&error), "{error:#}");
    assert_unchanged(&scratch);
    assert_eq!(credentials.accounts(), vec![account.clone()]);

    credentials.set_hidden(false);
    let opened = reopen(&scratch, &credentials).expect("visible again");
    assert!(opened.recovery.is_none());
    assert_eq!(opened.value.account_id(), account);
}

#[test]
fn an_unreadable_recovery_marker_fails_closed_without_another_recovery() {
    let scratch = Scratch::new("bad-marker");
    let credentials = FakeCredentials::new();
    let account = seeded(&scratch, &credentials);
    credentials.put(&account, b"raw");
    recovered(reopen(&scratch, &credentials));
    std::fs::write(scratch.root().join(RECOVERED_MARKER), b"{broken").expect("corrupt");

    let error = failed(reopen(&scratch, &credentials), "bad marker");
    assert!(is_unavailable(&error), "{error:#}");
    assert_eq!(scratch.quarantines().len(), 1);
}

#[test]
fn a_deleted_recovery_marker_never_sets_the_new_data_aside() {
    let scratch = Scratch::new("deleted-marker");
    let credentials = FakeCredentials::new();
    let account = seeded(&scratch, &credentials);
    credentials.put(&account, b"raw");
    let (store, _) = recovered(reopen(&scratch, &credentials));
    store.write_json(&["kept"], &1).expect("write");
    std::fs::remove_file(scratch.root().join(RECOVERED_MARKER)).expect("delete marker");

    assert_eq!(
        expect_refused(reopen(&scratch, &credentials)),
        RecoveryRefused::KeyRecordedElsewhere
    );
    assert_eq!(scratch.quarantines().len(), 1);
    assert!(scratch.root().join("kept.json").is_file());
    assert!(was_recovered(&scratch.root()));
}

fn source_for(credentials: &Arc<FakeCredentials>) -> Arc<dyn KeySource> {
    Arc::new(crate::os_key_source::OsKeySource {
        helper: None,
        fallback: credentials.clone(),
    })
}

#[test]
fn every_successful_open_prunes_expired_folders_and_their_unique_keys() {
    let scratch = Scratch::new("prune-on-open");
    let credentials = FakeCredentials::new();
    seeded(&scratch, &credentials);
    let unique = "c".repeat(64);
    let shared = "d".repeat(64);
    credentials.put(&unique, b"old");
    credentials.put(&shared, b"maybe-roamed");
    let expired_unique = plant_quarantine(&scratch, 45, Some(&unique), Some(&"1".repeat(32)));
    let expired_shared = plant_quarantine(&scratch, 40, Some(&shared), None);
    let young = plant_quarantine(&scratch, 29, None, None);
    let newest = plant_quarantine(&scratch, 1, None, None);

    let opened = reopen(&scratch, &credentials).expect("open");
    assert!(opened.recovery.is_none());
    assert!(!expired_unique.exists());
    assert!(!expired_shared.exists());
    assert!(young.exists());
    assert!(newest.exists());
    assert_eq!(credentials.get(&unique), None);
    assert_eq!(credentials.get(&shared), Some(b"maybe-roamed".to_vec()));
}

fn prune_at(scratch: &Scratch, now: u64, source: &dyn KeySource, live: &str) -> usize {
    quarantine::prune(
        &scratch.base,
        "config-trust",
        quarantine::Prune {
            now,
            source,
            live_account: live,
            cap: None,
        },
    )
    .expect("prune")
}

#[test]
fn the_newest_folder_is_kept_for_ninety_days_and_then_pruned() {
    let scratch = Scratch::new("newest");
    let credentials = FakeCredentials::new();
    let source = source_for(&credentials);
    let kept = plant_quarantine(&scratch, 89, None, None);
    assert_eq!(prune_at(&scratch, NOW, source.as_ref(), ""), 0);
    assert!(kept.exists());
    let later = NOW + 2 * super::tests::DAY;
    assert_eq!(prune_at(&scratch, later, source.as_ref(), ""), 1);
    assert!(!kept.exists());
}

#[test]
fn nothing_younger_than_thirty_days_is_pruned_and_the_live_key_is_never_forgotten() {
    let scratch = Scratch::new("young");
    let credentials = FakeCredentials::new();
    let source = source_for(&credentials);
    let live = "a".repeat(64);
    credentials.put(&live, b"live");
    let first = plant_quarantine(&scratch, 29, None, None);
    let second = plant_quarantine(&scratch, 2, None, None);
    let old = plant_quarantine(&scratch, 60, Some(&live), Some(&"2".repeat(32)));
    assert_eq!(prune_at(&scratch, NOW, source.as_ref(), &live), 1);
    assert!(first.exists());
    assert!(second.exists());
    assert!(!old.exists());
    assert_eq!(credentials.get(&live), Some(b"live".to_vec()));
}

#[test]
fn opening_another_store_while_holding_a_store_lock_never_deadlocks_with_a_parallel_open() {
    let scratch = Arc::new(Scratch::new("lock-order"));
    let credentials = FakeCredentials::new();
    let trust = seeded(&scratch, &credentials);
    let trust_store = reopen(&scratch, &credentials).expect("trust").value;
    assert_eq!(trust_store.account_id(), trust);
    let (started_tx, started_rx) = mpsc::channel();
    let (done_tx, done_rx) = mpsc::channel();

    let holder = {
        let scratch = Arc::clone(&scratch);
        let credentials = Arc::clone(&credentials);
        let done_tx = done_tx.clone();
        std::thread::spawn(move || {
            let result = trust_store.with_exclusive_lock(|| {
                let _ = started_tx.send(());
                std::thread::sleep(Duration::from_millis(300));
                credentials
                    .open_recovering(
                        scratch.base.join("device-credential"),
                        binding(),
                        &scratch.policy(),
                        NOW,
                    )
                    .map(drop)
            });
            let _ = done_tx.send(("holder", result.is_ok()));
        })
    };
    let opener = {
        let scratch = Arc::clone(&scratch);
        let credentials = Arc::clone(&credentials);
        std::thread::spawn(move || {
            let _ = started_rx.recv_timeout(Duration::from_secs(10));
            let result = reopen(&scratch, &credentials).map(drop);
            let _ = done_tx.send(("opener", result.is_ok()));
        })
    };
    let mut finished = Vec::new();
    for _ in 0..2 {
        let (who, ok) = done_rx
            .recv_timeout(Duration::from_secs(20))
            .expect("both opens finish without a deadlock");
        assert!(ok, "{who} failed");
        finished.push(who);
    }
    holder.join().expect("holder");
    opener.join().expect("opener");
    finished.sort_unstable();
    assert_eq!(finished, vec!["holder", "opener"]);
}

fn linked_data_root(scratch: &Scratch) -> Option<PathBuf> {
    let real = scratch.base.join("real-data");
    std::fs::create_dir_all(&real).expect("real data");
    let link = scratch.base.join("data");
    #[cfg(unix)]
    std::os::unix::fs::symlink(&real, &link).expect("symlink");
    #[cfg(target_os = "windows")]
    {
        let status = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&link)
            .arg(&real)
            .stdout(std::process::Stdio::null())
            .status()
            .ok()?;
        if !status.success() {
            return None;
        }
    }
    Some(link)
}

#[test]
fn a_linked_data_folder_still_opens_and_recovers_its_stores() {
    let scratch = Scratch::new("linked-data");
    let Some(data) = linked_data_root(&scratch) else {
        return;
    };
    let credentials = FakeCredentials::new();
    let policy = RecoveryPolicy::user_scope(data.clone()).with_machine_roots(Vec::new());
    let root = data.join("config-trust");
    let opened = credentials
        .open_recovering(root.clone(), binding(), &policy, NOW)
        .expect("a store under a linked data folder opens");
    opened.value.write_json(&["a"], &1).expect("write");
    let account = opened.value.account_id().to_string();
    drop(opened);
    let reopened = credentials
        .open_recovering(root.clone(), binding(), &policy, NOW)
        .expect("reopen");
    assert!(reopened.recovery.is_none());
    drop(reopened);

    credentials.put(&account, b"raw");
    let result = credentials
        .open_recovering(root.clone(), binding(), &policy, NOW)
        .expect("recovered");
    assert!(
        scratch
            .base
            .join("real-data")
            .join(result.recovery.expect("recovery").set_aside)
            .join("a.json")
            .is_file()
    );
    #[cfg(target_os = "windows")]
    let _ = std::fs::remove_dir(&data);
}
