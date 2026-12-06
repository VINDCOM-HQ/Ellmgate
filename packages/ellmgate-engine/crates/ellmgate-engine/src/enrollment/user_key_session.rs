use ellmgate_local_storage::SecureStore;
use serde::Deserialize;

use super::client::http_client;
use super::console::AdminConsole;
use super::managed::{ProofPlan, run_blocking};
use super::managed_user_key::{clear_reregistration, plan_with};
use super::protocol::ProofPurpose;
use super::user_key_client::relinquish;
use super::user_key_store::forget;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum EndReason {
    SignedOut,
    IdpRefused,
}

fn relinquish_headers(
    store: &SecureStore,
    console: &AdminConsole,
    now_seconds: u64,
) -> Option<Vec<(&'static str, String)>> {
    match plan_with(
        store,
        console,
        ProofPurpose::Relinquish,
        super::managed_user_key::Presenter::NONE,
        now_seconds,
        None,
    ) {
        ProofPlan::Attach(proof) => Some(proof.headers().to_vec()),
        ProofPlan::Unsigned | ProofPlan::Revoked | ProofPlan::Unavailable => None,
    }
}

fn forget_key(store: &SecureStore, console: &AdminConsole) -> bool {
    super::device_cert::forget();
    clear_reregistration();
    forget(store, console).is_ok()
}

pub(in crate::enrollment) async fn under_flight<T>(
    console: &AdminConsole,
    work: impl std::future::Future<Output = T>,
) -> T {
    let _single_flight = super::user_key::flight(console).lock_owned().await;
    work.await
}

pub(in crate::enrollment) async fn relinquish_with(
    store: SecureStore,
    http: Option<reqwest::Client>,
    console: &AdminConsole,
    idp_refused: bool,
    now_seconds: u64,
) -> bool {
    under_flight(
        console,
        relinquish_in_flight(store, http, console, idp_refused, now_seconds),
    )
    .await
}

async fn relinquish_in_flight(
    store: SecureStore,
    http: Option<reqwest::Client>,
    console: &AdminConsole,
    idp_refused: bool,
    now_seconds: u64,
) -> bool {
    let planning_store = store.clone();
    let planning_console = console.clone();
    let headers =
        run_blocking(move || relinquish_headers(&planning_store, &planning_console, now_seconds))
            .await
            .flatten();
    let notified = match (headers, http) {
        (Some(headers), Some(http)) => {
            relinquish(&http, console.url(), &headers, idp_refused).await
        }
        _ => false,
    };
    let forgetting_console = console.clone();
    let forgotten = run_blocking(move || forget_key(&store, &forgetting_console))
        .await
        .unwrap_or(false);
    tracing::info!(
        event = "user_key",
        outcome = "relinquished",
        idp_refused,
        notified,
        forgotten,
        "the per-user device key was given up"
    );
    forgotten
}

pub(crate) async fn relinquish_user_key(console: &AdminConsole, idp_refused: bool) -> bool {
    let Ok(store) = crate::config_trust::trust_store() else {
        return false;
    };
    relinquish_with(
        store,
        http_client(),
        console,
        idp_refused,
        crate::clock::now_ms() / 1000,
    )
    .await
}

pub(in crate::enrollment) async fn relinquish_user_key_in_flight(
    console: &AdminConsole,
    idp_refused: bool,
) -> bool {
    let Ok(store) = crate::config_trust::trust_store() else {
        return false;
    };
    relinquish_in_flight(
        store,
        http_client(),
        console,
        idp_refused,
        crate::clock::now_ms() / 1000,
    )
    .await
}

pub(crate) async fn end(console: &AdminConsole, reason: EndReason) {
    match reason {
        EndReason::SignedOut => {}
        EndReason::IdpRefused => {
            relinquish_user_key(console, true).await;
        }
    }
}

#[cfg(test)]
#[path = "user_key_session_tests.rs"]
mod tests;
