use ellmgate_engine_store::SessionOrigin;
use serde_json::json;

use super::*;

fn temp_root(name: &str) -> PathBuf {
    let root = std::env::temp_dir().join(format!(
        "ellmgate-engine-storage-test-{name}-{}",
        crate::id_mint::scratch_token()
    ));
    let _ = std::fs::remove_dir_all(&root);
    root
}

fn binding(subject: &str) -> StorageBinding {
    StorageBinding {
        tenant_id: "configured-tenant".into(),
        issuer: "https://admin.example".into(),
        subject: subject.into(),
    }
}

#[test]
fn local_storage_opens_the_session_store_and_encrypts_records_on_disk() {
    let root = temp_root("local");
    let storage = Storage::at(root.clone());
    let repository = storage.repository().unwrap();
    repository
        .create_session(
            "global",
            &json!({ "id": "sn_1", "title": "confidential-title" }),
            SessionOrigin::Local,
        )
        .unwrap();
    assert!(root.join("local").join("ellmgate.db").is_file());
    assert!(root.join("local").join("meta").join("store.json").is_file());
    let raw = std::fs::read(root.join("local").join("ellmgate.db")).unwrap();
    assert!(!raw.windows(12).any(|window| window == b"confidential"));
    assert_eq!(
        storage.tree_capture_root().unwrap(),
        root.join("tree-capture").join("local")
    );
    drop(repository);
    drop(storage);
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn enterprise_storage_is_locked_until_bound_and_pinned_to_one_identity() {
    let root = temp_root("binding");
    let storage = Storage::enterprise_at(root.clone());
    assert!(storage.requires_identity());
    assert!(matches!(
        storage.repository().err(),
        Some(RepoError::Locked)
    ));
    assert!(storage.tree_capture_root().is_err());
    storage.bind_identity(binding("user-1")).unwrap();
    assert!(storage.ensure_access().is_ok());
    assert!(storage.identity_conflicts(&binding("user-2")).unwrap());
    assert!(!storage.identity_conflicts(&binding("user-1")).unwrap());
    assert!(storage.bind_identity(binding("user-2")).is_err());
    storage.lock_identity().unwrap();
    assert!(storage.ensure_access().is_err());
    storage.bind_identity(binding("user-1")).unwrap();
    assert!(storage.ensure_access().is_ok());
    drop(storage);
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn each_identity_has_its_own_store_and_tree_capture_namespace() {
    let root = temp_root("identities");
    let first = Storage::enterprise_at(root.clone());
    first.bind_identity(binding("user-1")).unwrap();
    first
        .repository()
        .unwrap()
        .create_session("global", &json!({ "id": "sn_first" }), SessionOrigin::Local)
        .unwrap();
    let second = Storage::enterprise_at(root.clone());
    second.bind_identity(binding("user-2")).unwrap();
    assert!(
        second
            .repository()
            .unwrap()
            .session("global", "sn_first")
            .unwrap()
            .is_none()
    );
    let first_capture = first.tree_capture_root().unwrap();
    let second_capture = second.tree_capture_root().unwrap();
    assert_ne!(first_capture, second_capture);
    assert!(first_capture.starts_with(root.join("tree-capture")));
    let namespace = first_capture
        .file_name()
        .unwrap()
        .to_string_lossy()
        .into_owned();
    assert_eq!(namespace.len(), 64);
    assert!(
        root.join("identities")
            .join(&namespace)
            .join("ellmgate.db")
            .is_file()
    );
    drop(first);
    drop(second);
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn community_storage_refuses_an_enterprise_identity() {
    let root = temp_root("community");
    let storage = Storage::at(root.clone());
    assert!(!storage.requires_identity());
    assert!(storage.bind_identity(binding("user-1")).is_err());
    assert!(storage.bound_identity().is_none());
    drop(storage);
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn the_process_storage_of_a_test_build_never_lives_in_the_real_data_folder() {
    let storage = Storage::resolve().expect("test storage");
    assert!(!ellmgate_local_storage::real_data_guard::is_real_user_data(
        storage.root()
    ));
    assert!(storage.root().starts_with(std::env::temp_dir()));
}
