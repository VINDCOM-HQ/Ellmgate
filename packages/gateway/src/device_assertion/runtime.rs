use std::sync::Arc;

use redis::aio::ConnectionManager;
use secrecy::SecretString;
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

use super::DeviceDeps;
use super::audit::{AdminRefusalSink, spawn as spawn_audit};
use super::nonce::RedisNonceStore;
use crate::admin::AdminClient;
use crate::revocation_feed::client::FeedClient;
use crate::revocation_feed::consumer::FeedConsumer;
use crate::revocation_feed::readiness::FeedReadinessGate;
use crate::revocation_feed::store::RevocationStore;
use crate::trusted_issuers::anchor::ConsoleAnchor;

pub struct DeviceSettings<'a> {
    pub admin_console_url: &'a str,
    pub service_token: SecretString,
    pub anchor: ConsoleAnchor,
    pub console_anchor_pinned: bool,
    pub audit_max_windows: usize,
}

pub struct DeviceWorkers {
    pub cancel: CancellationToken,
    pub feed: Option<JoinHandle<()>>,
    pub audit: Option<JoinHandle<()>>,
}

fn feed_worker(
    settings: &DeviceSettings<'_>,
    store: &RevocationStore,
    cancel: &CancellationToken,
) -> (Option<JoinHandle<()>>, FeedReadinessGate) {
    if !settings.console_anchor_pinned {
        tracing::warn!(
            event = "device_assertion",
            "token trust is not pinned to the admin console signing key, so device certificates cannot be verified and the revocation feed is not consumed; device headers are ignored"
        );
        return (None, FeedReadinessGate::not_consumed());
    }
    match FeedClient::new(
        settings.admin_console_url,
        settings.service_token.clone(),
        settings.anchor.clone(),
    ) {
        Ok(client) => (
            Some(FeedConsumer::new(client, store.clone()).spawn(cancel.clone())),
            FeedReadinessGate::awaiting_first_sync(store.clone(), crate::clock::unix_now()),
        ),
        Err(error) => {
            tracing::error!(%error, "the revocation feed client could not be built; device revocations are not enforced");
            (None, FeedReadinessGate::not_consumed())
        }
    }
}

#[must_use]
pub fn start(
    settings: DeviceSettings<'_>,
    admin: Arc<dyn AdminClient>,
    redis: ConnectionManager,
) -> (DeviceDeps, DeviceWorkers) {
    let cancel = CancellationToken::new();
    let store = RevocationStore::new();
    let (feed, feed_readiness) = feed_worker(&settings, &store, &cancel);
    let (audit, audit_worker) = spawn_audit(
        Arc::new(AdminRefusalSink(admin)),
        cancel.clone(),
        settings.audit_max_windows,
    );
    let deps = DeviceDeps::new(
        settings.anchor,
        store,
        Arc::new(RedisNonceStore::new(redis)),
        audit,
    )
    .with_feed_readiness(feed_readiness);
    (
        deps,
        DeviceWorkers {
            cancel,
            feed,
            audit: Some(audit_worker),
        },
    )
}

#[cfg(test)]
#[path = "runtime_tests.rs"]
mod tests;
