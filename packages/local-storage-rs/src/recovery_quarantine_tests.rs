use super::*;

fn scratch(name: &str) -> PathBuf {
    let mut random = [0u8; 6];
    getrandom::getrandom(&mut random).expect("random");
    let path = std::env::temp_dir().join(format!(
        "ellmgate-quarantine-{name}-{}-{}",
        std::process::id(),
        hex::encode(random)
    ));
    std::fs::create_dir_all(&path).expect("scratch");
    path
}

#[test]
fn stamps_are_utc_and_round_trip() {
    assert_eq!(utc_stamp(0), "19700101T000000Z");
    assert_eq!(utc_stamp(1_800_000_000), "20270115T080000Z");
    assert_eq!(utc_stamp(951_782_400), "20000229T000000Z");
    for seconds in [0, 59, 86_399, 951_782_400, 1_800_000_000, 4_102_444_799] {
        assert_eq!(parse_stamp(&utc_stamp(seconds)), Some(seconds));
    }
}

#[test]
fn anything_that_is_not_a_canonical_stamp_is_ignored() {
    for invalid in [
        "",
        "20270115T080000",
        "20271315T080000Z",
        "20270230T080000Z",
        "20270115T246000Z",
        "2027011ST080000Z",
        "+0270115T080000Z",
    ] {
        assert_eq!(parse_stamp(invalid), None, "{invalid}");
    }
}

#[test]
fn a_store_is_moved_to_a_unique_sibling_and_back() {
    let base = scratch("move");
    let root = base.join("local");
    std::fs::create_dir_all(root.join("meta")).expect("store");
    std::fs::write(root.join("meta").join("store.json"), b"ELMGST01").expect("record");
    let first = move_aside(&root, 1_800_000_000).expect("moved");
    assert_eq!(first.name, "local.unreadable-20270115T080000Z");
    assert!(!root.exists());
    assert!(first.path.join("meta").join("store.json").is_file());
    std::fs::create_dir_all(&root).expect("fresh");
    let second = move_aside(&root, 1_800_000_000).expect("moved again");
    assert_eq!(second.name, "local.unreadable-20270115T080000Z-1");
    assert_eq!(
        quarantines(&base, "local")
            .expect("list")
            .into_iter()
            .map(|(stamp, _)| stamp)
            .collect::<Vec<_>>(),
        vec![1_800_000_000, 1_800_000_000]
    );
    restore(&first, &root).expect("restored");
    assert!(root.join("meta").join("store.json").is_file());
    let _ = std::fs::remove_dir_all(base);
}

#[test]
fn a_file_or_an_already_set_aside_name_is_never_moved() {
    let base = scratch("not-a-dir");
    let file = base.join("local");
    std::fs::write(&file, b"x").expect("file");
    assert!(move_aside(&file, 1).is_err());
    assert!(file.is_file());
    let nested = base.join("local.unreadable-19700101T000001Z");
    std::fs::create_dir_all(&nested).expect("dir");
    assert!(move_aside(&nested, 2).is_err());
    assert!(nested.is_dir());
    let _ = std::fs::remove_dir_all(base);
}

#[test]
fn other_stores_and_unrelated_names_are_not_counted_as_set_aside() {
    let base = scratch("names");
    for name in [
        "config-trust.unreadable-20270115T080000Z",
        "config.unreadable-20270115T080000Z",
        "config-trust.unreadable-garbage",
        "config-trust",
    ] {
        std::fs::create_dir_all(base.join(name)).expect("dir");
    }
    std::fs::write(
        base.join("config-trust.unreadable-20270114T080000Z"),
        b"file",
    )
    .expect("file");
    let found = quarantines(&base, "config-trust").expect("list");
    assert_eq!(found.len(), 1);
    assert_eq!(
        recent_count(&base, "config-trust", 1_800_000_000).expect("count"),
        1
    );
    assert_eq!(
        recent_count(&base, "config-trust", 1_800_000_000 + RETENTION_SECONDS).expect("count"),
        0
    );
    let _ = std::fs::remove_dir_all(base);
}

#[cfg(unix)]
#[test]
fn a_symlinked_store_is_never_moved() {
    let base = scratch("symlink");
    let real = base.join("real");
    std::fs::create_dir_all(&real).expect("real");
    let link = base.join("local");
    std::os::unix::fs::symlink(&real, &link).expect("symlink");
    assert!(move_aside(&link, 1).is_err());
    assert!(
        std::fs::symlink_metadata(&link)
            .expect("link")
            .file_type()
            .is_symlink()
    );
    assert!(quarantines(&base, "local").expect("list").is_empty());
    let planted = base.join("local.unreadable-19700101T000001Z");
    std::os::unix::fs::symlink(&real, &planted).expect("planted symlink");
    assert!(quarantines(&base, "local").expect("list").is_empty());
    let _ = std::fs::remove_dir_all(base);
}

#[cfg(target_os = "windows")]
#[test]
fn a_symlinked_store_is_never_moved() {
    let base = scratch("symlink");
    let real = base.join("real");
    std::fs::create_dir_all(&real).expect("real");
    let link = base.join("local");
    if std::os::windows::fs::symlink_dir(&real, &link).is_err() {
        let _ = std::fs::remove_dir_all(base);
        return;
    }
    assert!(move_aside(&link, 1).is_err());
    assert!(
        std::fs::symlink_metadata(&link)
            .expect("link")
            .file_type()
            .is_symlink()
    );
    assert!(quarantines(&base, "local").expect("list").is_empty());
    let _ = std::fs::remove_dir(&link);
    let _ = std::fs::remove_dir_all(base);
}
