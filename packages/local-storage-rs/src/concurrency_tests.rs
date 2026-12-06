use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Barrier};

use super::{Binding, SecureStore};

struct TempRoot(PathBuf);

impl TempRoot {
    fn new(name: &str) -> Self {
        let mut random = [0u8; 8];
        getrandom::getrandom(&mut random).expect("random");
        let path = std::env::temp_dir().join(format!(
            "ellmgate-local-storage-{name}-{}-{}",
            std::process::id(),
            hex::encode(random)
        ));
        Self(path)
    }
}

impl Drop for TempRoot {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn open(root: &TempRoot) -> anyhow::Result<SecureStore> {
    SecureStore::open_with_key(
        root.0.clone(),
        Binding::local(String::from("test-user"))?,
        [5; 32],
    )
}

#[test]
fn concurrent_writers_creating_the_same_directories_all_succeed() {
    let root = TempRoot::new("concurrent-writers");
    let store = open(&root).expect("store");
    for round in 0..10 {
        let barrier = Arc::new(Barrier::new(8));
        let handles: Vec<_> = (0..8)
            .map(|writer| {
                let store = store.clone();
                let barrier = barrier.clone();
                std::thread::spawn(move || {
                    barrier.wait();
                    let namespace = format!("round-{round}");
                    let key = format!("entry-{writer}");
                    store.write_bytes(&[namespace.as_str(), "nested", key.as_str()], b"value")
                })
            })
            .collect();
        for handle in handles {
            handle
                .join()
                .expect("writer thread")
                .expect("concurrent write");
        }
    }
}

#[test]
fn opening_while_files_are_replaced_succeeds() {
    let root = TempRoot::new("open-during-writes");
    let store = open(&root).expect("store");
    store
        .write_bytes(&["busy", "entry"], b"seed")
        .expect("seed");
    let writer = {
        let store = store.clone();
        std::thread::spawn(move || {
            for _ in 0..100 {
                store
                    .write_bytes(&["busy", "entry"], b"value")
                    .expect("write");
            }
        })
    };
    for _ in 0..25 {
        open(&root).expect("open while another thread writes");
    }
    writer.join().expect("writer thread");
}

#[test]
fn the_exclusive_lock_serialises_operations() {
    let root = TempRoot::new("exclusive-lock");
    let store = open(&root).expect("store");
    let active = Arc::new(AtomicUsize::new(0));
    let peak = Arc::new(AtomicUsize::new(0));
    let handles: Vec<_> = (0..4)
        .map(|_| {
            let store = store.clone();
            let active = active.clone();
            let peak = peak.clone();
            std::thread::spawn(move || {
                store.with_exclusive_lock(|| {
                    let now = active.fetch_add(1, Ordering::SeqCst) + 1;
                    peak.fetch_max(now, Ordering::SeqCst);
                    std::thread::sleep(std::time::Duration::from_millis(15));
                    active.fetch_sub(1, Ordering::SeqCst);
                    Ok(())
                })
            })
        })
        .collect();
    for handle in handles {
        handle
            .join()
            .expect("locking thread")
            .expect("locked operation");
    }
    assert_eq!(peak.load(Ordering::SeqCst), 1);
}

#[test]
fn the_exclusive_lock_returns_the_operation_result() {
    let root = TempRoot::new("exclusive-lock-result");
    let store = open(&root).expect("store");
    assert_eq!(store.with_exclusive_lock(|| Ok(7)).expect("result"), 7);
    assert!(
        store
            .with_exclusive_lock(|| -> anyhow::Result<()> { anyhow::bail!("failed") })
            .is_err()
    );
}

#[cfg(target_os = "windows")]
fn junction(link: &std::path::Path, target: &std::path::Path) {
    let status = std::process::Command::new("cmd")
        .args(["/C", "mklink", "/J"])
        .arg(link)
        .arg(target)
        .stdout(std::process::Stdio::null())
        .status()
        .expect("mklink");
    assert!(status.success());
}

#[cfg(target_os = "windows")]
#[test]
fn a_junction_in_place_of_a_directory_is_refused() {
    let root = TempRoot::new("junction-dir");
    let outside = TempRoot::new("junction-outside");
    std::fs::create_dir_all(&outside.0).expect("outside");
    let store = open(&root).expect("store");
    store.write_bytes(&["kept", "one"], b"value").expect("seed");
    junction(&root.0.join("linked"), &outside.0);
    assert!(store.write_bytes(&["linked", "escape"], b"x").is_err());
    std::fs::remove_dir_all(root.0.join("kept")).expect("remove kept");
    junction(&root.0.join("kept"), &outside.0);
    assert!(store.write_bytes(&["kept", "two"], b"x").is_err());
    assert_eq!(std::fs::read_dir(&outside.0).expect("outside").count(), 0);
}

#[cfg(target_os = "windows")]
#[test]
fn a_junction_root_is_refused() {
    let target = TempRoot::new("junction-root-target");
    let link = TempRoot::new("junction-root");
    std::fs::create_dir_all(&target.0).expect("target");
    junction(&link.0, &target.0);
    assert!(open(&link).is_err());
}

#[cfg(unix)]
#[test]
fn a_symlinked_root_or_swapped_directory_is_refused() {
    use std::os::unix::fs::symlink;

    let target = TempRoot::new("symlink-root-target");
    let link = TempRoot::new("symlink-root");
    std::fs::create_dir_all(&target.0).expect("target");
    symlink(&target.0, &link.0).expect("symlink root");
    assert!(open(&link).is_err());

    let root = TempRoot::new("symlink-swap");
    let outside = TempRoot::new("symlink-swap-outside");
    std::fs::create_dir_all(&outside.0).expect("outside");
    let store = open(&root).expect("store");
    store.write_bytes(&["kept", "one"], b"value").expect("seed");
    std::fs::remove_dir_all(root.0.join("kept")).expect("remove kept");
    symlink(&outside.0, root.0.join("kept")).expect("swap");
    assert!(store.write_bytes(&["kept", "two"], b"x").is_err());
    assert_eq!(std::fs::read_dir(&outside.0).expect("outside").count(), 0);
}

#[test]
fn list_all_returns_every_record_key_and_nothing_else() {
    let root = TempRoot::new("list-all");
    let store = open(&root).expect("store");
    assert!(store.list_all().expect("empty list").is_empty());
    store.write_bytes(&["top"], b"a").expect("top");
    store
        .write_bytes(&["session", "one"], b"b")
        .expect("nested");
    store
        .write_bytes(&["session", "deep", "two"], b"c")
        .expect("deeper");
    let keys = store.list_all().expect("list");
    assert_eq!(
        keys,
        vec![
            vec![
                String::from("session"),
                String::from("deep"),
                String::from("two")
            ],
            vec![String::from("session"), String::from("one")],
            vec![String::from("top")],
        ]
    );
}

#[test]
fn overwriting_a_record_while_it_is_being_read_never_fails() {
    let root = TempRoot::new("overwrite-under-read");
    let store = open(&root).expect("store");
    store
        .write_json(&["session", "record"], &0_u64)
        .expect("seed");
    let threads = 8;
    let rounds = 300;
    let barrier = Arc::new(Barrier::new(threads));
    let failures = Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
    let handles: Vec<_> = (0..threads)
        .map(|index| {
            let store = store.clone();
            let barrier = Arc::clone(&barrier);
            let failures = Arc::clone(&failures);
            std::thread::spawn(move || {
                barrier.wait();
                for round in 0..rounds {
                    let outcome = if index % 2 == 0 {
                        store.write_json(&["session", "record"], &(round as u64))
                    } else {
                        store.read_json::<u64>(&["session", "record"]).map(|_| ())
                    };
                    if let Err(error) = outcome
                        && let Ok(mut seen) = failures.lock()
                    {
                        seen.push(format!("{error:#}"));
                    }
                }
            })
        })
        .collect();
    for handle in handles {
        handle.join().expect("thread");
    }
    let failures = failures.lock().expect("failures").clone();
    assert!(
        failures.is_empty(),
        "{} of {} operations failed, first: {:?}",
        failures.len(),
        threads * rounds,
        failures.first()
    );
}
