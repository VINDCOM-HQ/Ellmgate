use super::{forward_engine_stdout, launch_password};

#[test]
fn each_launch_password_is_fresh_published_hex() {
    let value = launch_password().expect("random");
    assert_eq!(
        value.len(),
        ellmgate_engine_api::launch::SERVER_PASSWORD_BYTES * 2
    );
    assert!(value.chars().all(|character| character.is_ascii_hexdigit()));
    assert_ne!(value, launch_password().expect("random"));
}

#[tokio::test]
async fn the_engine_url_comes_only_from_its_allowed_announcement() {
    let stdout: &[u8] = b"starting\nellmgate engine listening on https://0.0.0.0:9\nellmgate engine listening on http://127.0.0.1:4096\nellmgate engine listening on https://127.0.0.1:51234\nready\n";
    let (sender, receiver) = tokio::sync::oneshot::channel();
    let mut log = Vec::new();
    forward_engine_stdout(stdout, &mut log, sender, false).await;
    assert_eq!(receiver.await.unwrap(), "https://127.0.0.1:51234");
    let logged = String::from_utf8(log).expect("utf8");
    assert!(logged.contains("starting\n"), "{logged}");
    assert!(logged.contains("ready\n"), "{logged}");
    assert!(logged.contains("127.0.0.1:51234"), "{logged}");
}

#[tokio::test]
async fn no_announcement_means_no_port() {
    let stdout: &[u8] = b"note: ellmgate engine listening on http://127.0.0.1:4096\n";
    let (sender, receiver) = tokio::sync::oneshot::channel();
    let mut log = Vec::new();
    forward_engine_stdout(stdout, &mut log, sender, true).await;
    assert!(receiver.await.is_err());
}

#[cfg(unix)]
#[test]
fn the_runtime_socket_dir_is_private_owned_and_under_the_operating_system_base() {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};
    let dir = super::runtime_socket_dir().expect("socket dir");
    let metadata = std::fs::symlink_metadata(&dir).expect("metadata");
    let owner = metadata.uid();
    let mode = metadata.permissions().mode() & 0o777;
    let parent = dir.parent().map(std::path::Path::to_path_buf);
    let _ = std::fs::remove_dir(&dir);
    assert_eq!(owner, unsafe { libc::geteuid() });
    assert_eq!(mode & 0o077, 0);
    assert_eq!(
        parent,
        Some(ellmgate_local_storage::user_runtime::user_runtime_base())
    );
}
