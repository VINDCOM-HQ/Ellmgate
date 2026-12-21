use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, OnceLock, PoisonError};

use tokio_util::sync::CancellationToken;

struct Watched {
    session_id: String,
    token: CancellationToken,
}

static WATCHES: OnceLock<Mutex<HashMap<u64, Watched>>> = OnceLock::new();
static NEXT_WATCH: AtomicU64 = AtomicU64::new(1);

fn watches() -> MutexGuard<'static, HashMap<u64, Watched>> {
    WATCHES
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
}

pub(crate) struct StopWatch {
    id: u64,
    token: CancellationToken,
}

impl StopWatch {
    pub(crate) fn on(session_id: &str) -> Self {
        let token = CancellationToken::new();
        let id = NEXT_WATCH.fetch_add(1, Ordering::SeqCst);
        watches().insert(
            id,
            Watched {
                session_id: session_id.to_string(),
                token: token.clone(),
            },
        );
        if super::stop_reaches(session_id) {
            token.cancel();
        }
        Self { id, token }
    }

    pub(crate) fn is_stopped(&self) -> bool {
        self.token.is_cancelled()
    }

    pub(crate) async fn stopped(&self) {
        self.token.cancelled().await;
    }
}

impl Drop for StopWatch {
    fn drop(&mut self) {
        watches().remove(&self.id);
    }
}

pub(super) fn stop_watching(session_id: &str) {
    for watched in watches().values() {
        if watched.session_id == session_id {
            watched.token.cancel();
        }
    }
}

pub(super) fn stop_all() {
    for watched in watches().values() {
        watched.token.cancel();
    }
}

#[cfg(test)]
pub(crate) fn watching(session_id: &str) -> usize {
    watches()
        .values()
        .filter(|watched| watched.session_id == session_id)
        .count()
}

#[cfg(test)]
#[path = "stop_watch_tests.rs"]
mod tests;
