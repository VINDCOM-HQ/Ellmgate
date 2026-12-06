use std::path::PathBuf;

use ellmgate_engine_api::recovery_notice::{RecoveredStore, RecoveryNoticeReason};
use ellmgate_local_storage::recovery_notice::{NOTICE_TEXT, record_notice};
use ellmgate_local_storage::{CredentialDisposition, Recovery, UnreadableReason};

use super::*;

const HASHED_NAMESPACE: &str = "9a1f3c5e7b2d4f6a8c0e1b3d5f7a9c2e4b6d8f0a1c3e5b7d9f2a4c6e8b0d1f3a";

fn scratch(name: &str) -> PathBuf {
    let root = std::env::temp_dir().join(format!(
        "ellmgate-engine-recovery-notices-{name}-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|elapsed| elapsed.as_nanos())
            .unwrap_or_default()
    ));
    std::fs::create_dir_all(&root).expect("scratch");
    root
}

fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or_default()
}

fn recovery(reason: UnreadableReason, at: u64) -> Recovery {
    Recovery {
        reason,
        set_aside: String::from("local.unreadable-20261123T041209Z"),
        credential: CredentialDisposition::Kept,
        recovered_at: at,
    }
}

#[test]
fn a_notice_is_claimed_exactly_once_across_every_client() {
    let root = scratch("once");
    let at = now();
    record_notice(
        &root,
        "local",
        &recovery(UnreadableReason::IncompatibleData, at),
    )
    .expect("one");
    record_notice(
        &root,
        "config-trust",
        &recovery(UnreadableReason::KeyMissing, at.saturating_sub(5)),
    )
    .expect("two");
    let first = claim_in(&root).expect("first client");
    assert_eq!(
        first
            .iter()
            .map(|notice| (notice.store, notice.reason))
            .collect::<Vec<_>>(),
        vec![
            (
                RecoveredStore::ConfigTrust,
                RecoveryNoticeReason::KeyMissing
            ),
            (
                RecoveredStore::Sessions,
                RecoveryNoticeReason::IncompatibleData
            ),
        ]
    );
    assert!(first.iter().all(|notice| notice.message == NOTICE_TEXT));
    assert_eq!(
        first[0].recovered_at.as_millis(),
        at.saturating_sub(5) * 1000
    );
    assert!(claim_in(&root).expect("second client").is_empty());
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn a_claimed_notice_carries_no_path_account_or_set_aside_name() {
    let root = scratch("private");
    record_notice(
        &root,
        HASHED_NAMESPACE,
        &recovery(UnreadableReason::KeyRejected, now()),
    )
    .expect("record");
    let claimed = claim_in(&root).expect("claim");
    assert_eq!(claimed.len(), 1);
    assert_eq!(claimed[0].store, RecoveredStore::Other);
    let wire = serde_json::to_string(&ellmgate_engine_api::Data::new(claimed)).expect("encodes");
    let root_text = root.to_string_lossy().into_owned();
    for leaked in [
        HASHED_NAMESPACE,
        "unreadable",
        root_text.as_str(),
        "recovery-notices",
    ] {
        assert!(!wire.contains(leaked), "{leaked} in {wire}");
    }
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn a_device_without_notices_claims_nothing() {
    let root = scratch("absent");
    assert!(claim_in(&root.join("missing")).expect("absent").is_empty());
    let _ = std::fs::remove_dir_all(root);
}
