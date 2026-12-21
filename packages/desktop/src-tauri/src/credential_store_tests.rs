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

fn save_legacy_sign_in(store: &SecureStore) {
    store
        .write_bytes(
            &SAVED_SIGN_IN_KEY,
            br#"{"access_token":"a","refresh_token":"r","id_token":null,"expires_at":18446744073709551615}"#,
        )
        .unwrap();
}

#[test]
fn a_sign_in_saved_by_an_earlier_version_is_removed_unread() {
    let (dir, store) = scratch_store("legacy");
    save_legacy_sign_in(&store);
    assert!(store.read_bytes(&SAVED_SIGN_IN_KEY).unwrap().is_some());
    remove_saved_sign_in(&store).unwrap();
    assert_eq!(store.read_bytes(&SAVED_SIGN_IN_KEY).unwrap(), None);
    remove_saved_sign_in(&store).unwrap();
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn the_process_store_is_cleared_without_touching_real_app_data() {
    let store = user_store().unwrap();
    save_legacy_sign_in(&store);
    discard_saved_sign_in().unwrap();
    assert_eq!(store.read_bytes(&SAVED_SIGN_IN_KEY).unwrap(), None);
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
