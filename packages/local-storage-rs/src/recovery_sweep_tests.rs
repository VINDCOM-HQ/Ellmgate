use std::path::{Path, PathBuf};

use crate::recovery::RecoveryPolicy;
use crate::recovery::testing::FakeCredentials;
use crate::recovery_quarantine::{
    QUARANTINE_INFIX, SET_ASIDE_RECORD, SetAsideRecord, recent_count,
};

const NOW: u64 = 1_800_000_000;
const DAY: u64 = 86_400;

struct Scratch(PathBuf);

impl Scratch {
    fn new(name: &str) -> Self {
        let mut random = [0u8; 6];
        getrandom::getrandom(&mut random).expect("random");
        let base = std::env::temp_dir().join(format!(
            "ellmgate-sweep-{name}-{}-{}",
            std::process::id(),
            hex::encode(random)
        ));
        std::fs::create_dir_all(&base).expect("scratch");
        Self(base)
    }

    fn policy(&self) -> RecoveryPolicy {
        RecoveryPolicy::user_scope(self.0.clone()).with_machine_roots(Vec::new())
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn plant(parent: &Path, store: &str, age_days: u64, account: Option<&str>) -> PathBuf {
    let stamp = crate::recovery_quarantine::utc_stamp(NOW - age_days * DAY);
    let path = parent.join(format!("{store}{QUARANTINE_INFIX}{stamp}"));
    std::fs::create_dir_all(&path).expect("planted");
    let record = SetAsideRecord {
        v: 2,
        reason: String::from("key_rejected"),
        set_aside_at: NOW - age_days * DAY,
        key_account: account.map(str::to_string),
        key_present: account.is_some(),
        key_generation: account.map(|_| "3".repeat(32)),
        recorded_account: None,
    };
    std::fs::write(
        path.join(SET_ASIDE_RECORD),
        serde_json::to_vec(&record).expect("json"),
    )
    .expect("record");
    path
}

fn sessions_cap(data: &Path, days: u64) -> impl Fn(&Path, &str) -> Option<u64> {
    let storage = data.join("storage");
    let identities = storage.join("identities");
    move |parent: &Path, store: &str| {
        ((parent == storage && store == "local") || parent == identities).then_some(days)
    }
}

#[test]
fn one_sweep_prunes_every_store_including_an_identity_namespace_never_opened_again() {
    let scratch = Scratch::new("every-store");
    let credentials = FakeCredentials::new();
    let identities = scratch.0.join("storage").join("identities");
    let session_key = "a".repeat(64);
    let trust_key = "b".repeat(64);
    credentials.put(&session_key, b"old-session-key");
    credentials.put(&trust_key, b"old-trust-key");
    let identity = plant(&identities, &"c".repeat(64), 10, Some(&session_key));
    let local = plant(&scratch.0.join("storage"), "local", 8, None);
    let trust = plant(&scratch.0, "config-trust", 10, Some(&trust_key));
    let young = plant(&identities, &"d".repeat(64), 2, None);

    let cap = sessions_cap(&scratch.0, 7);
    let pruned = credentials.sweep_set_aside(&scratch.policy(), NOW, &cap);
    assert_eq!(pruned, 2);
    assert!(!identity.exists());
    assert!(!local.exists());
    assert!(trust.exists());
    assert!(young.exists());
    assert_eq!(credentials.get(&session_key), None);
    assert_eq!(credentials.get(&trust_key), Some(b"old-trust-key".to_vec()));
}

#[test]
fn an_early_prune_still_counts_towards_the_repeated_recovery_limit_for_thirty_days() {
    let scratch = Scratch::new("tombstone");
    let credentials = FakeCredentials::new();
    let storage = scratch.0.join("storage");
    plant(&storage, "local", 3, None);
    plant(&storage, "local", 2, None);
    let cap = sessions_cap(&scratch.0, 1);
    assert_eq!(credentials.sweep_set_aside(&scratch.policy(), NOW, &cap), 2);
    assert_eq!(recent_count(&storage, "local", NOW).expect("count"), 2);
    let later = NOW + 28 * DAY;
    assert_eq!(
        credentials.sweep_set_aside(&scratch.policy(), later, &cap),
        0
    );
    assert_eq!(recent_count(&storage, "local", later).expect("count"), 0);
    let leftovers = std::fs::read_dir(&storage)
        .expect("list")
        .flatten()
        .filter(|entry| entry.file_name().to_string_lossy().ends_with(".pruned"))
        .count();
    assert_eq!(leftovers, 0);
}

#[test]
fn the_sweep_never_leaves_the_user_folder_or_a_machine_folder() {
    let scratch = Scratch::new("scope");
    let credentials = FakeCredentials::new();
    let machine = scratch.0.join("machine");
    let planted = plant(&machine, "config-trust", 200, None);
    let policy = RecoveryPolicy::user_scope(scratch.0.clone()).with_machine_roots(vec![machine]);
    assert_eq!(credentials.sweep_set_aside(&policy, NOW, &|_, _| None), 0);
    assert!(planted.exists());
    let disabled = RecoveryPolicy::disabled("bot host");
    let elsewhere = plant(&scratch.0, "device-credential", 200, None);
    assert_eq!(credentials.sweep_set_aside(&disabled, NOW, &|_, _| None), 0);
    assert!(elsewhere.exists());
}

#[cfg(unix)]
#[test]
fn the_sweep_never_follows_a_symlinked_folder() {
    let scratch = Scratch::new("symlink");
    let outside = Scratch::new("symlink-outside");
    let credentials = FakeCredentials::new();
    let planted = plant(&outside.0, "local", 200, None);
    std::os::unix::fs::symlink(&outside.0, scratch.0.join("storage")).expect("symlink");
    assert_eq!(
        credentials.sweep_set_aside(&scratch.policy(), NOW, &|_, _| None),
        0
    );
    assert!(planted.exists());
}
