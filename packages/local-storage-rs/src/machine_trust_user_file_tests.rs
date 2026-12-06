use std::path::{Path, PathBuf};

use super::*;

const LIMIT: u64 = 1024;

fn good_facts() -> UserFileFacts {
    UserFileFacts {
        folder_owned: true,
        folder_private: true,
        regular: true,
        single_link: true,
        owned: true,
        private: true,
        size: 32,
    }
}

#[test]
fn the_rules_accept_only_a_private_file_in_a_private_folder_we_own() {
    assert!(evaluate_user_file(&good_facts(), LIMIT).is_ok());
    for (facts, reason) in [
        (
            UserFileFacts {
                folder_owned: false,
                ..good_facts()
            },
            "folder holding the file is not owned",
        ),
        (
            UserFileFacts {
                folder_private: false,
                ..good_facts()
            },
            "folder holding the file can be reached",
        ),
        (
            UserFileFacts {
                regular: false,
                ..good_facts()
            },
            "not a regular file",
        ),
        (
            UserFileFacts {
                single_link: false,
                ..good_facts()
            },
            "more than one name",
        ),
        (
            UserFileFacts {
                owned: false,
                ..good_facts()
            },
            "not owned by you",
        ),
        (
            UserFileFacts {
                private: false,
                ..good_facts()
            },
            "can be reached by other accounts",
        ),
        (
            UserFileFacts {
                size: LIMIT + 1,
                ..good_facts()
            },
            "too large",
        ),
    ] {
        let message = format!("{:#}", evaluate_user_file(&facts, LIMIT).expect_err(reason));
        assert!(message.contains(reason), "{message}");
    }
}

#[test]
fn relative_and_bare_paths_are_refused() {
    assert!(take_private_user_file(Path::new("password"), LIMIT).is_err());
    assert!(take_private_user_file(Path::new("relative/password"), LIMIT).is_err());
}

struct Folder(PathBuf);

impl Folder {
    fn private(label: &str) -> Self {
        let mut random = [0u8; 8];
        getrandom::getrandom(&mut random).expect("random");
        let path = std::env::temp_dir().join(format!(
            "ellmgate-user-file-{label}-{}-{}",
            std::process::id(),
            hex::encode(random)
        ));
        crate::private_fs::create_private_root(&path).expect("private folder");
        Self(path)
    }

    fn file(&self, name: &str, bytes: &[u8]) -> PathBuf {
        let path = self.0.join(name);
        std::fs::write(&path, bytes).expect("write");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).expect("mode");
        }
        path
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
fn a_private_file_is_read_and_then_deleted() {
    let folder = Folder::private("good");
    let path = folder.file("password", b"s3cr3t\n");
    let bytes = take_private_user_file(&path, LIMIT).expect("taken");
    assert_eq!(bytes.as_slice(), b"s3cr3t\n");
    assert!(!path.exists(), "the file is deleted after reading");
}

#[test]
fn an_oversize_file_is_refused_and_left_alone() {
    let folder = Folder::private("oversize");
    let path = folder.file("password", &vec![b'a'; 2048]);
    let message = format!(
        "{:#}",
        take_private_user_file(&path, LIMIT).expect_err("too large")
    );
    assert!(message.contains("too large"), "{message}");
    assert!(path.exists());
}

#[test]
fn a_missing_file_is_refused() {
    let folder = Folder::private("missing");
    assert!(take_private_user_file(&folder.0.join("absent"), LIMIT).is_err());
}

#[test]
fn a_file_in_a_shared_folder_is_refused() {
    let shared =
        std::env::temp_dir().join(format!("ellmgate-user-file-shared-{}", std::process::id()));
    std::fs::create_dir_all(&shared).expect("dir");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&shared, std::fs::Permissions::from_mode(0o755)).expect("mode");
    }
    #[cfg(target_os = "windows")]
    grant_everyone(&shared);
    let path = shared.join("password");
    std::fs::write(&path, b"s3cr3t").expect("write");
    let refused = take_private_user_file(&path, LIMIT);
    let exists = path.exists();
    let _ = std::fs::remove_dir_all(&shared);
    assert!(refused.is_err());
    assert!(exists, "a refused file is not deleted");
}

#[cfg(target_os = "windows")]
fn grant_everyone(path: &Path) {
    let status = std::process::Command::new("icacls")
        .arg(path)
        .args(["/grant", "*S-1-1-0:(OI)(CI)R", "/Q"])
        .status()
        .expect("icacls");
    assert!(status.success());
}

#[cfg(target_os = "windows")]
#[test]
fn a_file_another_account_can_read_is_refused() {
    let folder = Folder::private("loose");
    let path = folder.file("password", b"s3cr3t");
    let status = std::process::Command::new("icacls")
        .arg(&path)
        .args(["/grant", "*S-1-1-0:R", "/Q"])
        .status()
        .expect("icacls");
    assert!(status.success());
    let message = format!(
        "{:#}",
        take_private_user_file(&path, LIMIT).expect_err("loose")
    );
    assert!(
        message.contains("can be reached by other accounts"),
        "{message}"
    );
    assert!(path.exists());
}

#[cfg(target_os = "windows")]
#[test]
fn a_junction_folder_is_refused() {
    let target = Folder::private("junction-target");
    target.file("password", b"s3cr3t");
    let link = std::env::temp_dir().join(format!(
        "ellmgate-user-file-junction-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir(&link);
    let status = std::process::Command::new("cmd")
        .args(["/C", "mklink", "/J"])
        .arg(&link)
        .arg(&target.0)
        .stdout(std::process::Stdio::null())
        .status()
        .expect("mklink");
    assert!(status.success());
    let refused = take_private_user_file(&link.join("password"), LIMIT);
    let _ = std::fs::remove_dir(&link);
    let message = format!("{:#}", refused.expect_err("junction"));
    assert!(message.contains("reparse point"), "{message}");
    assert!(target.0.join("password").exists());
}

#[cfg(target_os = "windows")]
#[test]
fn a_symlinked_file_is_refused_when_symlinks_can_be_created() {
    let folder = Folder::private("symlink");
    let real = folder.file("real", b"s3cr3t");
    let link = folder.0.join("password");
    if std::os::windows::fs::symlink_file(&real, &link).is_err() {
        return;
    }
    let message = format!(
        "{:#}",
        take_private_user_file(&link, LIMIT).expect_err("symlink")
    );
    assert!(message.contains("reparse point"), "{message}");
    assert!(real.exists());
}

#[cfg(unix)]
mod unix {
    use std::os::unix::fs::PermissionsExt;

    use super::*;

    #[cfg(not(target_os = "macos"))]
    fn root_owned_file() -> PathBuf {
        PathBuf::from("/etc/hosts")
    }

    #[cfg(target_os = "macos")]
    fn root_owned_file() -> PathBuf {
        PathBuf::from("/private/etc/hosts")
    }

    #[test]
    fn a_file_other_users_can_read_is_refused() {
        let folder = Folder::private("loose");
        let path = folder.file("password", b"s3cr3t");
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).expect("mode");
        let message = format!(
            "{:#}",
            take_private_user_file(&path, LIMIT).expect_err("loose")
        );
        assert!(
            message.contains("can be reached by other accounts"),
            "{message}"
        );
        assert!(path.exists());
    }

    #[test]
    fn a_symlinked_file_is_refused() {
        let folder = Folder::private("symlink");
        let real = folder.file("real", b"s3cr3t");
        let link = folder.0.join("password");
        std::os::unix::fs::symlink(&real, &link).expect("symlink");
        assert!(take_private_user_file(&link, LIMIT).is_err());
        assert!(real.exists());
    }

    #[test]
    fn a_hard_linked_file_is_refused() {
        let folder = Folder::private("hardlink");
        let real = folder.file("real", b"s3cr3t");
        let link = folder.0.join("password");
        std::fs::hard_link(&real, &link).expect("hard link");
        let message = format!(
            "{:#}",
            take_private_user_file(&link, LIMIT).expect_err("links")
        );
        assert!(message.contains("more than one name"), "{message}");
    }

    #[test]
    fn a_file_owned_by_root_is_refused_for_a_normal_user() {
        if unsafe { libc::geteuid() } == 0 {
            return;
        }
        let message = format!(
            "{:#}",
            take_private_user_file(&root_owned_file(), LIMIT).expect_err("foreign")
        );
        assert!(message.contains("not owned by you"), "{message}");
    }
}
