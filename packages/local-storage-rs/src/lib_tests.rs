use super::*;
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicUsize, Ordering};

#[derive(Debug, Deserialize, Eq, PartialEq, Serialize)]
struct Record {
    secret: String,
}

fn root(name: &str) -> PathBuf {
    let path = std::env::temp_dir().join(format!(
        "ellmgate-local-storage-{name}-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&path);
    path
}

fn store(name: &str) -> SecureStore {
    SecureStore::open_with_key(
        root(name),
        Binding::local(String::from("test-user")).unwrap(),
        [7; 32],
    )
    .unwrap()
}

#[test]
fn ciphertext_roundtrips_without_plaintext() {
    let store = store("roundtrip");
    let record = Record {
        secret: String::from("highly-sensitive-value"),
    };
    store.write_json(&["session", "one"], &record).unwrap();
    let raw = std::fs::read(store.root.join("session/one.json")).unwrap();
    assert!(
        !raw.windows(record.secret.len())
            .any(|part| part == record.secret.as_bytes())
    );
    assert_eq!(
        store.read_json::<Record>(&["session", "one"]).unwrap(),
        Some(record)
    );
}

#[test]
fn tampering_and_wrong_binding_fail_authentication() {
    let store = store("tamper");
    store
        .write_json(
            &["session", "one"],
            &Record {
                secret: "secret".into(),
            },
        )
        .unwrap();
    let path = store.root.join("session/one.json");
    let original = std::fs::read(&path).unwrap();
    let mut raw = original.clone();
    let last = raw.len() - 1;
    raw[last] ^= 1;
    std::fs::write(&path, raw).unwrap();
    assert!(store.read_json::<Record>(&["session", "one"]).is_err());

    std::fs::write(&path, &original).unwrap();
    assert!(
        store
            .read_json::<Record>(&["session", "one"])
            .unwrap()
            .is_some()
    );

    let other = SecureStore::open_with_key(
        store.root.clone(),
        Binding::local(String::from("other-user")).unwrap(),
        [7; 32],
    )
    .unwrap();
    assert!(other.read_json::<Record>(&["session", "one"]).is_err());
}

#[test]
fn intact_ciphertext_cannot_be_relocated_or_substituted() {
    let store = store("substitution");
    store.write_bytes(&["session", "one"], b"secret").unwrap();
    let raw = std::fs::read(store.root.join("session/one.json")).unwrap();
    std::fs::write(store.root.join("session/two.json"), &raw).unwrap();
    assert!(store.read_bytes(&["session", "two"]).is_err());

    let relocated =
        SecureStore::open_with_key(root("relocated"), store.binding.clone(), [7; 32]).unwrap();
    relocated
        .write_bytes(&["session", "one"], b"placeholder")
        .unwrap();
    std::fs::write(relocated.root.join("session/one.json"), &raw).unwrap();
    assert!(relocated.read_bytes(&["session", "one"]).is_err());
    assert_eq!(
        store.read_bytes(&["session", "one"]).unwrap(),
        Some(b"secret".to_vec())
    );
}

#[test]
fn traversal_is_rejected() {
    let store = store("traversal");
    for name in [
        "file:stream",
        "CON",
        "nul.txt",
        "COM1",
        "LPT9.txt",
        "trailing.",
        "trailing ",
        "line\nbreak",
    ] {
        assert!(store.write_bytes(&[name], b"x").is_err(), "{name:?}");
    }
    assert!(store.write_bytes(&["..", "escape"], b"x").is_err());
    assert!(store.write_bytes(&["nested/escape"], b"x").is_err());
    assert!(store.write_bytes(&["nested\\escape"], b"x").is_err());
}

#[cfg(unix)]
#[test]
fn directories_and_files_are_private_and_symlinks_are_rejected() {
    use std::os::unix::fs::{PermissionsExt, symlink};

    let store = store("permissions");
    store.write_bytes(&["session", "one"], b"secret").unwrap();
    assert_eq!(
        std::fs::metadata(&store.root).unwrap().permissions().mode() & 0o777,
        0o700
    );
    assert_eq!(
        std::fs::metadata(store.root.join("session/one.json"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777,
        0o600
    );
    let outside = root("outside");
    std::fs::create_dir_all(&outside).unwrap();
    symlink(&outside, store.root.join("linked")).unwrap();
    assert!(store.write_bytes(&["linked", "escape"], b"x").is_err());
}

#[test]
fn existing_ciphertext_is_not_opened_when_the_key_source_fails() {
    struct Unavailable;
    impl KeySource for Unavailable {
        fn load_or_create(
            &self,
            _: &str,
            allow_create: bool,
        ) -> Result<zeroize::Zeroizing<[u8; 32]>> {
            assert!(!allow_create);
            bail!("simulated unavailable credential store")
        }
        fn forget(&self, _: &str) -> Result<()> {
            bail!("simulated unavailable credential store")
        }
    }

    let store = store("missing-key");
    store.write_bytes(&["session", "one"], b"secret").unwrap();
    let result = SecureStore::open_with_source(
        store.root.clone(),
        Binding::local(String::from("test-user")).unwrap(),
        Arc::new(Unavailable),
    );
    let error = match result {
        Ok(_) => panic!("expected credential store failure"),
        Err(error) => error,
    };
    assert!(error.to_string().contains("simulated unavailable"));
    assert!(store.root.join("session/one.json").exists());
}

#[test]
fn discard_forgets_the_key_and_removes_the_protected_data() {
    struct Tracking {
        forgotten: std::sync::Mutex<Vec<String>>,
    }
    impl KeySource for Tracking {
        fn load_or_create(&self, _: &str, _: bool) -> Result<zeroize::Zeroizing<[u8; 32]>> {
            Ok(zeroize::Zeroizing::new([3; 32]))
        }
        fn forget(&self, account: &str) -> Result<()> {
            self.forgotten
                .lock()
                .map_err(|_| anyhow!("poisoned"))?
                .push(account.to_string());
            Ok(())
        }
    }

    let source = Arc::new(Tracking {
        forgotten: std::sync::Mutex::new(Vec::new()),
    });
    let store = SecureStore::open_with_source(
        root("discard"),
        Binding::local(String::from("test-user")).unwrap(),
        source.clone(),
    )
    .unwrap();
    store.write_bytes(&["session", "one"], b"secret").unwrap();
    let directory = store.root.clone();
    let account = store.account_id().to_string();
    assert!(!account.is_empty());

    store.discard().unwrap();

    assert_eq!(source.forgotten.lock().unwrap().as_slice(), [account]);
    assert!(!directory.exists());
}

#[test]
fn the_store_records_which_key_account_protects_it() {
    let store = store("account-marker");
    assert_eq!(
        stored_account_id(&store.root).unwrap().as_deref(),
        Some(store.account_id())
    );
    assert!(!has_stored_data(&store.root).unwrap());
    assert!(store.list(&["session"]).unwrap().is_empty());
}

#[test]
fn stored_data_is_reported_only_once_ciphertext_exists() {
    assert!(!has_stored_data(&root("absent")).unwrap());
    let store = store("has-data");
    assert!(!has_stored_data(&store.root).unwrap());
    store.write_bytes(&["session", "one"], b"secret").unwrap();
    assert!(has_stored_data(&store.root).unwrap());
}

#[test]
fn concurrent_open_serializes_key_source_access() {
    struct CountingSource {
        active: AtomicUsize,
        peak: AtomicUsize,
    }
    impl KeySource for CountingSource {
        fn load_or_create(&self, _: &str, _: bool) -> Result<zeroize::Zeroizing<[u8; 32]>> {
            let active = self.active.fetch_add(1, Ordering::SeqCst) + 1;
            self.peak.fetch_max(active, Ordering::SeqCst);
            std::thread::sleep(std::time::Duration::from_millis(20));
            self.active.fetch_sub(1, Ordering::SeqCst);
            Ok(zeroize::Zeroizing::new([9; 32]))
        }
        fn forget(&self, _: &str) -> Result<()> {
            Ok(())
        }
    }

    let source = Arc::new(CountingSource {
        active: AtomicUsize::new(0),
        peak: AtomicUsize::new(0),
    });
    let root = root("concurrent-open");
    let mut threads = Vec::new();
    for _ in 0..4 {
        let source = source.clone();
        let root = root.clone();
        threads.push(std::thread::spawn(move || {
            SecureStore::open_with_source(
                root,
                Binding::local(String::from("test-user")).unwrap(),
                source,
            )
            .unwrap()
        }));
    }
    for thread in threads {
        thread.join().unwrap();
    }
    assert_eq!(source.peak.load(Ordering::SeqCst), 1);
}

#[test]
fn invalid_caller_keys_are_input_errors() {
    let store = store("input-keys");
    let record = Record {
        secret: "value".into(),
    };
    for key in [
        vec!["session", "..", "escape"],
        vec!["session/escape"],
        vec!["CON"],
        vec![""],
    ] {
        let write = store.write_json(&key, &record).unwrap_err();
        assert!(is_input_error(&write), "{key:?}");
        let read = store.read_json::<Record>(&key).unwrap_err();
        assert!(is_input_error(&read), "{key:?}");
        let remove = store.remove(&key).unwrap_err();
        assert!(is_input_error(&remove), "{key:?}");
        let list = store.list(&key).unwrap_err();
        assert!(is_input_error(&list), "{key:?}");
        let recursive = store.list_recursive(&key).unwrap_err();
        assert!(is_input_error(&recursive), "{key:?}");
    }
    assert!(is_input_error(&store.write_json(&[], &record).unwrap_err()));
}

#[test]
fn record_shape_mismatch_is_an_input_error() {
    let store = store("input-shape");
    store.write_json(&["session", "one"], &42_u32).unwrap();
    let error = store.read_json::<Record>(&["session", "one"]).unwrap_err();
    assert!(is_input_error(&error));
}

#[test]
fn authentication_failures_are_not_input_errors() {
    let store = store("input-integrity");
    store
        .write_json(
            &["session", "one"],
            &Record {
                secret: "secret".into(),
            },
        )
        .unwrap();
    let path = store.root.join("session/one.json");
    let mut raw = std::fs::read(&path).unwrap();
    let last = raw.len() - 1;
    raw[last] ^= 1;
    std::fs::write(&path, raw).unwrap();
    let error = store.read_json::<Record>(&["session", "one"]).unwrap_err();
    assert!(!is_input_error(&error));
    std::fs::write(&path, b"garbage").unwrap();
    let error = store.read_json::<Record>(&["session", "one"]).unwrap_err();
    assert!(!is_input_error(&error));
}

#[test]
fn input_errors_survive_added_context() {
    let store = store("input-context");
    let error = store
        .write_json(&[".."], &1_u8)
        .context("outer caller context")
        .unwrap_err();
    assert!(is_input_error(&error));
    assert!(!is_input_error(&anyhow!("unrelated failure")));
}
