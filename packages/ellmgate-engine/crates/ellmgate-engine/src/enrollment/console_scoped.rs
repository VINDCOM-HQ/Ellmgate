use ellmgate_local_storage::SecureStore;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::console::AdminConsole;

#[derive(Clone, Copy, Debug)]
pub(crate) struct Namespaces {
    pub(crate) current: &'static str,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Slot<T> {
    value: Option<T>,
}

pub(crate) fn console_key(console: &AdminConsole) -> String {
    hex::encode(Sha256::digest(console.url().as_bytes()))
}

pub(crate) fn read_console_scoped_unlocked<T: DeserializeOwned + Serialize>(
    store: &SecureStore,
    namespaces: Namespaces,
    console: &AdminConsole,
    valid: impl Fn(&T) -> bool,
) -> anyhow::Result<Option<T>> {
    let current = store.read_json::<Slot<T>>(&[namespaces.current, &console_key(console)])?;
    match current {
        None | Some(Slot { value: None }) => Ok(None),
        Some(Slot { value: Some(value) }) if valid(&value) => Ok(Some(value)),
        Some(Slot { value: Some(_) }) => {
            anyhow::bail!("a stored console-scoped entry is malformed")
        }
    }
}

pub(crate) fn read_console_scoped<T: DeserializeOwned + Serialize>(
    store: &SecureStore,
    namespaces: Namespaces,
    console: &AdminConsole,
    valid: impl Fn(&T) -> bool,
) -> anyhow::Result<Option<T>> {
    store.with_exclusive_lock(|| read_console_scoped_unlocked(store, namespaces, console, valid))
}

pub(crate) fn write_console_scoped_unlocked<T: Serialize>(
    store: &SecureStore,
    namespaces: Namespaces,
    console: &AdminConsole,
    value: &T,
) -> anyhow::Result<()> {
    let slot = Slot { value: Some(value) };
    store.write_json(&[namespaces.current, &console_key(console)], &slot)
}

pub(crate) fn write_console_scoped<T: Serialize>(
    store: &SecureStore,
    namespaces: Namespaces,
    console: &AdminConsole,
    value: &T,
) -> anyhow::Result<()> {
    store.with_exclusive_lock(|| write_console_scoped_unlocked(store, namespaces, console, value))
}

pub(crate) fn forget_console_scoped_unlocked(
    store: &SecureStore,
    namespaces: Namespaces,
    console: &AdminConsole,
) -> anyhow::Result<()> {
    let tombstone: Slot<()> = Slot { value: None };
    store.write_json(&[namespaces.current, &console_key(console)], &tombstone)
}

pub(crate) fn forget_console_scoped(
    store: &SecureStore,
    namespaces: Namespaces,
    console: &AdminConsole,
) -> anyhow::Result<()> {
    store.with_exclusive_lock(|| forget_console_scoped_unlocked(store, namespaces, console))
}

#[cfg(test)]
mod tests {
    use super::*;
    use ellmgate_local_storage::Binding;

    const NAMESPACES: Namespaces = Namespaces {
        current: "entry-v2",
    };

    struct TempStore {
        store: SecureStore,
        root: std::path::PathBuf,
    }

    impl TempStore {
        fn new(label: &str) -> Self {
            let mut random = [0u8; 8];
            getrandom::getrandom(&mut random).expect("random");
            let root = std::env::temp_dir().join(format!(
                "ellmgate-console-scoped-{label}-{}-{}",
                std::process::id(),
                hex::encode(random)
            ));
            let binding = Binding::local(String::from("console-scoped-test")).expect("binding");
            let store =
                SecureStore::open_with_key(root.clone(), binding, [0x5a; 32]).expect("store");
            Self { store, root }
        }
    }

    impl Drop for TempStore {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    fn console(raw: &str) -> AdminConsole {
        AdminConsole::parse(raw).expect("console")
    }

    fn any_value(_: &String) -> bool {
        true
    }

    fn read(store: &SecureStore, console: &AdminConsole) -> anyhow::Result<Option<String>> {
        read_console_scoped(store, NAMESPACES, console, any_value)
    }

    fn sha256_hex(value: &str) -> String {
        hex::encode(Sha256::digest(value.as_bytes()))
    }

    #[test]
    fn keys_derive_only_from_the_canonical_url() {
        let upper = console("HTTPS://Console.Example.com:443/");
        let plain = console("https://console.example.com");
        assert_eq!(console_key(&upper), console_key(&plain));
        assert_ne!(
            console_key(&console("https://console.example.com/Tenant")),
            console_key(&console("https://console.example.com/tenant"))
        );
    }

    #[test]
    fn an_entry_planted_under_an_earlier_spelling_key_is_never_read() {
        let temp = TempStore::new("planted-spelling");
        let upper = console("https://Console.Example.com:443/");
        let planted_key = sha256_hex("https://Console.Example.com:443");
        assert_ne!(planted_key, console_key(&upper));
        temp.store
            .write_json(&["entry", &planted_key], &String::from("planted"))
            .expect("plant");
        temp.store
            .write_json(
                &[NAMESPACES.current, &planted_key],
                &Slot {
                    value: Some(String::from("planted")),
                },
            )
            .expect("plant current namespace");
        assert_eq!(read(&temp.store, &upper).expect("read"), None);
        assert_eq!(
            temp.store
                .read_json::<String>(&["entry", &planted_key])
                .expect("planted"),
            Some(String::from("planted"))
        );
    }

    #[test]
    fn a_saved_entry_is_read_back_under_any_spelling_and_forgotten() {
        let temp = TempStore::new("round-trip");
        let upper = console("https://Console.Example.com:443");
        let plain = console("https://console.example.com/");
        write_console_scoped(&temp.store, NAMESPACES, &upper, &String::from("live"))
            .expect("write");
        assert_eq!(
            read(&temp.store, &plain).expect("read"),
            Some("live".into())
        );
        forget_console_scoped(&temp.store, NAMESPACES, &plain).expect("forget");
        assert_eq!(read(&temp.store, &upper).expect("read"), None);
        write_console_scoped(&temp.store, NAMESPACES, &plain, &String::from("new")).expect("write");
        assert_eq!(read(&temp.store, &upper).expect("read"), Some("new".into()));
    }

    #[test]
    fn a_malformed_entry_fails_closed() {
        let temp = TempStore::new("malformed-current");
        let upper = console("https://Console.Example.com:443");
        write_console_scoped(&temp.store, NAMESPACES, &upper, &String::new()).expect("write");
        let result = read_console_scoped(&temp.store, NAMESPACES, &upper, |value: &String| {
            !value.is_empty()
        });
        assert!(result.is_err());
    }

    #[test]
    fn an_unreadable_entry_fails_closed() {
        let temp = TempStore::new("unreadable-current");
        let upper = console("https://Console.Example.com:443");
        write_console_scoped(&temp.store, NAMESPACES, &upper, &String::from("live"))
            .expect("write");
        let path = temp
            .root
            .join(NAMESPACES.current)
            .join(format!("{}.json", console_key(&upper)));
        let mut raw = std::fs::read(&path).expect("ciphertext");
        let last = raw.len() - 1;
        raw[last] ^= 1;
        std::fs::write(&path, raw).expect("tamper");
        assert!(read(&temp.store, &upper).is_err());
    }

    fn assert_waits_for_the_lock(
        temp: &TempStore,
        operation: impl FnOnce(SecureStore) -> anyhow::Result<()> + Send + 'static,
    ) {
        let (sender, receiver) = std::sync::mpsc::channel();
        temp.store
            .with_exclusive_lock(|| {
                let store = temp.store.clone();
                std::thread::spawn(move || {
                    let _ = sender.send(operation(store));
                });
                assert!(
                    receiver
                        .recv_timeout(std::time::Duration::from_millis(300))
                        .is_err(),
                    "the operation finished while the store lock was held"
                );
                Ok(())
            })
            .expect("lock");
        receiver
            .recv_timeout(std::time::Duration::from_secs(10))
            .expect("the operation finishes once the lock is released")
            .expect("operation");
    }

    #[test]
    fn reads_writes_and_forgets_wait_for_the_store_lock() {
        let temp = TempStore::new("lock-held");
        let upper = console("https://Console.Example.com:443");
        write_console_scoped(&temp.store, NAMESPACES, &upper, &String::from("pinned"))
            .expect("seed");
        let target = upper.clone();
        assert_waits_for_the_lock(&temp, move |store| {
            anyhow::ensure!(read(&store, &target)? == Some(String::from("pinned")));
            Ok(())
        });
        let target = upper.clone();
        assert_waits_for_the_lock(&temp, move |store| {
            write_console_scoped(&store, NAMESPACES, &target, &String::from("new"))
        });
        assert_waits_for_the_lock(&temp, move |store| {
            forget_console_scoped(&store, NAMESPACES, &upper)
        });
    }
}
