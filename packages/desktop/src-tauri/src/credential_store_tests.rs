use super::*;
use ellmgate_local_storage::{Binding, user_credentials};

fn scratch_store(name: &str) -> (std::path::PathBuf, SecureStore) {
    let dir = std::env::temp_dir().join(format!(
        "ellmgate-desktop-credential-{name}-{}",
        uuid::Uuid::new_v4()
    ));
    let store = SecureStore::open_with_key(
        dir.join("secure"),
        Binding::local("test-user".to_string()).unwrap(),
        [9; 32],
    )
    .unwrap();
    (dir, store)
}

#[test]
fn a_stored_sign_in_reads_back_and_is_gone_after_removal() {
    let (dir, store) = scratch_store("round-trip");
    let data = vec![0xAB_u8; 8_192];
    write_sign_in(&store, &data).unwrap();
    assert_eq!(load_sign_in(&store).unwrap(), Some(data));
    remove_sign_in(&store).unwrap();
    assert_eq!(load_sign_in(&store).unwrap(), None);
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn an_empty_sign_in_is_refused() {
    let (dir, store) = scratch_store("empty");
    assert!(write_sign_in(&store, &[]).is_err());
    assert_eq!(load_sign_in(&store).unwrap(), None);
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn the_sign_in_is_encrypted_on_disk() {
    let (dir, store) = scratch_store("encrypted");
    let marker = b"desktop-refresh-token-marker";
    write_sign_in(&store, marker).unwrap();
    let leaked = walk(&dir)
        .into_iter()
        .filter_map(|path| std::fs::read(path).ok())
        .any(|bytes| bytes.windows(marker.len()).any(|window| window == marker));
    assert!(!leaked);
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn the_desktop_store_sits_beside_the_tui_store_in_its_own_namespace() {
    let desktop = user_credentials::binding_for(DESKTOP_ISSUER, DESKTOP_DEPLOYMENT, "alice")
        .unwrap()
        .namespace()
        .unwrap();
    let tui =
        user_credentials::binding_for("ellmgate-tui-credentials", DESKTOP_DEPLOYMENT, "alice")
            .unwrap()
            .namespace()
            .unwrap();
    assert_ne!(desktop, tui);
}

#[test]
fn the_process_store_round_trips_without_touching_real_app_data() {
    let data = b"process-store".to_vec();
    store_sign_in(&data).unwrap();
    assert_eq!(read_sign_in().unwrap(), Some(data));
    delete_sign_in().unwrap();
    assert_eq!(read_sign_in().unwrap(), None);
}

fn walk(dir: &std::path::Path) -> Vec<std::path::PathBuf> {
    std::fs::read_dir(dir)
        .map(|entries| {
            entries
                .flatten()
                .flat_map(|entry| {
                    let path = entry.path();
                    if path.is_dir() {
                        walk(&path)
                    } else {
                        vec![path]
                    }
                })
                .collect()
        })
        .unwrap_or_default()
}
