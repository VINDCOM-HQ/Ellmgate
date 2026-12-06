use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex, PoisonError};
use std::time::Duration;

use ellmgate_engine_store::{LEASE_RENEW_MS, LeaseState};
use tokio_util::sync::CancellationToken;

use super::error::RepoResult;
use super::repository::Repository;
use crate::storage::Storage;

struct Held {
    count: usize,
    stop: CancellationToken,
    repository: Arc<dyn Repository>,
}

static HELD: LazyLock<Mutex<HashMap<String, Held>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

pub(crate) struct TurnGuard {
    session_id: String,
}

fn renew_interval() -> Duration {
    Duration::from_millis(u64::try_from(LEASE_RENEW_MS).unwrap_or(10_000))
}

pub(crate) async fn renew_once(repository: &Arc<dyn Repository>, session_id: &str) {
    let repository = repository.clone();
    let session = session_id.to_owned();
    let outcome = crate::blocking::spawn_blocking(move || repository.renew_turn(&session)).await;
    match outcome {
        Ok(Ok(LeaseState::Held {
            cancel_requested: false,
        })) => {}
        Ok(Ok(LeaseState::Held {
            cancel_requested: true,
        })) => crate::abort::trigger(session_id),
        Ok(Ok(LeaseState::Lost)) => {
            tracing::warn!(
                event = "turn_lease",
                outcome = "lost",
                "the session turn lease was lost; the turn is stopped"
            );
            crate::abort::trigger(session_id);
        }
        Ok(Err(error)) => tracing::warn!(
            event = "turn_lease",
            outcome = "renew_failed",
            code = error.code(),
            "the session turn lease could not be renewed"
        ),
        Err(_) => tracing::warn!(
            event = "turn_lease",
            outcome = "renew_failed",
            "the session turn lease renewal task failed"
        ),
    }
}

fn spawn_renewal(repository: Arc<dyn Repository>, session_id: String, stop: CancellationToken) {
    let Ok(runtime) = tokio::runtime::Handle::try_current() else {
        return;
    };
    runtime.spawn(async move {
        loop {
            tokio::select! {
                () = stop.cancelled() => break,
                () = tokio::time::sleep(renew_interval()) => renew_once(&repository, &session_id).await,
            }
        }
    });
}

pub(crate) fn begin(storage: &Storage, workspace: &str, session_id: &str) -> RepoResult<TurnGuard> {
    let mut held = HELD.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(entry) = held.get_mut(session_id) {
        entry.count += 1;
        return Ok(TurnGuard {
            session_id: session_id.to_owned(),
        });
    }
    let repository = storage.repository()?;
    repository.acquire_turn(workspace, session_id)?;
    let stop = CancellationToken::new();
    spawn_renewal(repository.clone(), session_id.to_owned(), stop.clone());
    held.insert(
        session_id.to_owned(),
        Held {
            count: 1,
            stop,
            repository,
        },
    );
    Ok(TurnGuard {
        session_id: session_id.to_owned(),
    })
}

pub(crate) fn held_here(session_id: &str) -> bool {
    HELD.lock()
        .unwrap_or_else(PoisonError::into_inner)
        .contains_key(session_id)
}

pub(crate) fn request_cancel(storage: &Storage, workspace: &str, session_id: &str) -> bool {
    if held_here(session_id) {
        return false;
    }
    storage
        .repository()
        .and_then(|repository| repository.request_turn_cancel(workspace, session_id))
        .unwrap_or(false)
}

impl Drop for TurnGuard {
    fn drop(&mut self) {
        let released = {
            let mut held = HELD.lock().unwrap_or_else(PoisonError::into_inner);
            let Some(entry) = held.get_mut(&self.session_id) else {
                return;
            };
            entry.count = entry.count.saturating_sub(1);
            if entry.count > 0 {
                return;
            }
            held.remove(&self.session_id)
        };
        if let Some(entry) = released {
            entry.stop.cancel();
            if let Err(error) = entry.repository.release_turn(&self.session_id) {
                tracing::warn!(
                    event = "turn_lease",
                    outcome = "release_failed",
                    code = error.code(),
                    "the session turn lease could not be released and will expire"
                );
            }
        }
    }
}

#[cfg(test)]
#[path = "turn_lease_tests.rs"]
mod tests;
