use super::*;

#[test]
fn the_client_setup_hook_shapes_the_shipping_client() {
    let calls = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let seen = calls.clone();
    let shipper = LogShipper::new(super::super::ShipperOptions {
        client_setup: Some(std::sync::Arc::new(
            move |builder: reqwest::ClientBuilder| {
                seen.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                builder.no_proxy()
            },
        )),
        ..super::super::ShipperOptions::default()
    });
    assert!(build_client(&shipper).is_some());
    assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 1);
}

#[test]
fn the_default_options_build_a_client_without_a_setup_hook() {
    let shipper = LogShipper::new(super::super::ShipperOptions::default());
    assert!(shipper.inner.options.client_setup.is_none());
    assert!(build_client(&shipper).is_some());
}

#[test]
fn classifies_statuses_and_codes() {
    assert_eq!(classify(200, None), Class::Accepted);
    assert_eq!(classify(202, None), Class::Accepted);
    assert_eq!(classify(400, None), Class::Split);
    assert_eq!(classify(413, None), Class::Split);
    assert_eq!(classify(401, None), Class::Refused);
    assert_eq!(classify(403, None), Class::Refused);
    assert_eq!(classify(409, Some(IN_PROGRESS_CODE)), Class::Retry);
    assert_eq!(
        classify(409, Some("idempotency_key_reused")),
        Class::Rejected
    );
    assert_eq!(classify(409, None), Class::Rejected);
    assert_eq!(classify(429, None), Class::Retry);
    assert_eq!(classify(500, None), Class::Retry);
    assert_eq!(classify(503, None), Class::Retry);
    assert_eq!(classify(404, None), Class::Rejected);
    assert_eq!(classify(302, None), Class::Rejected);
}

#[test]
fn waits_follow_the_pause() {
    assert_eq!(wait_for(Pause::Idle, 7), (Duration::ZERO, 0));
    let (wait, attempt) = wait_for(Pause::Backoff, 2);
    assert_eq!(attempt, 3);
    assert!(wait >= Duration::from_secs(2) && wait <= Duration::from_secs(4));
    assert_eq!(
        wait_for(Pause::After(Duration::from_secs(42)), 0),
        (Duration::from_secs(42), 1)
    );
    assert_eq!(
        wait_for(Pause::After(Duration::ZERO), 0).0,
        Duration::from_secs(1)
    );
    assert_eq!(wait_for(Pause::Hold, 0), (MAX_BACKOFF, BACKOFF_CAP_ATTEMPT));
    assert_eq!(
        wait_for(Pause::Backoff, BACKOFF_CAP_ATTEMPT).1,
        BACKOFF_CAP_ATTEMPT
    );
}
