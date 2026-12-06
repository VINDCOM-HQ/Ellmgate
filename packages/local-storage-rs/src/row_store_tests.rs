use crate::{Binding, SecureStore};

fn store(name: &str, user: &str, key: [u8; 32]) -> (SecureStore, std::path::PathBuf) {
    let root = std::env::temp_dir().join(format!(
        "ellmgate-local-storage-row-{name}-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&root);
    let opened =
        SecureStore::open_with_key(root.clone(), Binding::local(user.to_owned()).unwrap(), key)
            .unwrap();
    (opened, root)
}

#[test]
fn the_row_store_key_is_derived_and_never_the_raw_store_key() {
    let (opened, root) = store("derived", "user-a", [7; 32]);
    let material = opened.row_store_material().unwrap();
    assert_ne!(*material.key, [7; 32]);
    assert_eq!(*material.key, *opened.row_store_material().unwrap().key);
    assert_eq!(material.root_id, opened.root_id);
    assert_eq!(material.binding, opened.binding.stable_bytes().unwrap());
    assert_eq!(opened.root(), root.canonicalize().unwrap());
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn different_keys_bindings_or_roots_give_different_row_store_keys() {
    let (first, first_root) = store("first", "user-a", [7; 32]);
    let (other_key, other_key_root) = store("other-key", "user-a", [8; 32]);
    let (other_user, other_user_root) = store("other-user", "user-b", [7; 32]);
    let base = first.row_store_material().unwrap();
    assert_ne!(*base.key, *other_key.row_store_material().unwrap().key);
    let moved = other_user.row_store_material().unwrap();
    assert_ne!(*base.key, *moved.key);
    assert_ne!(base.binding, moved.binding);
    for root in [first_root, other_key_root, other_user_root] {
        let _ = std::fs::remove_dir_all(root);
    }
}

#[test]
fn the_derivation_is_hkdf_sha256_with_the_root_id_as_salt() {
    let (opened, root) = store("hkdf", "user-a", [9; 32]);
    let expected = hkdf::Hkdf::<sha2::Sha256>::new(Some(&opened.root_id), &[9; 32]);
    let mut okm = [0u8; 32];
    expected.expand(b"ellmgate.store1.key", &mut okm).unwrap();
    assert_eq!(*opened.row_store_material().unwrap().key, okm);
    let _ = std::fs::remove_dir_all(root);
}
