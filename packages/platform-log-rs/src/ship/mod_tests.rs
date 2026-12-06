use super::*;
use std::collections::BTreeMap;

fn record() -> ShippedLog {
    ShippedLog {
        occurred_at: String::from("t"),
        level: "info",
        message: String::from("m"),
        service: String::from("s"),
        request_id: None,
        trace_id: None,
        session_id: None,
        attributes: BTreeMap::new(),
    }
}

fn destination() -> Destination {
    Destination {
        endpoint: String::from("http://127.0.0.1:1/logs"),
        service: String::from("svc"),
        client: String::from("engine/0.1.0; api=1; rev=1"),
        bearer: Arc::new(|| Some(secrecy::SecretString::from("t"))),
        proof: None,
    }
}

#[test]
fn enqueue_is_inert_until_configured() {
    let shipper = LogShipper::new(ShipperOptions::default());
    shipper.enqueue(record());
    assert_eq!(shipper.queued(), 0);
    shipper.configure(Some(destination()));
    shipper.enqueue(record());
    assert_eq!(shipper.queued(), 1);
}

#[test]
fn disabling_clears_the_queue() {
    let shipper = LogShipper::new(ShipperOptions::default());
    shipper.configure(Some(destination()));
    shipper.enqueue(record());
    shipper.configure(None);
    assert_eq!(shipper.queued(), 0);
    assert!(!shipper.is_enabled());
}

#[test]
fn overflow_increments_the_drop_counter() {
    let shipper = LogShipper::new(ShipperOptions {
        capacity: 2,
        ..ShipperOptions::default()
    });
    shipper.configure(Some(destination()));
    for _ in 0..5 {
        shipper.enqueue(record());
    }
    assert_eq!(shipper.queued(), 2);
    assert_eq!(shipper.dropped(), 3);
}

#[test]
fn parses_levels_with_info_default() {
    assert_eq!(parse_level(None), LevelFilter::INFO);
    assert_eq!(parse_level(Some("WARN")), LevelFilter::WARN);
    assert_eq!(parse_level(Some("bogus")), LevelFilter::INFO);
    assert_eq!(parse_level(Some("error")), LevelFilter::ERROR);
}

#[test]
fn disabling_clears_pending_batches_too() {
    let shipper = LogShipper::new(ShipperOptions::default());
    shipper.configure(Some(destination()));
    shipper.enqueue(record());
    assert!(worker::stage_next(&shipper).is_some());
    assert_eq!(shipper.queued(), 1);
    shipper.configure(None);
    assert_eq!(shipper.queued(), 0);
}

#[test]
fn the_batch_size_never_exceeds_the_ingest_entry_limit() {
    let shipper = LogShipper::new(ShipperOptions {
        batch_size: 10_000,
        ..ShipperOptions::default()
    });
    assert_eq!(shipper.batch_size(), MAX_ENTRIES);
}

#[test]
fn the_destination_debug_output_hides_credentials() {
    let rendered = format!("{:?}", destination());
    assert!(rendered.contains("engine/0.1.0"));
    assert!(!rendered.contains("SecretString"));
}
