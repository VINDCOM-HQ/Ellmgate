use secrecy::SecretString;
use tokio_util::sync::CancellationToken;

use super::{DeviceSettings, feed_worker};
use crate::device_assertion::DeviceDeps;
use crate::revocation_feed::readiness::FeedReadiness;
use crate::revocation_feed::store::RevocationStore;
use crate::trusted_issuers::anchor::ConsoleAnchor;

fn settings(console_anchor_pinned: bool) -> DeviceSettings<'static> {
    DeviceSettings {
        admin_console_url: "http://127.0.0.1:1",
        service_token: SecretString::from("service-token-value"),
        anchor: ConsoleAnchor::new(),
        console_anchor_pinned,
        audit_max_windows: crate::device_assertion::audit::DEFAULT_MAX_WINDOWS,
    }
}

#[tokio::test]
async fn trust_without_a_pinned_console_anchor_does_not_gate_readiness_on_the_feed() {
    let cancel = CancellationToken::new();
    let (worker, gate) = feed_worker(&settings(false), &RevocationStore::new(), &cancel);
    assert!(worker.is_none());
    assert_eq!(
        gate.readiness(crate::clock::unix_now()),
        FeedReadiness::NotConsumed
    );
}

#[tokio::test]
async fn managed_pinned_trust_gates_readiness_on_the_first_feed_sync() {
    let cancel = CancellationToken::new();
    let store = RevocationStore::new();
    let (worker, gate) = feed_worker(&settings(true), &store, &cancel);
    cancel.cancel();
    assert!(worker.is_some());
    let now = crate::clock::unix_now();
    assert_eq!(gate.readiness(now), FeedReadiness::AwaitingFirstSync);
    store.mark_synced(now);
    assert_eq!(gate.readiness(now), FeedReadiness::Synced);
}

#[test]
fn unmanaged_device_dependencies_never_gate_readiness() {
    assert_eq!(
        DeviceDeps::unmanaged()
            .feed_readiness()
            .readiness(crate::clock::unix_now()),
        FeedReadiness::NotConsumed
    );
}
