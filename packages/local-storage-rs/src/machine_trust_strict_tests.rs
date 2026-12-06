use std::path::{Path, PathBuf};

use super::{ProtectedFileError, read_protected_file_strict};
use crate::machine_trust::read_protected_file;

const LIMIT: u64 = 64 * 1024;

struct TempDir(PathBuf);

impl TempDir {
    fn new(label: &str) -> Self {
        let mut random = [0u8; 8];
        getrandom::getrandom(&mut random).expect("random");
        let root = std::env::temp_dir().join(format!(
            "ellmgate-strict-trust-{label}-{}-{}",
            std::process::id(),
            hex::encode(random)
        ));
        std::fs::create_dir_all(&root).expect("temp dir");
        #[cfg(unix)]
        let root = std::fs::canonicalize(&root).expect("canonical temp dir");
        Self(root)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
fn system_dir() -> PathBuf {
    PathBuf::from("/etc")
}

#[cfg(target_os = "macos")]
fn system_dir() -> PathBuf {
    PathBuf::from("/private/etc")
}

#[cfg(target_os = "windows")]
fn system_dir() -> PathBuf {
    std::env::var_os("SystemRoot")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\Windows"))
        .join("System32")
        .join("drivers")
        .join("etc")
}

#[test]
fn a_missing_file_in_an_untrusted_folder_is_an_untrusted_folder_error() {
    let temp = TempDir::new("untrusted-missing");
    let missing = temp.path().join("ellmgate.json");
    match read_protected_file_strict(&missing, LIMIT) {
        Err(error @ ProtectedFileError::UntrustedFolder(_)) => {
            assert!(error.is_untrusted_folder());
            let message = error.to_string();
            assert!(message.contains("not protected"), "{message}");
        }
        other => panic!("expected an untrusted folder error, got {other:?}"),
    }
}

#[test]
fn a_present_file_in_an_untrusted_folder_is_rejected_not_reported_as_an_untrusted_folder() {
    let temp = TempDir::new("untrusted-present");
    let file = temp.path().join("ellmgate.json");
    std::fs::write(&file, b"{}").expect("file");
    match read_protected_file_strict(&file, LIMIT) {
        Err(error @ ProtectedFileError::Rejected(_)) => assert!(!error.is_untrusted_folder()),
        other => panic!("expected a rejection, got {other:?}"),
    }
}

#[test]
fn a_missing_file_in_a_protected_folder_is_absent() {
    let missing = system_dir().join("ellmgate-strict-trust-absent.json");
    assert_eq!(
        read_protected_file_strict(&missing, LIMIT).expect("absent"),
        None
    );
    let deeper = system_dir()
        .join("ellmgate-strict-trust-absent")
        .join("ellmgate.json");
    assert_eq!(
        read_protected_file_strict(&deeper, LIMIT).expect("absent"),
        None
    );
}

#[test]
fn malformed_paths_are_rejections() {
    assert!(matches!(
        read_protected_file_strict(Path::new("relative/ellmgate.json"), LIMIT),
        Err(ProtectedFileError::Rejected(_))
    ));
}

#[test]
fn the_lenient_reader_keeps_reporting_an_untrusted_missing_file_as_absent() {
    let temp = TempDir::new("lenient");
    assert_eq!(
        read_protected_file(&temp.path().join("ellmgate.json"), LIMIT).expect("absent"),
        None
    );
}
