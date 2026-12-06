#![cfg(test)]

use crate::os_key_source::{
    CredentialStore, OsKeySource, decode_key, encode_key, load_or_create_in,
};
use crate::{Binding, SERVICE, SecureStore, stored_account_id};
use anyhow::{Result, bail};
use ellmgate_keychain_helper_client::{HelperDiscovery, KeychainHelper};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};

const NORMAL: &str = "case \"$1\" in\n\
     store) cat > \"$store/$2.$3\" ;;\n\
     load) [ -f \"$store/$2.$3\" ] || exit 4; cat \"$store/$2.$3\" ;;\n\
     delete) rm -f \"$store/$2.$3\" ;;\n\
     *) exit 2 ;;\nesac";

const LOAD_UNREACHABLE: &str = "case \"$1\" in\n\
     load) exit 1 ;;\n\
     *) exit 1 ;;\nesac";

const LOAD_CORRUPT: &str = "case \"$1\" in\n\
     load) printf 'not-an-ellmgate-key'; exit 0 ;;\n\
     *) exit 1 ;;\nesac";

const STORE_REFUSED: &str = "case \"$1\" in\n\
     load) [ -f \"$store/$2.$3\" ] || exit 4; cat \"$store/$2.$3\" ;;\n\
     store) exit 1 ;;\n\
     delete) exit 1 ;;\n\
     *) exit 2 ;;\nesac";

const DELETE_REFUSED: &str = "case \"$1\" in\n\
     delete) exit 1 ;;\n\
     *) exit 1 ;;\nesac";

#[derive(Debug, Deserialize, Eq, PartialEq, Serialize)]
struct Transcript {
    turns: Vec<String>,
}

static HELPER_EXCLUSION: Mutex<()> = Mutex::new(());

fn exclusive() -> std::sync::MutexGuard<'static, ()> {
    HELPER_EXCLUSION
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

struct MockKeychain {
    directory: PathBuf,
    binary: PathBuf,
}

impl MockKeychain {
    fn new(name: &str, behaviour: &str) -> Self {
        let directory = std::env::temp_dir().join(format!(
            "ellmgate-local-storage-keychain-{name}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&directory);
        std::fs::create_dir_all(&directory).expect("mock keychain directory");
        let items = directory.join("items");
        std::fs::create_dir_all(&items).expect("mock keychain items");
        let binary = directory.join("ellmgate-keychain-helper");
        let script = format!(
            "#!/bin/sh\nstore='{}'\nprintf '%s %s %s\\n' \"$1\" \"$2\" \"$3\" >> '{}'\n{behaviour}\n",
            items.display(),
            directory.join("argv.log").display()
        );
        crate::test_executable::install_executable_out_of_process(&binary, &script);
        Self { directory, binary }
    }

    fn helper(&self) -> KeychainHelper {
        HelperDiscovery {
            executable_dir: None,
            install_dir: None,
            env_override: Some(self.binary.clone()),
            managed: false,
            current_uid: unsafe { libc::getuid() },
            trusted_owner_uid: 0,
        }
        .resolve()
        .expect("the mock keychain helper resolves")
    }

    fn item_path(&self, account: &str) -> PathBuf {
        self.directory
            .join("items")
            .join(format!("{SERVICE}.{account}"))
    }

    fn seed(&self, account: &str, secret: &[u8]) {
        std::fs::write(self.item_path(account), secret).expect("seed the mock keychain item");
    }

    fn item(&self, account: &str) -> Option<Vec<u8>> {
        std::fs::read(self.item_path(account)).ok()
    }

    fn invocations(&self) -> Vec<String> {
        std::fs::read_to_string(self.directory.join("argv.log"))
            .unwrap_or_default()
            .lines()
            .map(str::to_string)
            .collect()
    }
}

#[derive(Default)]
struct RecordingStore {
    items: Mutex<HashMap<String, Vec<u8>>>,
    loads: AtomicUsize,
    stores: AtomicUsize,
    deletes: AtomicUsize,
}

impl RecordingStore {
    fn seeded(account: &str, secret: &[u8]) -> Self {
        let store = Self::default();
        store
            .items
            .lock()
            .expect("lock")
            .insert(account.to_string(), secret.to_vec());
        store
    }

    fn touched(&self) -> usize {
        self.loads.load(Ordering::SeqCst)
            + self.stores.load(Ordering::SeqCst)
            + self.deletes.load(Ordering::SeqCst)
    }
}

impl CredentialStore for RecordingStore {
    fn load(&self, account: &str) -> Result<Option<Vec<u8>>> {
        self.loads.fetch_add(1, Ordering::SeqCst);
        Ok(self
            .items
            .lock()
            .map_err(|_| anyhow::anyhow!("poisoned"))?
            .get(account)
            .cloned())
    }

    fn store(&self, account: &str, secret: &[u8]) -> Result<()> {
        self.stores.fetch_add(1, Ordering::SeqCst);
        self.items
            .lock()
            .map_err(|_| anyhow::anyhow!("poisoned"))?
            .insert(account.to_string(), secret.to_vec());
        Ok(())
    }

    fn delete(&self, account: &str) -> Result<()> {
        self.deletes.fetch_add(1, Ordering::SeqCst);
        self.items
            .lock()
            .map_err(|_| anyhow::anyhow!("poisoned"))?
            .remove(account);
        Ok(())
    }
}

struct UnusableStore;

impl CredentialStore for UnusableStore {
    fn load(&self, _: &str) -> Result<Option<Vec<u8>>> {
        bail!("the in-process credential store must not be consulted")
    }
    fn store(&self, _: &str, _: &[u8]) -> Result<()> {
        bail!("the in-process credential store must not be consulted")
    }
    fn delete(&self, _: &str) -> Result<()> {
        bail!("the in-process credential store must not be consulted")
    }
}

fn root(name: &str) -> PathBuf {
    let path = std::env::temp_dir().join(format!(
        "ellmgate-local-storage-helper-{name}-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&path);
    path
}

fn binding() -> Binding {
    Binding::local(String::from("test-user")).expect("binding")
}

fn transcript() -> Transcript {
    Transcript {
        turns: (0..14).map(|index| format!("turn-{index}")).collect(),
    }
}

fn source(helper: Option<KeychainHelper>, fallback: Arc<dyn CredentialStore>) -> Arc<OsKeySource> {
    Arc::new(OsKeySource { helper, fallback })
}

fn expect_error(result: Result<SecureStore>, reason: &str) -> anyhow::Error {
    match result {
        Ok(_) => panic!("{reason}"),
        Err(error) => error,
    }
}

#[test]
fn mock_helpers_written_while_other_threads_spawn_still_run() {
    let workers: Vec<_> = (0..8)
        .map(|worker| {
            std::thread::spawn(move || {
                (0..12)
                    .map(|round| {
                        let keychain = MockKeychain::new(&format!("busy-{worker}-{round}"), NORMAL);
                        keychain.seed("probe", b"seen");
                        let outcome = keychain.helper().load(SERVICE, "probe");
                        let _ = std::fs::remove_dir_all(&keychain.directory);
                        outcome.map_err(|error| error.to_string())
                    })
                    .collect::<Vec<_>>()
            })
        })
        .collect();
    for worker in workers {
        for outcome in worker.join().expect("worker thread") {
            assert_eq!(outcome, Ok(Some(b"seen".to_vec())));
        }
    }
}

#[test]
fn a_hex_keyring_secret_decrypts_existing_data_through_the_helper() {
    let _helper = exclusive();
    let mut key = [0u8; 32];
    for (index, byte) in key.iter_mut().enumerate() {
        *byte = (index as u8).wrapping_mul(7).wrapping_add(13);
    }
    key[31] = 0x0A;

    let directory = root("hex-seeded");
    let existing = SecureStore::open_with_key(directory.clone(), binding(), key)
        .expect("seed the existing store");
    existing
        .write_json(&["session", "history"], &transcript())
        .expect("write existing transcript");
    let account = stored_account_id(&existing.root)
        .expect("account marker")
        .expect("account marker is present");
    drop(existing);

    let keychain = MockKeychain::new("hex-seeded", NORMAL);
    keychain.seed(&account, encode_key(&key).as_bytes());

    let reopened = SecureStore::open_with_source(
        directory,
        binding(),
        source(Some(keychain.helper()), Arc::new(UnusableStore)),
    )
    .expect("reopen through the signed helper");

    assert_eq!(
        reopened
            .read_json::<Transcript>(&["session", "history"])
            .expect("read existing transcript"),
        Some(transcript())
    );
    assert_eq!(
        keychain.item(&account).as_deref(),
        Some(encode_key(&key).as_bytes())
    );
    assert!(
        keychain
            .invocations()
            .iter()
            .any(|line| line == &format!("load {SERVICE} {account}"))
    );
}

#[test]
fn a_key_created_through_the_helper_is_hex_encoded_and_survives_a_reopen() {
    let _helper = exclusive();
    let directory = root("created-hex");
    let keychain = MockKeychain::new("created-hex", NORMAL);

    let created = SecureStore::open_with_source(
        directory.clone(),
        binding(),
        source(Some(keychain.helper()), Arc::new(UnusableStore)),
    )
    .expect("create a key through the signed helper");
    let account = created.account_id().to_string();
    created
        .write_json(&["session", "history"], &transcript())
        .expect("write transcript");
    drop(created);

    let stored = keychain.item(&account).expect("the helper stored the key");
    assert_eq!(stored.len(), 64);
    assert!(
        stored
            .iter()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
    );
    assert!(!stored.contains(&b'\n') && !stored.contains(&b'\r'));

    let reopened = SecureStore::open_with_source(
        directory,
        binding(),
        source(Some(keychain.helper()), Arc::new(UnusableStore)),
    )
    .expect("reopen");
    assert_eq!(
        reopened
            .read_json::<Transcript>(&["session", "history"])
            .expect("read"),
        Some(transcript())
    );
}

#[test]
fn a_hex_key_written_by_the_helper_is_readable_by_the_in_process_store() {
    let _helper = exclusive();
    let directory = root("cross-path");
    let keychain = MockKeychain::new("cross-path", NORMAL);
    let created = SecureStore::open_with_source(
        directory.clone(),
        binding(),
        source(Some(keychain.helper()), Arc::new(UnusableStore)),
    )
    .expect("create a key through the signed helper");
    let account = created.account_id().to_string();
    created
        .write_json(&["session", "history"], &transcript())
        .expect("write transcript");
    drop(created);

    let hex = keychain.item(&account).expect("stored key");
    let fallback = Arc::new(RecordingStore::seeded(&account, &hex));
    let reopened =
        SecureStore::open_with_source(directory, binding(), source(None, fallback.clone()))
            .expect("reopen without a helper");
    assert_eq!(
        reopened
            .read_json::<Transcript>(&["session", "history"])
            .expect("read"),
        Some(transcript())
    );
    assert_eq!(fallback.stores.load(Ordering::SeqCst), 0);
}

#[test]
fn a_corrupt_helper_response_fails_closed_without_consulting_the_fallback() {
    let _helper = exclusive();
    let directory = root("corrupt");
    let keychain = MockKeychain::new("corrupt", LOAD_CORRUPT);
    let fallback = Arc::new(RecordingStore::default());
    let error = expect_error(
        SecureStore::open_with_source(
            directory,
            binding(),
            source(Some(keychain.helper()), fallback.clone()),
        ),
        "a corrupt helper response must fail closed",
    );
    assert!(error.to_string().contains("invalid Ellmgate storage key"));
    assert_eq!(
        crate::unreadable::unreadable_reason(&error),
        Some(crate::unreadable::UnreadableReason::KeyMalformed)
    );
    assert_eq!(fallback.touched(), 0);
}

#[test]
fn a_helper_that_cannot_reach_the_keychain_falls_back_to_the_in_process_store() {
    let _helper = exclusive();
    let mut key = [0u8; 32];
    key[0] = 0x5a;
    let directory = root("unreachable");
    let seeded = SecureStore::open_with_key(directory.clone(), binding(), key).expect("seed");
    seeded
        .write_json(&["session", "history"], &transcript())
        .expect("write");
    let account = seeded.account_id().to_string();
    drop(seeded);

    let keychain = MockKeychain::new("unreachable", LOAD_UNREACHABLE);
    let fallback = Arc::new(RecordingStore::seeded(
        &account,
        encode_key(&key).as_bytes(),
    ));
    let reopened = SecureStore::open_with_source(
        directory,
        binding(),
        source(Some(keychain.helper()), fallback.clone()),
    )
    .expect("the fallback keeps the user's history readable");
    assert_eq!(
        reopened
            .read_json::<Transcript>(&["session", "history"])
            .expect("read"),
        Some(transcript())
    );
    assert_eq!(fallback.loads.load(Ordering::SeqCst), 1);
    assert_eq!(fallback.stores.load(Ordering::SeqCst), 0);
}

#[test]
fn a_refused_helper_store_fails_closed_after_the_secret_was_sent() {
    let _helper = exclusive();
    let directory = root("store-refused");
    let keychain = MockKeychain::new("store-refused", STORE_REFUSED);
    let fallback = Arc::new(RecordingStore::default());
    let error = expect_error(
        SecureStore::open_with_source(
            directory,
            binding(),
            source(Some(keychain.helper()), fallback.clone()),
        ),
        "a refused store must not silently fall back",
    );
    assert!(error.to_string().contains("could not save"));
    assert_eq!(fallback.touched(), 0);
}

#[test]
fn a_missing_key_is_never_recreated_over_existing_ciphertext() {
    let _helper = exclusive();
    let directory = root("no-recreate");
    let seeded = SecureStore::open_with_key(directory.clone(), binding(), [3; 32]).expect("seed");
    seeded
        .write_json(&["session", "history"], &transcript())
        .expect("write");
    let account = seeded.account_id().to_string();
    drop(seeded);

    let keychain = MockKeychain::new("no-recreate", NORMAL);
    let fallback = Arc::new(RecordingStore::default());
    let error = expect_error(
        SecureStore::open_with_source(
            directory,
            binding(),
            source(Some(keychain.helper()), fallback.clone()),
        ),
        "an absent key over existing ciphertext must fail",
    );
    assert!(
        error
            .to_string()
            .contains("missing from the operating-system")
    );
    assert_eq!(
        crate::unreadable::unreadable_reason(&error),
        Some(crate::unreadable::UnreadableReason::KeyMissing)
    );
    assert!(keychain.item(&account).is_none());
    assert_eq!(fallback.touched(), 0);
}

#[test]
fn without_a_helper_the_in_process_store_still_creates_and_forgets_the_key() {
    use crate::KeySource;

    let directory = root("no-helper");
    let fallback = Arc::new(RecordingStore::default());
    let store = SecureStore::open_with_source(directory, binding(), source(None, fallback.clone()))
        .expect("open without a helper");
    let account = store.account_id().to_string();
    assert_eq!(fallback.stores.load(Ordering::SeqCst), 1);
    let written = fallback
        .items
        .lock()
        .expect("lock")
        .get(&account)
        .cloned()
        .expect("the in-process store holds the new key");
    assert_eq!(written.len(), 64);
    assert!(decode_key(written).is_ok());

    source(None, fallback.clone())
        .forget(&account)
        .expect("forget");
    assert_eq!(fallback.deletes.load(Ordering::SeqCst), 1);
}

#[test]
fn forgetting_a_key_prefers_the_helper_and_falls_back_when_it_refuses() {
    use crate::KeySource;

    let _helper = exclusive();

    let account = "a".repeat(64);
    let secret = encode_key(&[4u8; 32]);
    let keychain = MockKeychain::new("forget", NORMAL);
    keychain.seed(&account, secret.as_bytes());
    let fallback = Arc::new(RecordingStore::seeded(&account, secret.as_bytes()));
    source(Some(keychain.helper()), fallback.clone())
        .forget(&account)
        .expect("forget through the helper");
    assert!(keychain.item(&account).is_none());
    assert_eq!(fallback.deletes.load(Ordering::SeqCst), 0);

    let refusing = MockKeychain::new("forget-refused", DELETE_REFUSED);
    source(Some(refusing.helper()), fallback.clone())
        .forget(&account)
        .expect("forget through the fallback");
    assert_eq!(fallback.deletes.load(Ordering::SeqCst), 1);
}

#[test]
fn the_helper_addresses_the_established_service_and_account_names() {
    let _helper = exclusive();
    assert_eq!(SERVICE, "com.ellmgate.local-storage");

    let directory = root("addressing");
    let keychain = MockKeychain::new("addressing", NORMAL);
    let store = SecureStore::open_with_source(
        directory.clone(),
        binding(),
        source(Some(keychain.helper()), Arc::new(UnusableStore)),
    )
    .expect("open");
    let account = store.account_id().to_string();
    assert_eq!(account.len(), 64);
    assert!(account.chars().all(|value| value.is_ascii_hexdigit()));
    assert_eq!(
        stored_account_id(&directory).expect("marker"),
        Some(account.clone())
    );
    assert_eq!(
        keychain.invocations(),
        vec![
            format!("load {SERVICE} {account}"),
            format!("store {SERVICE} {account}"),
            format!("load {SERVICE} {account}"),
        ]
    );
}

#[test]
fn a_hex_secret_decodes_to_its_key() {
    let mut key = [0u8; 32];
    for (index, byte) in key.iter_mut().enumerate() {
        *byte = (index as u8).wrapping_mul(11).wrapping_add(5);
    }
    key[31] = 0x0D;

    assert_eq!(
        *decode_key(encode_key(&key).as_bytes().to_vec()).expect("hex"),
        key
    );
    assert_eq!(
        *decode_key(
            format!(
                "{}
",
                encode_key(&key).as_str()
            )
            .into_bytes()
        )
        .expect("trimmed hex"),
        key
    );
    assert_eq!(*decode_key(key.to_vec()).expect("legacy raw key"), key);
}

#[test]
fn an_encoded_key_is_sixty_four_lowercase_hex_characters_without_line_breaks() {
    let encoded = encode_key(&[0xab; 32]);
    assert_eq!(encoded.len(), 64);
    assert_eq!(*encoded, "ab".repeat(32));
    assert!(!encoded.contains('\n') && !encoded.contains('\r'));
}

#[test]
fn anything_that_is_not_an_ellmgate_key_is_rejected() {
    for invalid in [
        vec![0u8; 31],
        vec![0u8; 33],
        Vec::new(),
        b"not-hex-at-all".to_vec(),
        "zz".repeat(32).into_bytes(),
        "ab".repeat(31).into_bytes(),
        vec![0xff, 0xfe, 0xfd],
    ] {
        assert!(
            decode_key(invalid.clone()).is_err(),
            "{invalid:?} must be rejected"
        );
    }
}

#[test]
fn the_in_process_store_writes_the_hex_format() {
    let store = RecordingStore::default();
    let key = load_or_create_in(&store, "account", true).expect("create");
    let written = store
        .items
        .lock()
        .expect("lock")
        .get("account")
        .cloned()
        .expect("stored");
    assert_eq!(written, encode_key(&key).as_bytes().to_vec());
}
