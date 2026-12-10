use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{LazyLock, Mutex, MutexGuard, PoisonError};

use tokio::sync::watch;

use crate::AppState;
use crate::bot_mode::BotMode;

const MAX_CONCURRENT_WARM_UPS: usize = 2;
const REMEMBERED_DIRECTORIES: usize = 1_024;

static TAILS: LazyLock<Mutex<HashMap<PathBuf, watch::Receiver<bool>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
static CAPTURED: LazyLock<Mutex<HashSet<PathBuf>>> = LazyLock::new(|| Mutex::new(HashSet::new()));
static WARM_REQUESTED: LazyLock<Mutex<HashSet<String>>> =
    LazyLock::new(|| Mutex::new(HashSet::new()));
static WARMING: AtomicUsize = AtomicUsize::new(0);

fn locked<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

pub(crate) struct Ticket<T> {
    result: watch::Receiver<Option<T>>,
}

impl<T> Clone for Ticket<T> {
    fn clone(&self) -> Self {
        Self {
            result: self.result.clone(),
        }
    }
}

impl<T: Clone + Default> Ticket<T> {
    pub(crate) fn settled_with(value: T) -> Self {
        let (_, result) = watch::channel(Some(value));
        Self { result }
    }

    pub(crate) fn settled(&self) -> Option<T> {
        self.result.borrow().clone()
    }

    pub(crate) async fn outcome(&self) -> T {
        let mut result = self.result.clone();
        let waited = result
            .wait_for(Option::is_some)
            .await
            .map(|value| value.clone());
        match waited {
            Ok(Some(value)) => value,
            _ => T::default(),
        }
    }
}

async fn finished(mut done: watch::Receiver<bool>) {
    let _ = done.wait_for(|done| *done).await;
}

fn release(store: &Path, done: &watch::Receiver<bool>) {
    let mut tails = locked(&TAILS);
    if tails.get(store).is_some_and(|tail| tail.same_channel(done)) {
        tails.remove(store);
    }
}

pub(crate) fn enqueue<T, F>(store: PathBuf, work: F) -> Ticket<T>
where
    T: Clone + Default + Send + Sync + 'static,
    F: FnOnce() -> T + Send + 'static,
{
    let Ok(runtime) = tokio::runtime::Handle::try_current() else {
        return Ticket::settled_with(work());
    };
    let (result_tx, result) = watch::channel(None);
    let (done_tx, done) = watch::channel(false);
    let previous = locked(&TAILS).insert(store.clone(), done.clone());
    runtime.spawn(async move {
        if let Some(previous) = previous {
            finished(previous).await;
        }
        let outcome = crate::blocking::spawn_blocking(work)
            .await
            .unwrap_or_default();
        result_tx.send_replace(Some(outcome));
        done_tx.send_replace(true);
        release(&store, &done);
    });
    Ticket { result }
}

pub(crate) fn idle(store: &Path) -> bool {
    !locked(&TAILS).contains_key(store)
}

pub(crate) async fn settle(store: &Path) {
    let tail = locked(&TAILS).get(store).cloned();
    if let Some(tail) = tail {
        finished(tail).await;
    }
}

pub(crate) async fn settle_directory(state: &AppState, directory: &str) {
    let Some(root) = crate::tree_capture::root_for(&state.storage) else {
        return;
    };
    let directory = directory.to_string();
    let store =
        crate::blocking::spawn_blocking(move || crate::tree_capture::store_key(&root, &directory))
            .await;
    if let Ok(store) = store {
        settle(&store).await;
    }
}

pub(crate) fn note_captured(store: &Path) -> bool {
    locked(&CAPTURED).insert(store.to_path_buf())
}

struct WarmSlot;

impl WarmSlot {
    fn take() -> Option<Self> {
        WARMING
            .fetch_update(Ordering::AcqRel, Ordering::Acquire, |running| {
                (running < MAX_CONCURRENT_WARM_UPS).then_some(running + 1)
            })
            .ok()
            .map(|_| Self)
    }
}

impl Drop for WarmSlot {
    fn drop(&mut self) {
        WARMING.fetch_sub(1, Ordering::AcqRel);
    }
}

fn first_request(directory: &str) -> bool {
    let mut requested = locked(&WARM_REQUESTED);
    if requested.contains(directory) {
        return false;
    }
    if requested.len() >= REMEMBERED_DIRECTORIES {
        requested.clear();
    }
    requested.insert(directory.to_string())
}

fn forget_request(directory: &str) {
    locked(&WARM_REQUESTED).remove(directory);
}

pub(crate) fn warm_store<F>(store: PathBuf, capture: F) -> Option<Ticket<Option<String>>>
where
    F: FnOnce() -> Option<String> + Send + 'static,
{
    if !note_captured(&store) {
        return None;
    }
    Some(enqueue(store, move || {
        if crate::shutdown::token().is_cancelled() {
            return None;
        }
        capture()
    }))
}

pub(crate) fn warm(state: &AppState, directory: &str) {
    warm_in(crate::bot_mode::current(), state, directory);
}

fn warm_in(mode: BotMode, state: &AppState, directory: &str) {
    if mode.is_bot() || directory.is_empty() {
        return;
    }
    let Ok(runtime) = tokio::runtime::Handle::try_current() else {
        return;
    };
    let Some(root) = crate::tree_capture::root_for(&state.storage) else {
        return;
    };
    if !first_request(directory) {
        return;
    }
    let Some(slot) = WarmSlot::take() else {
        forget_request(directory);
        return;
    };
    let directory = directory.to_string();
    runtime.spawn(async move {
        let shutdown = crate::shutdown::token();
        let resolved = crate::blocking::spawn_blocking(move || {
            let worktree = crate::project::worktree(&directory);
            let store = crate::tree_capture::store_key(&root, &directory);
            (root, worktree, directory, store)
        });
        let resolved = tokio::select! {
            () = shutdown.cancelled() => return,
            resolved = resolved => resolved,
        };
        let Ok((root, worktree, directory, store)) = resolved else {
            return;
        };
        let started = std::time::Instant::now();
        let warmed = warm_store(store, move || {
            crate::tree_capture::capture(&root, &worktree, &directory)
        });
        if let Some(ticket) = warmed {
            let captured = ticket.outcome().await.is_some();
            tracing::debug!(
                event = "snapshot_warm_up",
                captured,
                elapsed_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
                "the snapshot store warm-up finished"
            );
        }
        drop(slot);
    });
}

#[cfg(test)]
#[path = "snapshot_queue_tests.rs"]
mod tests;
