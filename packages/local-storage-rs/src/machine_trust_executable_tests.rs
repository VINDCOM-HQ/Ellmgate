use std::path::{Path, PathBuf};

use super::verify_protected_executable;

struct TempDir(PathBuf);

impl TempDir {
    fn new(label: &str) -> Self {
        let mut random = [0u8; 8];
        getrandom::getrandom(&mut random).expect("random");
        let root = std::env::temp_dir().join(format!(
            "ellmgate-executable-trust-{label}-{}-{}",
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

#[cfg(unix)]
fn system_executable() -> PathBuf {
    PathBuf::from("/usr/bin/env")
}

#[cfg(target_os = "windows")]
fn system_executable() -> PathBuf {
    std::env::var_os("SystemRoot")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\Windows"))
        .join("System32")
        .join("cmd.exe")
}

fn rejection(path: &Path) -> String {
    match verify_protected_executable(path) {
        Ok(()) => panic!("{} was trusted", path.display()),
        Err(error) => format!("{error:#}"),
    }
}

#[test]
fn an_administrator_installed_system_executable_is_trusted() {
    verify_protected_executable(&system_executable()).expect("system executable is trusted");
}

#[test]
fn a_copy_in_a_folder_the_user_owns_is_refused() {
    let temp = TempDir::new("user-copy");
    let copy = temp.path().join("ellmgate-engine");
    std::fs::copy(system_executable(), &copy).expect("copy");
    let message = rejection(&copy);
    assert!(
        message.contains("not owned by")
            || message.contains("writable by")
            || message.contains("symlink"),
        "{message}"
    );
}

#[test]
fn a_missing_executable_is_refused() {
    let missing = system_executable()
        .parent()
        .expect("parent")
        .join("ellmgate-engine-absent");
    assert!(rejection(&missing).contains("not found"));
}

#[test]
fn a_folder_is_not_an_executable() {
    let folder = system_executable().parent().expect("parent").to_path_buf();
    assert!(verify_protected_executable(&folder).is_err());
}

#[test]
fn relative_paths_are_refused() {
    assert!(verify_protected_executable(Path::new("bin/ellmgate-engine")).is_err());
}

#[cfg(unix)]
mod unix {
    use super::*;

    #[test]
    fn a_symlink_to_a_trusted_executable_is_refused() {
        let temp = TempDir::new("symlink");
        let link = temp.path().join("ellmgate-engine");
        std::os::unix::fs::symlink(system_executable(), &link).expect("symlink");
        assert!(verify_protected_executable(&link).is_err());
    }

    #[test]
    fn directory_rules_accept_only_root_folders_nobody_else_can_write() {
        use super::super::{Node, check_folder};
        let root = Node {
            uid: 0,
            mode: 0o040755,
        };
        assert!(check_folder(&root).is_ok());
        assert!(check_folder(&Node { uid: 501, ..root }).is_err());
        for mode in [0o040757, 0o040775, 0o041777] {
            assert!(check_folder(&Node { mode, ..root }).is_err(), "{mode:o}");
        }
        assert!(
            check_folder(&Node {
                mode: 0o100755,
                ..root
            })
            .is_err()
        );
    }

    #[test]
    fn file_rules_require_a_root_owned_executable_nobody_else_can_write() {
        use super::super::{Node, check_file};
        let file = Node {
            uid: 0,
            mode: 0o100755,
        };
        assert!(check_file(&file).is_ok());
        assert!(check_file(&Node { uid: 501, ..file }).is_err());
        assert!(
            check_file(&Node {
                mode: 0o100775,
                ..file
            })
            .is_err()
        );
        assert!(
            check_file(&Node {
                mode: 0o100644,
                ..file
            })
            .is_err()
        );
    }
}
