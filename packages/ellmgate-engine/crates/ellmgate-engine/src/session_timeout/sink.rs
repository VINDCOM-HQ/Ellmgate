use std::cell::RefCell;

use ellmgate_local_storage::SecureStore;

use super::policy::StoredPolicy;
use super::record::SessionRecord;

pub(crate) const RECORD_NAMESPACE: &str = "session-record-v1";
pub(crate) const POLICY_NAMESPACE: &str = "session-policy-v1";

pub(crate) trait Sink {
    fn record(&self, console_key: &str, record: &SessionRecord) -> anyhow::Result<()>;
    fn policy(&self, console_key: &str, policy: &StoredPolicy) -> anyhow::Result<()>;
}

impl Sink for SecureStore {
    fn record(&self, console_key: &str, record: &SessionRecord) -> anyhow::Result<()> {
        self.write_json(&[RECORD_NAMESPACE, console_key], record)
    }

    fn policy(&self, console_key: &str, policy: &StoredPolicy) -> anyhow::Result<()> {
        self.write_json(&[POLICY_NAMESPACE, console_key], policy)
    }
}

#[derive(Clone, Debug)]
pub(crate) enum Write {
    Record(String, SessionRecord),
    Policy(String, StoredPolicy),
}

impl Write {
    pub(crate) fn apply(&self, store: &SecureStore) -> anyhow::Result<()> {
        match self {
            Self::Record(key, record) => store.record(key, record),
            Self::Policy(key, policy) => store.policy(key, policy),
        }
    }
}

#[derive(Default)]
pub(crate) struct Deferred {
    writes: RefCell<Vec<Write>>,
}

impl Deferred {
    pub(crate) fn take(&self) -> Vec<Write> {
        std::mem::take(&mut *self.writes.borrow_mut())
    }
}

impl Sink for Deferred {
    fn record(&self, console_key: &str, record: &SessionRecord) -> anyhow::Result<()> {
        self.writes
            .borrow_mut()
            .push(Write::Record(console_key.to_string(), record.clone()));
        Ok(())
    }

    fn policy(&self, console_key: &str, policy: &StoredPolicy) -> anyhow::Result<()> {
        self.writes
            .borrow_mut()
            .push(Write::Policy(console_key.to_string(), policy.clone()));
        Ok(())
    }
}

pub(crate) fn under_lock<S, T>(
    state: &std::sync::Mutex<S>,
    operation: impl FnOnce(&mut S) -> T,
) -> T {
    let mut guard = state
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    operation(&mut guard)
}

pub(crate) struct Job {
    pub(crate) writes: Vec<Write>,
    pub(crate) ack: Option<tokio::sync::oneshot::Sender<anyhow::Result<()>>>,
}

pub(crate) async fn run_writer<F>(mut jobs: tokio::sync::mpsc::UnboundedReceiver<Job>, apply: F)
where
    F: Fn(Write) -> anyhow::Result<()> + Clone + Send + 'static,
{
    while let Some(job) = jobs.recv().await {
        let apply = apply.clone();
        let writes = job.writes;
        let outcome =
            crate::blocking::spawn_blocking(move || writes.into_iter().try_for_each(apply))
                .await
                .unwrap_or_else(|_| {
                    Err(anyhow::anyhow!("the session state write was interrupted"))
                });
        if outcome.is_err() {
            tracing::warn!(
                event = "session_timeout",
                outcome = "persist_failed",
                "the sign-in session state could not be saved"
            );
        }
        if let Some(ack) = job.ack {
            let _ = ack.send(outcome);
        }
    }
}

#[cfg(test)]
#[path = "sink_tests.rs"]
mod tests;
