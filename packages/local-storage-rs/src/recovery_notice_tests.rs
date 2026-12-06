use super::*;
use crate::recovery::{CredentialDisposition, Recovery};
use crate::unreadable::UnreadableReason;

fn scratch(name: &str) -> std::path::PathBuf {
    let mut random = [0u8; 6];
    getrandom::getrandom(&mut random).expect("random");
    let path = std::env::temp_dir().join(format!(
        "ellmgate-notice-{name}-{}-{}",
        std::process::id(),
        hex::encode(random)
    ));
    std::fs::create_dir_all(&path).expect("scratch");
    path
}

fn recovery(at: u64) -> Recovery {
    Recovery {
        reason: UnreadableReason::KeyMissing,
        set_aside: String::from("local.unreadable-x"),
        credential: CredentialDisposition::Absent,
        recovered_at: at,
    }
}

#[test]
fn notices_are_taken_once_per_reader_in_order() {
    let base = scratch("order");
    let now = 1_000;
    record_notice(&base, "local", &recovery(20)).expect("first");
    record_notice(&base, "config-trust", &recovery(10)).expect("second");
    let taken = take_notices_at(&base, "tui", now).expect("take");
    assert_eq!(
        taken
            .iter()
            .map(|notice| notice.store.as_str())
            .collect::<Vec<_>>(),
        vec!["config-trust", "local"]
    );
    assert!(taken.iter().all(|notice| notice.reason == "key_missing"));
    assert!(
        take_notices_at(&base, "tui", now)
            .expect("again")
            .is_empty()
    );
    let desktop = take_notices_at(&base, "desktop", now).expect("another reader");
    assert_eq!(desktop.len(), 2);
    assert!(
        take_notices_at(&base, "desktop", now)
            .expect("desktop again")
            .is_empty()
    );
    let _ = std::fs::remove_dir_all(base);
}

#[test]
fn notices_and_their_reader_marks_expire_after_the_retention_window() {
    let base = scratch("expiry");
    record_notice(&base, "local", &recovery(100)).expect("record");
    assert_eq!(take_notices_at(&base, "tui", 200).expect("take").len(), 1);
    let expired = 100 + NOTICE_RETENTION_SECONDS;
    assert!(
        take_notices_at(&base, "desktop", expired)
            .expect("expired")
            .is_empty()
    );
    let left = std::fs::read_dir(base.join(NOTICE_DIR))
        .expect("dir")
        .count();
    assert_eq!(left, 0);
    let _ = std::fs::remove_dir_all(base);
}

#[test]
fn a_notice_younger_than_the_retention_window_is_kept_for_later_readers() {
    let base = scratch("young");
    record_notice(&base, "local", &recovery(100)).expect("record");
    let almost = 100 + NOTICE_RETENTION_SECONDS - 1;
    assert_eq!(
        take_notices_at(&base, "tui", almost).expect("take").len(),
        1
    );
    assert_eq!(
        take_notices_at(&base, "desktop", almost)
            .expect("later reader")
            .len(),
        1
    );
    let _ = std::fs::remove_dir_all(base);
}

#[test]
fn a_reader_label_must_be_a_plain_name() {
    let base = scratch("reader");
    for label in ["", "../x", "a/b", "a b"] {
        assert!(take_notices_at(&base, label, 1).is_err(), "{label}");
    }
    let _ = std::fs::remove_dir_all(base);
}

#[test]
fn a_notice_never_carries_paths_or_key_material() {
    let base = scratch("content");
    record_notice(&base, "config-trust", &recovery(5)).expect("record");
    let entry = std::fs::read_dir(base.join(NOTICE_DIR))
        .expect("dir")
        .flatten()
        .next()
        .expect("notice");
    let raw = std::fs::read_to_string(entry.path()).expect("read");
    assert_eq!(
        raw,
        r#"{"v":1,"store":"config-trust","reason":"key_missing","recoveredAt":5}"#
    );
    let _ = std::fs::remove_dir_all(base);
}

#[test]
fn unusable_labels_and_unreadable_notices_are_refused_or_dropped() {
    let base = scratch("invalid");
    for label in ["", "../escape", "a/b", "C:\\x", "line\nbreak"] {
        assert!(
            record_notice(&base, label, &recovery(1)).is_err(),
            "{label}"
        );
    }
    std::fs::create_dir_all(base.join(NOTICE_DIR)).expect("dir");
    std::fs::write(base.join(NOTICE_DIR).join("garbage.json"), b"{not json").expect("garbage");
    assert!(take_notices_at(&base, "tui", 1).expect("take").is_empty());
    assert!(!base.join(NOTICE_DIR).join("garbage.json").exists());
    let _ = std::fs::remove_dir_all(base);
}

#[test]
fn no_notice_folder_means_no_notices() {
    let base = scratch("none");
    assert!(take_notices(&base, "tui").expect("take").is_empty());
    let _ = std::fs::remove_dir_all(base);
}
