use std::path::PathBuf;

use super::read_password_file;

struct PrivateFolder(PathBuf);

impl PrivateFolder {
    fn new(label: &str) -> Self {
        let path = std::env::temp_dir().join(format!(
            "ellmgate-tui-password-file-{label}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).expect("folder");
        restrict(&path);
        Self(path)
    }

    fn file(&self, bytes: &[u8]) -> PathBuf {
        let path = self.0.join("password");
        std::fs::write(&path, bytes).expect("write");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).expect("mode");
        }
        path
    }
}

impl Drop for PrivateFolder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[cfg(unix)]
fn restrict(path: &std::path::Path) {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700)).expect("mode");
}

#[cfg(windows)]
fn restrict(path: &std::path::Path) {
    let user = std::env::var("USERNAME").expect("USERNAME");
    let status = std::process::Command::new("icacls")
        .arg(path)
        .args(["/inheritance:r", "/grant:r"])
        .arg(format!("{user}:(OI)(CI)F"))
        .arg("*S-1-5-18:(OI)(CI)F")
        .arg("/Q")
        .status()
        .expect("icacls");
    assert!(status.success());
}

fn text(path: &std::path::Path) -> String {
    path.to_string_lossy().into_owned()
}

#[test]
fn the_password_is_read_from_a_private_file_and_the_file_is_deleted() {
    let folder = PrivateFolder::new("good");
    let path = folder.file(b"attach-secret\r\n");
    assert_eq!(
        read_password_file(&text(&path)).expect("password"),
        "attach-secret"
    );
    assert!(!path.exists());
}

#[test]
fn a_relative_or_missing_file_is_refused_without_echoing_anything() {
    let message = format!(
        "{:#}",
        read_password_file("password").expect_err("relative")
    );
    assert!(message.contains("--password-file was refused"), "{message}");
    let folder = PrivateFolder::new("missing");
    assert!(read_password_file(&text(&folder.0.join("absent"))).is_err());
}

#[test]
fn an_empty_or_multi_line_password_is_refused() {
    let folder = PrivateFolder::new("lines");
    let path = folder.file(b"first\nsecond\n");
    let message = format!("{:#}", read_password_file(&text(&path)).expect_err("lines"));
    assert!(message.contains("single line"), "{message}");
    assert!(!message.contains("first"), "{message}");
    let empty = folder.file(b"\n");
    assert!(read_password_file(&text(&empty)).is_err());
}

#[test]
fn an_oversize_file_is_refused() {
    let folder = PrivateFolder::new("oversize");
    let path = folder.file(&vec![b'a'; 4096]);
    let message = format!(
        "{:#}",
        read_password_file(&text(&path)).expect_err("oversize")
    );
    assert!(message.contains("too large"), "{message}");
}

#[test]
fn a_file_in_a_shared_folder_is_refused() {
    let shared = std::env::temp_dir().join(format!(
        "ellmgate-tui-password-file-shared-{}",
        std::process::id()
    ));
    std::fs::create_dir_all(&shared).expect("folder");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&shared, std::fs::Permissions::from_mode(0o755)).expect("mode");
    }
    #[cfg(windows)]
    {
        let status = std::process::Command::new("icacls")
            .arg(&shared)
            .args(["/grant", "*S-1-1-0:(OI)(CI)R", "/Q"])
            .status()
            .expect("icacls");
        assert!(status.success());
    }
    let path = shared.join("password");
    std::fs::write(&path, b"attach-secret").expect("write");
    let refused = read_password_file(&text(&path));
    let kept = path.exists();
    let _ = std::fs::remove_dir_all(&shared);
    assert!(refused.is_err());
    assert!(kept);
}
