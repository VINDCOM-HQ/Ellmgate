use ellmgate_local_storage::SecureStore;

use super::policy::{SessionPolicy, StoredPolicy};
pub(crate) use super::record::Presented;
use super::record::{self, Assurance, EndReason, ExpiryReason, SessionRecord, SignIn};
use super::sink::{POLICY_NAMESPACE, RECORD_NAMESPACE, Sink};

pub(crate) const ACTIVITY_PERSIST_INTERVAL_MS: u64 = 30 * 1000;
pub(crate) const INTERACTIVE_FRESHNESS_MS: u64 = 10 * 60 * 1000;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum ReauthReason {
    InteractiveSignInRequired,
}

impl ReauthReason {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::InteractiveSignInRequired => "interactive_sign_in_required",
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum SignInOutcome {
    Accepted,
    Expired(ExpiryReason),
    ReauthenticationRequired(ReauthReason),
    Unavailable,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Check {
    Inactive,
    Live,
    SignedOut,
    Ended { reason: ExpiryReason, newly: bool },
}

#[derive(Debug, Default)]
pub(crate) struct Tracker {
    console_key: Option<String>,
    policy: Option<SessionPolicy>,
    deployment_assurance: Option<Assurance>,
    record: Option<SessionRecord>,
    unreadable: bool,
    persisted_activity_ms: u64,
    interactive_at_ms: Option<u64>,
}

fn load_record(store: &SecureStore, console_key: &str) -> (Option<SessionRecord>, bool) {
    match store.read_json::<SessionRecord>(&[RECORD_NAMESPACE, console_key]) {
        Ok(Some(record)) if record.is_valid() => (Some(record), false),
        Ok(None) => (None, false),
        Ok(Some(_)) | Err(_) => {
            tracing::warn!(
                event = "session_timeout",
                outcome = "unreadable",
                "the stored sign-in session could not be read; a fresh sign-in is required"
            );
            (None, true)
        }
    }
}

impl Tracker {
    pub(crate) fn restore(
        store: &SecureStore,
        console_key: &str,
        bound_deployment: Option<&str>,
    ) -> Self {
        let stored = store
            .read_json::<StoredPolicy>(&[POLICY_NAMESPACE, console_key])
            .ok()
            .flatten();
        let policy = stored
            .as_ref()
            .and_then(|stored| stored.usable_for(bound_deployment));
        let deployment_assurance = stored
            .filter(|_| policy.is_some())
            .and_then(|stored| stored.deployment_assurance());
        let (record, unreadable) = load_record(store, console_key);
        let persisted_activity_ms = record
            .as_ref()
            .map_or(0, |record| record.last_activity_at_ms);
        Self {
            console_key: Some(console_key.to_string()),
            policy,
            deployment_assurance,
            record,
            unreadable,
            persisted_activity_ms,
            interactive_at_ms: None,
        }
    }

    pub(crate) fn console_key(&self) -> Option<&str> {
        self.console_key.as_deref()
    }

    pub(crate) fn tracking(&self) -> bool {
        self.unreadable || self.record.is_some()
    }

    pub(crate) fn policy(&self) -> SessionPolicy {
        self.policy.unwrap_or_default()
    }

    pub(crate) fn verified(&self) -> bool {
        self.policy.is_some()
    }

    pub(crate) fn deployment_assurance(&self) -> Option<Assurance> {
        self.deployment_assurance
    }

    pub(crate) fn assurance(&self) -> Option<Assurance> {
        self.record
            .as_ref()
            .filter(|record| record.ended.is_none())
            .map(|record| record.assurance)
    }

    #[cfg(test)]
    pub(crate) fn ended(&self) -> Option<EndReason> {
        if self.unreadable {
            return Some(EndReason::Absolute);
        }
        self.record
            .as_ref()
            .and_then(|record| record.ended)
            .map(|ended| ended.reason)
    }

    fn save(&mut self, sink: &dyn Sink, record: SessionRecord) -> anyhow::Result<()> {
        let key = self
            .console_key
            .clone()
            .ok_or_else(|| anyhow::anyhow!("no console is in scope for the sign-in session"))?;
        let written = sink.record(&key, &record);
        if written.is_ok() {
            self.persisted_activity_ms = record.last_activity_at_ms;
        }
        self.record = Some(record);
        written
    }

    fn save_or_warn(&mut self, sink: &dyn Sink, record: SessionRecord) {
        if self.save(sink, record).is_err() {
            tracing::warn!(
                event = "session_timeout",
                outcome = "persist_failed",
                "the sign-in session state could not be saved"
            );
        }
    }

    pub(crate) fn apply_policy(
        &mut self,
        sink: &dyn Sink,
        deployment: &str,
        policy: SessionPolicy,
        deployment_assurance: Option<Assurance>,
    ) -> anyhow::Result<()> {
        self.policy = Some(policy);
        self.deployment_assurance = deployment_assurance;
        let key = self
            .console_key
            .clone()
            .ok_or_else(|| anyhow::anyhow!("no console is in scope for the session policy"))?;
        sink.policy(
            &key,
            &StoredPolicy::new(deployment, policy, deployment_assurance),
        )
    }

    pub(crate) fn sign_in(
        &mut self,
        sink: &dyn Sink,
        principal: &str,
        presented: Presented,
        now_ms: u64,
    ) -> SignInOutcome {
        let interactive = presented.interactive
            && presented
                .issued_at_ms
                .is_some_and(|issued| now_ms.saturating_sub(issued) <= INTERACTIVE_FRESHNESS_MS);
        let presented = Presented {
            interactive,
            ..presented
        };
        if self.unreadable {
            let ended = SessionRecord::unreadable(principal, now_ms);
            if self.save(sink, ended).is_err() {
                return SignInOutcome::Unavailable;
            }
            self.unreadable = false;
        }
        let deployment = record::Deployment {
            verified: self.verified(),
            idp_auth_time: self.deployment_assurance == Some(Assurance::IdpAuthTime),
        };
        let outcome = record::sign_in(
            self.record.as_ref(),
            principal,
            presented,
            &self.policy(),
            deployment,
            now_ms,
        );
        match outcome {
            SignIn::Started(next) => self.accept(sink, next, interactive, true, now_ms),
            SignIn::Continued(next) => self.accept(sink, next, interactive, false, now_ms),
            SignIn::Refused { record, reason } => {
                self.save_or_warn(sink, record);
                SignInOutcome::Expired(reason)
            }
            SignIn::ReauthenticationRequired => {
                SignInOutcome::ReauthenticationRequired(ReauthReason::InteractiveSignInRequired)
            }
        }
    }

    fn accept(
        &mut self,
        sink: &dyn Sink,
        next: SessionRecord,
        interactive: bool,
        started: bool,
        now_ms: u64,
    ) -> SignInOutcome {
        if self.save(sink, next).is_err() {
            return SignInOutcome::Unavailable;
        }
        if interactive {
            self.interactive_at_ms = Some(now_ms);
        } else if started {
            self.interactive_at_ms = None;
        }
        SignInOutcome::Accepted
    }

    pub(crate) fn fresh_interactive_sign_in(&self, now_ms: u64) -> bool {
        self.interactive_at_ms
            .is_some_and(|at| now_ms.saturating_sub(at) <= INTERACTIVE_FRESHNESS_MS)
    }

    pub(crate) fn check(&mut self, sink: &dyn Sink, now_ms: u64) -> Check {
        if self.unreadable {
            return Check::Ended {
                reason: ExpiryReason::Absolute,
                newly: false,
            };
        }
        let Some(current) = self.record.as_ref() else {
            return Check::Inactive;
        };
        if let Some(ended) = current.ended {
            return match ended.reason.expiry() {
                Some(reason) => Check::Ended {
                    reason,
                    newly: false,
                },
                None => Check::SignedOut,
            };
        }
        match record::expiry(current, &self.policy(), now_ms) {
            None => Check::Live,
            Some(reason) => {
                let ended = record::end(current, reason.into(), now_ms);
                self.save_or_warn(sink, ended);
                Check::Ended {
                    reason,
                    newly: true,
                }
            }
        }
    }

    pub(crate) fn activity(&mut self, sink: &dyn Sink, now_ms: u64) {
        let Some(current) = self.record.as_ref() else {
            return;
        };
        if current.ended.is_some() || record::expiry(current, &self.policy(), now_ms).is_some() {
            return;
        }
        let touched = record::touch(current, now_ms);
        if now_ms.saturating_sub(self.persisted_activity_ms) >= ACTIVITY_PERSIST_INTERVAL_MS {
            self.save_or_warn(sink, touched);
        } else {
            self.record = Some(touched);
        }
    }

    pub(crate) fn sign_out(&mut self, sink: &dyn Sink, now_ms: u64) {
        let Some(current) = self.record.as_ref().filter(|record| record.ended.is_none()) else {
            return;
        };
        let ended = record::end(current, EndReason::SignedOut, now_ms);
        self.save_or_warn(sink, ended);
    }

    #[cfg(test)]
    pub(crate) fn record_for_test(&self) -> Option<&SessionRecord> {
        self.record.as_ref()
    }
}

#[cfg(test)]
#[path = "tracker_tests.rs"]
mod tests;
