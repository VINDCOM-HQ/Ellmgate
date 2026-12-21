use std::collections::BTreeSet;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use tokio_util::sync::CancellationToken;

use crate::AppState;

pub(crate) const WATCH_INTERVAL: Duration = Duration::from_millis(200);

pub(crate) trait SpendSource: Send + Sync {
    fn spent(&self, session_id: &str) -> Option<f64>;
}

pub(crate) trait Stopper: Send + Sync {
    fn stop(&self, session_id: &str);
}

#[derive(Default)]
struct Accounts {
    running: BTreeSet<String>,
    finished: Vec<(String, f64)>,
    roles: f64,
    stopped: BTreeSet<String>,
}

#[derive(Clone)]
pub(crate) struct Ledger {
    ceiling: f64,
    accounts: Arc<Mutex<Accounts>>,
    roles: CancellationToken,
}

impl Ledger {
    pub(crate) fn new(ceiling: f64) -> Self {
        Self {
            ceiling,
            accounts: Arc::new(Mutex::new(Accounts::default())),
            roles: CancellationToken::new(),
        }
    }

    fn with<T>(&self, work: impl FnOnce(&mut Accounts) -> T) -> T {
        work(&mut self.accounts.lock().unwrap_or_else(PoisonError::into_inner))
    }

    pub(crate) fn role_stop(&self) -> CancellationToken {
        self.roles.clone()
    }

    pub(crate) fn ceiling(&self) -> f64 {
        self.ceiling
    }

    pub(crate) fn started(&self, session_id: &str) {
        self.with(|accounts| accounts.running.insert(session_id.to_string()));
    }

    pub(crate) fn finished(&self, session_id: &str, cost: f64) {
        self.with(|accounts| {
            accounts.running.remove(session_id);
            accounts.finished.push((session_id.to_string(), cost));
        });
    }

    pub(crate) fn add_role(&self, cost: f64) {
        self.with(|accounts| accounts.roles += cost);
    }

    pub(crate) fn was_stopped(&self, session_id: &str) -> bool {
        self.with(|accounts| accounts.stopped.contains(session_id))
    }

    pub(crate) fn settled(&self) -> f64 {
        self.with(|accounts| {
            accounts.roles + accounts.finished.iter().map(|(_, cost)| cost).sum::<f64>()
        })
    }

    pub(crate) fn spent(&self, source: &dyn SpendSource) -> Option<f64> {
        let running: Vec<String> = self.with(|accounts| accounts.running.iter().cloned().collect());
        running.iter().try_fold(self.settled(), |total, id| {
            source.spent(id).map(|cost| total + cost)
        })
    }

    pub(crate) fn exhausted(&self, source: &dyn SpendSource) -> bool {
        match self.spent(source) {
            Some(spent) => spent >= self.ceiling,
            None => {
                tracing::warn!(
                    "an improvement probe's spend could not be read, so the probes stop"
                );
                true
            }
        }
    }

    pub(crate) fn cost_or_ceiling(&self, read: Option<f64>) -> f64 {
        read.unwrap_or_else(|| {
            tracing::warn!(
                "a finished improvement probe's cost could not be read, so no more probes start"
            );
            self.ceiling
        })
    }

    pub(crate) fn mean_probe_cost(&self) -> f64 {
        self.with(|accounts| {
            let count = accounts.finished.len();
            if count == 0 {
                return 0.0;
            }
            accounts.finished.iter().map(|(_, cost)| cost).sum::<f64>() / count as f64
        })
    }

    pub(crate) fn affords_another(&self) -> bool {
        let estimate = self.mean_probe_cost();
        self.settled() + estimate < self.ceiling
    }

    pub(crate) fn check(&self, source: &dyn SpendSource, stopper: &dyn Stopper) -> bool {
        if !self.exhausted(source) {
            return false;
        }
        self.roles.cancel();
        let running: Vec<String> = self.with(|accounts| {
            let ids: Vec<String> = accounts.running.iter().cloned().collect();
            accounts.stopped.extend(ids.iter().cloned());
            ids
        });
        for session_id in &running {
            stopper.stop(session_id);
        }
        true
    }
}

pub(crate) async fn watch(
    ledger: Ledger,
    source: Arc<dyn SpendSource>,
    stopper: Arc<dyn Stopper>,
    done: CancellationToken,
) {
    loop {
        tokio::select! {
            biased;
            () = done.cancelled() => return,
            () = tokio::time::sleep(WATCH_INTERVAL) => {}
        }
        let checking = ledger.clone();
        let reading = source.clone();
        let stopping = stopper.clone();
        let checked = tokio::task::spawn_blocking(move || {
            checking.check(reading.as_ref(), stopping.as_ref())
        })
        .await;
        if let Err(error) = checked {
            tracing::warn!(%error, "the improvement spend check did not finish");
        }
    }
}

pub(crate) struct StoredSpend {
    pub state: AppState,
    pub directory: String,
}

impl SpendSource for StoredSpend {
    fn spent(&self, session_id: &str) -> Option<f64> {
        crate::run_usage::roll_up(&self.state, &self.directory, session_id);
        crate::session::session_record(&self.state, &self.directory, session_id).and_then(
            |record| {
                record
                    .pointer("/usage/subtree/cost")
                    .and_then(serde_json::Value::as_f64)
            },
        )
    }
}

pub(crate) struct AbortStopper;

impl Stopper for AbortStopper {
    fn stop(&self, session_id: &str) {
        crate::abort::trigger(session_id);
    }
}

pub(crate) async fn probe_cost(state: &AppState, directory: &str, session_id: &str) -> Option<f64> {
    let source = StoredSpend {
        state: state.clone(),
        directory: directory.to_string(),
    };
    let session_id = session_id.to_string();
    crate::blocking::spawn_blocking(move || source.spent(&session_id))
        .await
        .inspect_err(|error| tracing::warn!(%error, "a probe's cost could not be read"))
        .ok()
        .flatten()
}

#[cfg(test)]
#[path = "budget_tests.rs"]
mod tests;
