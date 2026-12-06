use std::cell::RefCell;
use std::collections::HashMap;
use std::path::PathBuf;

use ellmgate_local_storage::{Binding, SecureStore};

#[derive(Default)]
struct ThreadStores {
    stores: HashMap<&'static str, (SecureStore, PathBuf)>,
}

impl Drop for ThreadStores {
    fn drop(&mut self) {
        for (_, root) in self.stores.values() {
            let _ = std::fs::remove_dir_all(root);
        }
    }
}

thread_local! {
    static STORES: RefCell<ThreadStores> = RefCell::new(ThreadStores::default());
}

fn unique_root(label: &str) -> anyhow::Result<PathBuf> {
    let mut random = [0u8; 8];
    getrandom::getrandom(&mut random)?;
    Ok(std::env::temp_dir().join(format!(
        "ellmgate-test-{label}-{}-{}",
        std::process::id(),
        hex::encode(random)
    )))
}

pub(crate) fn process_root(label: &str) -> PathBuf {
    std::env::temp_dir().join(format!("ellmgate-test-{label}-{}", std::process::id()))
}

pub(crate) fn thread_store(
    label: &'static str,
    binding: &str,
    key: [u8; 32],
) -> anyhow::Result<SecureStore> {
    STORES.with(|stores| {
        if let Some((store, _)) = stores.borrow().stores.get(label) {
            return Ok(store.clone());
        }
        let root = unique_root(label)?;
        let store =
            SecureStore::open_with_key(root.clone(), Binding::local(binding.to_string())?, key)?;
        stores
            .borrow_mut()
            .stores
            .insert(label, (store.clone(), root));
        Ok(store)
    })
}
