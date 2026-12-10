use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use ellmgate_safe_remove::ScratchDir;

use super::*;

const TREE: &str = "0123456789abcdef0123456789abcdef01234567";
const WATCHDOG: Duration = Duration::from_secs(10);
const PROMPT: Duration = Duration::from_secs(2);

fn store() -> PathBuf {
    PathBuf::from(format!(
        "snapshot-queue-store-{}",
        crate::id_mint::scratch_token()
    ))
}

#[tokio::test]
async fn background_warm_up_happens_once_and_does_not_block() {
    let store = store();
    let calls = Arc::new(AtomicUsize::new(0));
    let (release, held) = mpsc::channel::<()>();

    let started = Instant::now();
    let first = {
        let calls = Arc::clone(&calls);
        warm_store(store.clone(), move || {
            calls.fetch_add(1, Ordering::SeqCst);
            let _ = held.recv_timeout(WATCHDOG);
            Some(TREE.to_string())
        })
    };
    let waited = started.elapsed();
    assert!(waited < PROMPT, "starting the warm-up waited {waited:?}");
    let Some(first) = first else {
        panic!("the first warm-up of a store is queued");
    };
    assert_eq!(first.settled(), None);

    let second = {
        let calls = Arc::clone(&calls);
        warm_store(store.clone(), move || {
            calls.fetch_add(1, Ordering::SeqCst);
            None
        })
    };
    assert!(second.is_none(), "a store is warmed once");

    release.send(()).unwrap_or_else(|error| panic!("{error}"));
    assert_eq!(first.outcome().await, Some(TREE.to_string()));
    settle(&store).await;
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn a_store_that_a_step_already_captured_is_not_warmed_again() {
    let store = store();
    assert!(note_captured(&store));
    assert!(warm_store(store, || Some(TREE.to_string())).is_none());
}

#[tokio::test]
async fn work_on_one_store_runs_one_at_a_time_in_the_order_it_was_queued() {
    let store = store();
    let running = Arc::new(AtomicUsize::new(0));
    let most = Arc::new(AtomicUsize::new(0));
    let order = Arc::new(Mutex::new(Vec::new()));
    let tickets: Vec<Ticket<usize>> = (0..4)
        .map(|index| {
            let running = Arc::clone(&running);
            let most = Arc::clone(&most);
            let order = Arc::clone(&order);
            enqueue(store.clone(), move || {
                let now = running.fetch_add(1, Ordering::SeqCst) + 1;
                most.fetch_max(now, Ordering::SeqCst);
                std::thread::sleep(Duration::from_millis(30));
                order
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .push(index);
                running.fetch_sub(1, Ordering::SeqCst);
                index
            })
        })
        .collect();
    for (index, ticket) in tickets.iter().enumerate() {
        assert_eq!(ticket.outcome().await, index);
    }
    assert_eq!(most.load(Ordering::SeqCst), 1);
    assert_eq!(
        *order.lock().unwrap_or_else(PoisonError::into_inner),
        vec![0, 1, 2, 3]
    );
}

#[tokio::test]
async fn stores_do_not_wait_for_each_other() {
    let (release, held) = mpsc::channel::<()>();
    let slow = enqueue(store(), move || {
        let _ = held.recv_timeout(WATCHDOG);
    });
    let quick = enqueue(store(), || 7_usize);
    assert_eq!(
        tokio::time::timeout(PROMPT, quick.outcome())
            .await
            .expect("another store's capture did not wait"),
        7
    );
    assert_eq!(slow.settled(), None);
    release.send(()).unwrap_or_else(|error| panic!("{error}"));
    slow.outcome().await;
}

#[tokio::test]
async fn settle_waits_for_everything_queued_on_the_store() {
    let store = store();
    let (release, held) = mpsc::channel::<()>();
    let pending = enqueue(store.clone(), move || {
        let _ = held.recv_timeout(WATCHDOG);
        true
    });
    assert!(
        tokio::time::timeout(Duration::from_millis(150), settle(&store))
            .await
            .is_err(),
        "settle returned while work was queued"
    );
    release.send(()).unwrap_or_else(|error| panic!("{error}"));
    tokio::time::timeout(WATCHDOG, settle(&store))
        .await
        .expect("settle returned once the work finished");
    assert_eq!(pending.settled(), Some(true));
    tokio::time::timeout(PROMPT, settle(&store))
        .await
        .expect("an idle store settles at once");
}

#[tokio::test]
async fn work_that_panics_settles_with_the_default_and_does_not_stall_the_store() {
    let store = store();
    let broken: Ticket<Option<String>> = enqueue(store.clone(), || {
        panic!("the capture failed");
    });
    let next = enqueue(store.clone(), || Some(TREE.to_string()));
    assert_eq!(broken.outcome().await, None);
    assert_eq!(next.outcome().await, Some(TREE.to_string()));
}

#[tokio::test]
async fn warming_a_workspace_returns_at_once_and_fills_its_store_in_the_background() {
    let project =
        ScratchDir::new("ellmgate-snapshot-warm-project").unwrap_or_else(|error| panic!("{error}"));
    let data =
        ScratchDir::new("ellmgate-snapshot-warm-data").unwrap_or_else(|error| panic!("{error}"));
    std::fs::write(project.path().join("a.txt"), "content")
        .unwrap_or_else(|error| panic!("{error}"));
    let directory = dunce::simplified(project.path())
        .to_string_lossy()
        .replace('\\', "/");
    let state = AppState {
        client: reqwest::Client::new(),
        storage: crate::storage::Storage::at(data.path().join("storage")),
    };
    let root = crate::tree_capture::root_for(&state.storage)
        .unwrap_or_else(|| panic!("the test store has a capture root"));
    let store = crate::tree_capture::store_key(&root, &directory);

    let deadline = Instant::now() + WATCHDOG;
    while !store.join("index").is_file() {
        assert!(Instant::now() < deadline, "the warm-up never captured");
        let started = Instant::now();
        warm(&state, &directory);
        assert!(started.elapsed() < PROMPT, "warm blocked its caller");
        settle_directory(&state, &directory).await;
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(!note_captured(&store), "the warmed store is remembered");
}

fn store_locks_under(root: &Path) -> usize {
    let Ok(entries) = std::fs::read_dir(root) else {
        return 0;
    };
    entries
        .flatten()
        .map(|entry| {
            let path = entry.path();
            if path.is_dir() {
                store_locks_under(&path)
            } else {
                usize::from(entry.file_name() == ellmgate_engine_store::lock::STORE_LOCK_FILE)
            }
        })
        .sum()
}

#[tokio::test]
async fn a_bot_engine_never_warms_a_snapshot_store_beside_its_session_store() {
    let project =
        ScratchDir::new("ellmgate-snapshot-bot-project").unwrap_or_else(|error| panic!("{error}"));
    let data =
        ScratchDir::new("ellmgate-snapshot-bot-data").unwrap_or_else(|error| panic!("{error}"));
    std::fs::write(project.path().join("a.txt"), "content")
        .unwrap_or_else(|error| panic!("{error}"));
    let directory = dunce::simplified(project.path())
        .to_string_lossy()
        .replace('\\', "/");
    let state = AppState {
        client: reqwest::Client::new(),
        storage: crate::storage::Storage::at(data.path().join("storage")),
    };
    let root = crate::tree_capture::root_for(&state.storage)
        .unwrap_or_else(|| panic!("the test store has a capture root"));
    let store = crate::tree_capture::store_key(&root, &directory);
    let before = store_locks_under(data.path());

    for mode in [BotMode::Worker, BotMode::Supervisor] {
        warm_in(mode, &state, &directory);
        settle_directory(&state, &directory).await;
    }
    tokio::time::sleep(Duration::from_millis(200)).await;
    settle_directory(&state, &directory).await;
    assert!(!store.exists(), "a bot engine created a snapshot store");
    assert_eq!(
        store_locks_under(data.path()),
        before,
        "a bot engine added a store lock beside its session store"
    );

    let deadline = Instant::now() + WATCHDOG;
    while !store.join("index").is_file() {
        assert!(
            Instant::now() < deadline,
            "the interactive warm-up never captured"
        );
        warm_in(BotMode::Off, &state, &directory);
        settle_directory(&state, &directory).await;
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!(store_locks_under(data.path()), before + 1);
}
