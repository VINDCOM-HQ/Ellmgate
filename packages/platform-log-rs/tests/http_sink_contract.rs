#![cfg(feature = "http-sink")]
#![allow(clippy::expect_used)]

mod sink_support;

use std::sync::{Arc, Mutex};
use std::time::Duration;

use ellmgate_platform_log::ship::{
    LogShipper, Proof, ProofProvider, RefusalVerdict, ShippedLog, IN_PROGRESS_CODE, MAX_BATCH_BYTES,
};
use sink_support::{
    destination, mock_server, options, queue_lines, shipper, statuses, wait_for, Reply,
};
use tracing_subscriber::layer::SubscriberExt;

fn refusing_proof(verdict: RefusalVerdict, seen: Arc<Mutex<Vec<u16>>>) -> ProofProvider {
    Arc::new(move |_bearer: secrecy::SecretString| {
        let seen = seen.clone();
        Box::pin(async move {
            Some(Proof {
                headers: Vec::new(),
                on_refusal: Some(Box::new(move |response: reqwest::Response| {
                    seen.lock().expect("lock").push(response.status().as_u16());
                    Box::pin(async move { verdict })
                })),
            })
        })
    })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn every_request_identifies_the_client_and_correlates_while_the_key_stays_fixed() {
    let (endpoint, captured) = statuses(vec![503, 202]).await;
    let shipper = shipper(endpoint, 10);
    queue_lines(&shipper, 2);
    let worker = shipper.spawn_worker();
    wait_for(&captured, 2, Duration::from_secs(5)).await;
    worker.abort();

    let requests = captured.lock().expect("lock").clone();
    assert_eq!(requests.len(), 2);
    for request in &requests {
        assert_eq!(
            request.header("x-ellmgate-client").as_deref(),
            Some("gateway/0.1.0; api=1; rev=1")
        );
        assert_eq!(
            request.header("content-type").as_deref(),
            Some("application/json")
        );
        let id = request.header("x-request-id").expect("request id");
        assert_eq!(id.len(), 36);
        assert_eq!(id.as_bytes()[14], b'7');
    }
    let first_key = requests[0].header("idempotency-key").expect("key");
    assert_eq!(
        requests[1].header("idempotency-key").as_deref(),
        Some(first_key.as_str())
    );
    assert_ne!(
        requests[0].header("x-request-id"),
        requests[1].header("x-request-id")
    );
    assert_eq!(requests[0].body, requests[1].body);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_retry_waits_for_retry_after_instead_of_the_backoff() {
    let (endpoint, captured) = mock_server(vec![
        Reply::status(429).with("retry-after", "2"),
        Reply::status(202),
    ])
    .await;
    let shipper = shipper(endpoint, 10);
    queue_lines(&shipper, 1);
    let worker = shipper.spawn_worker();
    wait_for(&captured, 2, Duration::from_secs(6)).await;
    worker.abort();

    let requests = captured.lock().expect("lock").clone();
    assert_eq!(requests.len(), 2);
    let gap = requests[1].at.duration_since(requests[0].at);
    assert!(gap >= Duration::from_millis(1900), "{gap:?}");
    assert_eq!(shipper.queued(), 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_replay_still_in_progress_is_retried_with_the_same_key() {
    let (endpoint, captured) = mock_server(vec![
        Reply::status(409)
            .with("x-ellmgate-error-code", IN_PROGRESS_CODE)
            .with("retry-after", "1"),
        Reply::status(200),
    ])
    .await;
    let shipper = shipper(endpoint, 10);
    queue_lines(&shipper, 1);
    let worker = shipper.spawn_worker();
    wait_for(&captured, 2, Duration::from_secs(5)).await;
    worker.abort();

    let requests = captured.lock().expect("lock").clone();
    assert_eq!(requests.len(), 2);
    assert_eq!(
        requests[0].header("idempotency-key"),
        requests[1].header("idempotency-key")
    );
    assert_eq!(shipper.dropped(), 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_rejected_batch_is_split_so_good_records_still_arrive() {
    for refusal in [400, 413] {
        let (endpoint, captured) = statuses(vec![refusal]).await;
        let shipper = shipper(endpoint, 10);
        queue_lines(&shipper, 4);

        assert!(shipper.flush(Duration::from_secs(5)).await);

        let requests = captured.lock().expect("lock").clone();
        assert_eq!(requests.len(), 3, "{refusal}");
        assert_eq!(requests[0].entries(), 4);
        assert_eq!(requests[1].messages(), vec!["line 0", "line 1"]);
        assert_eq!(requests[2].messages(), vec!["line 2", "line 3"]);
        let keys: std::collections::BTreeSet<String> = requests
            .iter()
            .filter_map(|request| request.header("idempotency-key"))
            .collect();
        assert_eq!(keys.len(), 3);
        assert_eq!(shipper.dropped(), 0);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn only_the_bad_record_is_lost_when_it_is_refused_on_its_own() {
    let (endpoint, captured) = statuses(vec![400, 202, 400, 400, 202]).await;
    let shipper = shipper(endpoint, 10);
    queue_lines(&shipper, 4);

    assert!(shipper.flush(Duration::from_secs(5)).await);

    let requests = captured.lock().expect("lock").clone();
    let sizes: Vec<usize> = requests
        .iter()
        .map(sink_support::Captured::entries)
        .collect();
    assert_eq!(sizes, vec![4, 2, 2, 1, 1]);
    assert_eq!(shipper.dropped(), 1);
    assert_eq!(shipper.queued(), 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn batches_stay_inside_the_byte_budget() {
    let (endpoint, captured) = statuses(Vec::new()).await;
    let shipper = shipper(endpoint, 100);
    let subscriber = tracing_subscriber::registry().with(shipper.layer());
    tracing::subscriber::with_default(subscriber, || {
        for index in 0..100 {
            tracing::info!(index, "{}", "m".repeat(9000));
        }
    });

    assert!(shipper.flush(Duration::from_secs(10)).await);

    let requests = captured.lock().expect("lock").clone();
    assert!(requests.len() >= 2);
    assert!(requests
        .iter()
        .all(|request| request.body.len() <= MAX_BATCH_BYTES));
    let delivered: usize = requests.iter().map(sink_support::Captured::entries).sum();
    assert_eq!(delivered, 100);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_refused_device_hands_the_refusal_over_and_does_not_retry_the_batch() {
    for status in [401, 403] {
        let (endpoint, captured) = statuses(vec![status, 202]).await;
        let seen = Arc::new(Mutex::new(Vec::new()));
        let shipper = LogShipper::new(options(10));
        shipper.configure(Some(destination(
            endpoint,
            Some(refusing_proof(RefusalVerdict::Refused, seen.clone())),
        )));
        queue_lines(&shipper, 3);

        assert!(!shipper.flush(Duration::from_secs(5)).await);

        assert_eq!(captured.lock().expect("lock").len(), 1);
        assert_eq!(*seen.lock().expect("lock"), vec![status]);
        assert_eq!(shipper.dropped(), 3);
        assert_eq!(shipper.queued(), 0);
        assert!(shipper.is_enabled());
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_revoked_device_stops_shipping_until_it_is_configured_again() {
    let (endpoint, captured) = statuses(vec![403]).await;
    let seen = Arc::new(Mutex::new(Vec::new()));
    let shipper = LogShipper::new(options(2));
    shipper.configure(Some(destination(
        endpoint.clone(),
        Some(refusing_proof(RefusalVerdict::Revoked, seen.clone())),
    )));
    queue_lines(&shipper, 5);

    assert!(!shipper.flush(Duration::from_secs(5)).await);

    assert_eq!(captured.lock().expect("lock").len(), 1);
    assert_eq!(*seen.lock().expect("lock"), vec![403]);
    assert!(!shipper.is_enabled());
    assert_eq!(shipper.queued(), 0);
    assert_eq!(shipper.dropped(), 5);
    queue_lines(&shipper, 2);
    assert_eq!(shipper.queued(), 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_service_refusal_without_a_handler_drops_the_batch_once() {
    let (endpoint, captured) = statuses(vec![401, 202]).await;
    let shipper = shipper(endpoint, 10);
    queue_lines(&shipper, 2);

    assert!(!shipper.flush(Duration::from_secs(5)).await);

    assert_eq!(captured.lock().expect("lock").len(), 1);
    assert_eq!(shipper.dropped(), 2);
    assert!(shipper.is_enabled());
}

#[test]
fn shipped_records_are_plain_data() {
    fn assert_send<T: Send + Sync>() {}
    assert_send::<ShippedLog>();
}
