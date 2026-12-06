use std::io::Read;

use anyhow::{Context, Result};
use sha2::{Digest, Sha256};

use crate::{SecureStore, open_regular_file};

impl SecureStore {
    pub fn record_version(&self, key: &[&str]) -> Result<Option<[u8; 32]>> {
        let path = self.path(key)?;
        let mut file = match open_regular_file(&path)? {
            Some(file) => file,
            None => return Ok(None),
        };
        let mut envelope = Vec::new();
        file.read_to_end(&mut envelope)
            .context("could not read encrypted local storage data")?;
        Ok(Some(Sha256::digest(&envelope).into()))
    }
}

#[cfg(test)]
mod tests {
    use serde::{Deserialize, Serialize};

    use crate::{Binding, SecureStore};

    #[derive(Debug, Deserialize, Eq, PartialEq, Serialize)]
    struct Record {
        secret: String,
    }

    fn store() -> SecureStore {
        let root = std::env::temp_dir().join(format!(
            "ellmgate-local-storage-record-version-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        SecureStore::open_with_key(
            root,
            Binding::local(String::from("test-user")).unwrap(),
            [7; 32],
        )
        .unwrap()
    }

    #[test]
    fn a_record_version_changes_on_every_write_and_is_shared_across_handles() {
        let store = store();
        assert_eq!(store.record_version(&["anchor", "one"]).unwrap(), None);
        let record = Record {
            secret: String::from("same"),
        };
        store.write_json(&["anchor", "one"], &record).unwrap();
        let first = store.record_version(&["anchor", "one"]).unwrap();
        assert!(first.is_some());
        assert_eq!(store.record_version(&["anchor", "one"]).unwrap(), first);
        let sibling = SecureStore::open_with_key(
            store.root.clone(),
            Binding::local(String::from("test-user")).unwrap(),
            [7; 32],
        )
        .unwrap();
        assert_eq!(sibling.record_version(&["anchor", "one"]).unwrap(), first);
        sibling.write_json(&["anchor", "one"], &record).unwrap();
        let second = store.record_version(&["anchor", "one"]).unwrap();
        assert!(second.is_some());
        assert_ne!(second, first);
        store.remove(&["anchor", "one"]).unwrap();
        assert_eq!(store.record_version(&["anchor", "one"]).unwrap(), None);
        assert!(store.record_version(&["..", "one"]).is_err());
    }
}
