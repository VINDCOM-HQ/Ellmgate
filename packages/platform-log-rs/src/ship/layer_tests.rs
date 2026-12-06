use super::*;
use crate::ship::{Destination, ShipperOptions};
use std::sync::Arc;
use tracing::level_filters::LevelFilter;
use tracing_subscriber::layer::SubscriberExt;

fn configured(min_level: LevelFilter) -> LogShipper {
    let shipper = LogShipper::new(ShipperOptions {
        min_level,
        ..ShipperOptions::default()
    });
    shipper.configure(Some(Destination {
        endpoint: String::from("http://127.0.0.1:1/logs"),
        service: String::from("gateway"),
        client: String::from("gateway/0.1.0; api=1; rev=1"),
        bearer: Arc::new(|| None),
        proof: None,
    }));
    shipper
}

fn drain(shipper: &LogShipper) -> Vec<crate::ship::ShippedLog> {
    shipper
        .inner
        .queue
        .lock()
        .map(|mut queue| queue.take_batch(usize::MAX))
        .unwrap_or_default()
}

#[test]
fn ignores_transport_and_self_targets() {
    assert!(target_ignored("hyper"));
    assert!(target_ignored("hyper_util::client"));
    assert!(target_ignored("reqwest::connect"));
    assert!(target_ignored("ellmgate_platform_log::ship"));
    assert!(!target_ignored("hypermedia"));
    assert!(!target_ignored("ellmgate_gateway::routes"));
}

#[test]
fn captures_redacts_and_filters_events() {
    let shipper = configured(LevelFilter::INFO);
    let subscriber = tracing_subscriber::registry().with(shipper.layer());
    tracing::subscriber::with_default(subscriber, || {
        tracing::debug!(target: "ellmgate_gateway::routes", "below the shipping level");
        tracing::info!(
            target: "ellmgate_gateway::routes",
            request_id = "r-9",
            prompt = "write my essay",
            api_key = "sk-live",
            status = 502u64,
            "provider failed with Bearer abcdefghijklmnopqrstuvwxyz0123456789ABCD"
        );
        tracing::info!(target: "hyper::proto", "transport noise");
    });
    let records = drain(&shipper);
    assert_eq!(records.len(), 1);
    let record = &records[0];
    assert_eq!(record.service, "gateway");
    assert_eq!(record.request_id.as_deref(), Some("r-9"));
    assert!(!record
        .message
        .contains("abcdefghijklmnopqrstuvwxyz0123456789"));
    assert!(!record.attributes.contains_key("prompt"));
    assert!(!record.attributes.contains_key("api_key"));
    assert_eq!(record.attributes.get("status"), Some(&Value::from(502u64)));
}

#[test]
fn captures_nothing_while_unconfigured() {
    let shipper = LogShipper::new(ShipperOptions::default());
    let subscriber = tracing_subscriber::registry().with(shipper.layer());
    tracing::subscriber::with_default(
        subscriber,
        || tracing::error!(target: "ellmgate_gateway::routes", "dropped"),
    );
    assert!(drain(&shipper).is_empty());
}
