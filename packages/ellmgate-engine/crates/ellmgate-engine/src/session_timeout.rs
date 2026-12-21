mod policy;
mod record;
mod routes;
mod sink;
mod tracker;

use std::time::Duration;

use axum::http::{Method, StatusCode};
use axum::response::{IntoResponse, Response};
use ellmgate_engine_api::enrollment::SignInStatus;
use ellmgate_local_storage::SecureStore;
use serde_json::Value;

use crate::AppState;
use crate::enrollment::console::AdminConsole;
use crate::enrollment::console_scoped::console_key;
use crate::storage::StorageBinding;

use policy::SessionPolicy;
use record::ExpiryReason;
use sink::{Deferred, Write};
use tracker::{Check, Presented, SignInOutcome, Tracker};

const WATCH_INTERVAL: Duration = Duration::from_secs(10);
const DEPLOYMENT_ASSURANCE_FIELD: &str = "agentSessionAssurance";

#[cfg(not(test))]
fn with_tracker<T>(operation: impl FnOnce(&mut Tracker) -> T) -> T {
    use std::sync::{Mutex, OnceLock};
    static TRACKER: OnceLock<Mutex<Tracker>> = OnceLock::new();
    sink::under_lock(
        TRACKER.get_or_init(|| Mutex::new(Tracker::default())),
        operation,
    )
}

#[cfg(test)]
fn with_tracker<T>(operation: impl FnOnce(&mut Tracker) -> T) -> T {
    thread_local! {
        static TRACKER: std::cell::RefCell<Tracker> = std::cell::RefCell::new(Tracker::default());
    }
    TRACKER.with(|tracker| operation(&mut tracker.borrow_mut()))
}

fn store() -> Option<SecureStore> {
    crate::config_trust::trust_store().ok()
}

fn apply_now(writes: Vec<Write>) -> anyhow::Result<()> {
    let store = store().ok_or_else(|| anyhow::anyhow!("the trust store is unavailable"))?;
    writes.iter().try_for_each(|write| write.apply(&store))
}

#[cfg(not(test))]
fn writer() -> Option<&'static tokio::sync::mpsc::UnboundedSender<sink::Job>> {
    use std::sync::OnceLock;
    static WRITER: OnceLock<tokio::sync::mpsc::UnboundedSender<sink::Job>> = OnceLock::new();
    if let Some(writer) = WRITER.get() {
        return Some(writer);
    }
    let handle = tokio::runtime::Handle::try_current().ok()?;
    let store = store()?;
    let (sender, receiver) = tokio::sync::mpsc::unbounded_channel();
    if WRITER.set(sender).is_ok() {
        handle.spawn(sink::run_writer(receiver, move |write: Write| {
            write.apply(&store)
        }));
    }
    WRITER.get()
}

enum Queued {
    Done(anyhow::Result<()>),
    #[cfg(not(test))]
    Waiting(tokio::sync::oneshot::Receiver<anyhow::Result<()>>),
}

#[cfg(not(test))]
fn enqueue(writes: Vec<Write>, confirm: bool) -> Queued {
    if writes.is_empty() {
        return Queued::Done(Ok(()));
    }
    let Some(writer) = writer() else {
        return Queued::Done(apply_now(writes));
    };
    let (ack, done) = tokio::sync::oneshot::channel();
    let job = sink::Job {
        writes,
        ack: confirm.then_some(ack),
    };
    match writer.send(job) {
        Ok(()) if confirm => Queued::Waiting(done),
        Ok(()) => Queued::Done(Ok(())),
        Err(failed) => Queued::Done(apply_now(failed.0.writes)),
    }
}

#[cfg(test)]
fn enqueue(writes: Vec<Write>, _confirm: bool) -> Queued {
    Queued::Done(apply_now(writes))
}

async fn settle(queued: Queued) -> anyhow::Result<()> {
    match queued {
        Queued::Done(result) => result,
        #[cfg(not(test))]
        Queued::Waiting(done) => done
            .await
            .map_err(|_| anyhow::anyhow!("the session state writer stopped"))?,
    }
}

fn warn_if_unsaved(queued: Queued) {
    if let Queued::Done(Err(_)) = queued {
        tracing::warn!(
            event = "session_timeout",
            outcome = "persist_failed",
            "the sign-in session state could not be saved"
        );
    }
}

fn with_tracked<T>(untracked: T, operation: impl FnOnce(&mut Tracker, &Deferred) -> T) -> T {
    with_tracker(|tracker| {
        if !tracker.tracking() {
            return untracked;
        }
        let deferred = Deferred::default();
        let result = operation(tracker, &deferred);
        warn_if_unsaved(enqueue(deferred.take(), false));
        result
    })
}

fn restored(store: &SecureStore, console: &AdminConsole) -> Tracker {
    let bound = crate::config_trust::bound_trust(console).deployment;
    Tracker::restore(store, &console_key(console), bound.as_deref())
}

pub(crate) fn forget_console(store: &SecureStore, console: &AdminConsole) -> anyhow::Result<()> {
    let key = console_key(console);
    store.remove(&[sink::RECORD_NAMESPACE, &key])?;
    store.remove(&[sink::POLICY_NAMESPACE, &key])?;
    with_tracker(|current| {
        if current.console_key() == Some(key.as_str()) {
            *current = Tracker::default();
        }
    });
    Ok(())
}

pub(crate) fn restore(console: &AdminConsole) {
    let Some(store) = store() else {
        return;
    };
    let tracker = restored(&store, console);
    with_tracker(|current| *current = tracker);
}

async fn ensure_scope(console: &AdminConsole) -> bool {
    let key = console_key(console);
    if with_tracker(|tracker| tracker.console_key() == Some(key.as_str())) {
        return true;
    }
    let Some(store) = store() else {
        return false;
    };
    let console = console.clone();
    let Ok(tracker) = crate::blocking::spawn_blocking(move || restored(&store, &console)).await
    else {
        return false;
    };
    with_tracker(|current| {
        if current.console_key() != Some(key.as_str()) {
            *current = tracker;
        }
    });
    true
}

pub(crate) async fn apply_bootstrap_policy(
    state: &AppState,
    console: &AdminConsole,
    deployment: &str,
    tenant: Option<&Value>,
) {
    let now_ms = crate::clock::now_ms();
    if ensure_scope(console).await {
        let policy = SessionPolicy::from_tenant(tenant);
        let deployment_assurance = tenant
            .and_then(|tenant| tenant.get(DEPLOYMENT_ASSURANCE_FIELD))
            .and_then(Value::as_str)
            .and_then(record::Assurance::parse);
        let (applied, queued) = with_tracker(|tracker| {
            let deferred = Deferred::default();
            let applied = tracker.apply_policy(&deferred, deployment, policy, deployment_assurance);
            (applied, enqueue(deferred.take(), true))
        });
        if applied.is_err() || settle(queued).await.is_err() {
            tracing::warn!(
                event = "session_timeout_policy",
                outcome = "persist_failed",
                "the session timeouts from the admin console apply now but could not be saved"
            );
        }
    }
    enforce(state, now_ms);
}

pub(crate) async fn apply_config_timeouts(
    state: &AppState,
    console: &AdminConsole,
    deployment: &str,
    timeouts: ellmgate_engine_config::SessionTimeouts,
) {
    let now_ms = crate::clock::now_ms();
    if ensure_scope(console).await {
        let policy = SessionPolicy::from_config(timeouts);
        let (applied, queued) = with_tracker(|tracker| {
            let deferred = Deferred::default();
            let assurance = tracker.deployment_assurance();
            let applied = tracker.apply_policy(&deferred, deployment, policy, assurance);
            (applied, enqueue(deferred.take(), true))
        });
        if applied.is_err() || settle(queued).await.is_err() {
            tracing::warn!(
                event = "session_timeout_policy",
                outcome = "persist_failed",
                "the session timeouts from a config refresh apply now but could not be saved"
            );
        }
    }
    enforce(state, now_ms);
}

pub(crate) enum Admission {
    Accepted,
    Refused(Response),
    Unavailable,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct HandOff {
    pub(crate) authenticated_at_ms: Option<u64>,
    pub(crate) fresh_token: bool,
}

pub(crate) async fn admit(
    console: &AdminConsole,
    binding: &StorageBinding,
    hand_off: &HandOff,
    interactive: bool,
    now_ms: u64,
) -> Admission {
    if !ensure_scope(console).await {
        return Admission::Unavailable;
    }
    let principal = record::principal(&binding.tenant_id, &binding.subject);
    let presented = Presented {
        auth_time_ms: hand_off.authenticated_at_ms,
        issued_at_ms: hand_off.fresh_token.then_some(now_ms),
        interactive,
    };
    let (outcome, queued) = with_tracker(|tracker| {
        let deferred = Deferred::default();
        let outcome = tracker.sign_in(&deferred, &principal, presented, now_ms);
        (outcome, enqueue(deferred.take(), true))
    });
    let persisted = settle(queued).await;
    match outcome {
        SignInOutcome::Accepted if persisted.is_ok() => Admission::Accepted,
        SignInOutcome::Accepted | SignInOutcome::Unavailable => Admission::Unavailable,
        SignInOutcome::Expired(reason) => Admission::Refused(routes::expired_response(reason)),
        SignInOutcome::ReauthenticationRequired(reason) => {
            Admission::Refused(routes::reauthentication_response(reason))
        }
    }
}

pub(crate) async fn admission(
    state: &AppState,
    console: &AdminConsole,
    binding: &StorageBinding,
    hand_off: &HandOff,
    interactive: bool,
    initial_authentication: bool,
) -> Option<Response> {
    match admit(
        console,
        binding,
        hand_off,
        interactive,
        crate::clock::now_ms(),
    )
    .await
    {
        Admission::Accepted => None,
        Admission::Refused(response) => {
            crate::runtime_auth::end_session(state);
            Some(response)
        }
        Admission::Unavailable => {
            if initial_authentication {
                crate::runtime_auth::end_session(state);
            }
            Some(StatusCode::SERVICE_UNAVAILABLE.into_response())
        }
    }
}

pub(crate) fn sign_out(now_ms: u64) {
    with_tracked((), |tracker, sink| tracker.sign_out(sink, now_ms));
}

fn record_activity(now_ms: u64) {
    with_tracked((), |tracker, sink| tracker.activity(sink, now_ms));
}

fn check(now_ms: u64) -> Check {
    with_tracked(Check::Inactive, |tracker, sink| tracker.check(sink, now_ms))
}

fn expire(state: &AppState, reason: ExpiryReason) {
    tracing::info!(
        event = "session_timeout",
        outcome = "expired",
        reason = reason.as_str(),
        "the sign-in session expired; managed operation is locked until the user signs in again"
    );
    crate::event_hub::publish(
        crate::event_hub::GLOBAL_DIRECTORY,
        crate::event_kind::EventKind::SignInExpired,
        routes::expired_event_properties(reason),
    );
    crate::pty::terminate_all();
    crate::runtime_auth::end_session(state);
}

pub(crate) fn enforce(state: &AppState, now_ms: u64) -> Option<ExpiryReason> {
    match check(now_ms) {
        Check::Ended { reason, newly } => {
            if newly {
                expire(state, reason);
            }
            Some(reason)
        }
        Check::Inactive | Check::Live | Check::SignedOut => None,
    }
}

fn interactive(mode: crate::bot_mode::BotMode) -> bool {
    mode != crate::bot_mode::BotMode::Worker
}

pub(crate) fn guard(
    state: &AppState,
    method: &Method,
    path: &str,
    now_ms: u64,
) -> Option<Response> {
    if routes::needs_signed_in_session(method, path)
        && state.storage.requires_identity()
        && !crate::runtime_auth::access_active(&state.storage)
    {
        return Some(routes::sign_in_required_response());
    }
    if !interactive(crate::bot_mode::current()) {
        return None;
    }
    let ended = enforce(state, now_ms);
    if let Some(reason) = ended.filter(|_| routes::locked_when_expired(method, path)) {
        return Some(routes::expired_response(reason));
    }
    if ended.is_none() && routes::is_user_action(method, path) {
        record_activity(now_ms);
    }
    None
}

pub(crate) fn terminal_input(state: &AppState, now_ms: u64) -> bool {
    if enforce(state, now_ms).is_some() {
        return false;
    }
    record_activity(now_ms);
    true
}

pub(crate) fn fresh_hand_off(interactive: bool, hand_off: &HandOff) -> bool {
    interactive && hand_off.fresh_token
}

pub(crate) fn fresh_interactive_sign_in(now_ms: u64) -> bool {
    with_tracker(|tracker| tracker.fresh_interactive_sign_in(now_ms))
}

pub(crate) fn status_body(signed_in: bool) -> SignInStatus {
    with_tracker(|tracker| {
        let policy = tracker.policy();
        SignInStatus {
            signed_in,
            session_assurance: tracker.assurance().map(record::Assurance::to_api),
            deployment_session_assurance: tracker
                .deployment_assurance()
                .map(record::Assurance::to_api),
            policy_verified: tracker.verified(),
            idle_timeout_minutes: policy.idle_minutes(),
            absolute_timeout_hours: policy.absolute_hours(),
        }
    })
}

pub(crate) fn current_status(state: &AppState) -> SignInStatus {
    let signed_in =
        state.storage.requires_identity() && crate::runtime_auth::access_active(&state.storage);
    status_body(signed_in)
}

pub(crate) fn sign_in_status_response(state: &AppState) -> Response {
    routes::status_response(current_status(state))
}

pub(crate) async fn status(
    axum::extract::State(state): axum::extract::State<AppState>,
    axum::Extension(transport): axum::Extension<crate::runtime_auth::TrustedLocalTransport>,
) -> Response {
    if !transport.0 {
        return StatusCode::FORBIDDEN.into_response();
    }
    routes::status_response(current_status(&state))
}

pub(crate) async fn watch(state: AppState) {
    let mut interval = tokio::time::interval(WATCH_INTERVAL);
    loop {
        interval.tick().await;
        enforce(&state, crate::clock::now_ms());
    }
}

#[cfg(test)]
pub(crate) fn effective_timeouts_for_test() -> (u64, u64) {
    with_tracker(|tracker| {
        let policy = tracker.policy();
        (policy.idle_ms(), policy.absolute_ms())
    })
}

#[cfg(test)]
#[path = "session_timeout_tests.rs"]
mod tests;

#[cfg(test)]
mod delegated_tests {
    use super::*;
    use crate::bot_mode::BotMode;

    #[test]
    fn a_delegated_bot_worker_has_no_interactive_session_timeouts() {
        assert!(!interactive(BotMode::Worker));
        assert!(interactive(BotMode::Off));
        assert!(interactive(BotMode::Supervisor));
    }
}
