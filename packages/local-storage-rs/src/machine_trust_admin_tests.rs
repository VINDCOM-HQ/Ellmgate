use super::*;

fn temp_path(label: &str) -> std::path::PathBuf {
    let mut random = [0u8; 8];
    getrandom::getrandom(&mut random).expect("random");
    std::env::temp_dir().join(format!(
        "ellmgate-admin-{label}-{}-{}",
        std::process::id(),
        hex::encode(random)
    ))
}

#[cfg(unix)]
fn write_private(path: &Path, bytes: &[u8]) {
    use std::os::unix::fs::PermissionsExt;
    std::fs::write(path, bytes).expect("seed");
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600)).expect("chmod");
}

#[cfg(target_os = "windows")]
fn write_private(path: &Path, bytes: &[u8]) {
    use std::io::Write;
    let mut file = crate::windows_acl::create_private_file(path).expect("private file");
    file.write_all(bytes).expect("seed");
}

#[test]
fn a_rejected_token_file_is_left_in_place() {
    let path = temp_path("user-token");
    std::fs::write(&path, "egt_x.y\n").expect("seed");
    match take_token_file(&path, 4096) {
        Err(TokenFileError::Rejected(reason)) => assert!(!reason.contains("egt_")),
        other => panic!("expected a rejection, got {other:?}"),
    }
    assert!(
        path.exists(),
        "a file that failed the checks must never be deleted"
    );
    let _ = std::fs::remove_file(&path);
}

fn trusted_facts() -> TokenFacts {
    TokenFacts {
        regular: true,
        single_link: true,
        owner_trusted: true,
        access_private: true,
        size: 100,
    }
}

#[test]
fn only_a_private_single_link_regular_administrator_file_passes() {
    assert!(evaluate_token(&trusted_facts(), 4096).is_ok());
    for (label, facts) in [
        (
            "oversized",
            TokenFacts {
                size: 4097,
                ..trusted_facts()
            },
        ),
        (
            "mis-moded",
            TokenFacts {
                access_private: false,
                ..trusted_facts()
            },
        ),
        (
            "fifo or device",
            TokenFacts {
                regular: false,
                ..trusted_facts()
            },
        ),
        (
            "hard link",
            TokenFacts {
                single_link: false,
                ..trusted_facts()
            },
        ),
        (
            "user owned",
            TokenFacts {
                owner_trusted: false,
                ..trusted_facts()
            },
        ),
    ] {
        assert!(evaluate_token(&facts, 4096).is_err(), "{label}");
    }
}

#[test]
fn nothing_is_read_or_deleted_when_the_checks_fail() {
    let mut read = false;
    let mut deleted = false;
    let result = finish_take(
        Err(anyhow::anyhow!("mis-moded")),
        || {
            read = true;
            Ok(zeroize::Zeroizing::new(Vec::new()))
        },
        || {
            deleted = true;
            Ok(())
        },
    );
    assert!(matches!(result, Err(TokenFileError::Rejected(_))));
    assert!(!read && !deleted);
    let taken = finish_take(
        Ok(()),
        || Ok(zeroize::Zeroizing::new(b"egt_x.y".to_vec())),
        || Ok(()),
    )
    .expect("taken");
    assert_eq!(taken.bytes(), b"egt_x.y");
    assert!(matches!(
        finish_take(
            Ok(()),
            || Ok(zeroize::Zeroizing::new(Vec::new())),
            || Err(anyhow::anyhow!("busy"))
        ),
        Err(TokenFileError::NotDeleted(_))
    ));
}

#[cfg(unix)]
#[test]
fn a_fifo_is_never_unlinked() {
    let path = temp_path("fifo-token");
    let raw = std::ffi::CString::new(path.as_os_str().as_encoded_bytes()).expect("path");
    assert_eq!(unsafe { libc::mkfifo(raw.as_ptr(), 0o600) }, 0);
    assert!(take_token_file(&path, 4096).is_err());
    assert!(std::fs::symlink_metadata(&path).is_ok());
    let _ = std::fs::remove_file(&path);
}

#[test]
fn a_missing_or_relative_token_file_is_not_opened() {
    assert!(matches!(
        take_token_file(&temp_path("missing"), 4096),
        Err(TokenFileError::NotOpened(_))
    ));
    assert!(matches!(
        take_token_file(Path::new("relative-token.txt"), 4096),
        Err(TokenFileError::NotOpened(_))
    ));
}

#[test]
fn a_private_user_token_file_is_read_without_being_deleted() {
    let path = temp_path("private-token");
    write_private(&path, b"egt_x.y");
    let bytes = read_private_user_file(&path, 4096).expect("private file");
    assert_eq!(bytes.as_slice(), b"egt_x.y");
    assert!(path.exists());
    assert!(read_private_user_file(&path, 3).is_err());
    assert!(read_private_user_file(Path::new("relative"), 4096).is_err());
    let shared = temp_path("shared-token");
    std::fs::write(&shared, "egt_x.y").expect("seed");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&shared, std::fs::Permissions::from_mode(0o644)).expect("chmod");
        assert!(read_private_user_file(&shared, 4096).is_err());
    }
    let _ = std::fs::remove_file(&shared);
    let _ = std::fs::remove_file(&path);
}

#[test]
fn machine_files_are_never_written_or_removed_in_a_user_writable_directory() {
    let dir = temp_path("machine-dir");
    std::fs::create_dir_all(&dir).expect("dir");
    let target = dir.join("enrollment-record.json");
    assert!(write_protected_file(&target, b"{}").is_err());
    assert!(!target.exists());
    assert_eq!(
        std::fs::read_dir(&dir).expect("list").count(),
        0,
        "no temporary file may be left behind"
    );
    std::fs::write(&target, "{}").expect("seed");
    assert!(remove_protected_file(&target).is_err());
    assert!(target.exists());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn elevation_can_be_determined_and_tokens_never_print() {
    assert!(is_elevated().is_ok());
    let token = TakenToken(zeroize::Zeroizing::new(b"egt_secret".to_vec()));
    assert!(!format!("{token:?}").contains("secret"));
    assert_eq!(token.bytes(), b"egt_secret");
}

#[test]
fn a_unix_token_file_must_be_owner_only_in_a_directory_others_cannot_write() {
    assert!(unix_token_access_private(0o600_u32, 0o755_u32));
    assert!(unix_token_access_private(0o400_u32, 0o700_u32));
    assert!(!unix_token_access_private(0o640_u32, 0o755_u32));
    assert!(!unix_token_access_private(0o600_u32, 0o775_u32));
    assert!(!unix_token_access_private(0o600_u32, 0o757_u32));
    assert!(!unix_token_access_private(0o600_u32, 0o1777_u32));
}
