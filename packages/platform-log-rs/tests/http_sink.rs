#![cfg(feature = "http-sink")]

mod sink_support;

use std::sync::{Arc, Mutex};
use std::time::Duration;

use ellmgate_platform_log::ship::{LogShipper, Proof, ShipperOptions};
use sink_support::{destination, options, queue_lines, shipper, statuses, wait_for};
use tokio::net::TcpListener;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn batches_and_retries_after_a_server_error() {
    let (endpoint, captured) = statuses(vec![500, 202, 202]).await;
    let shipper = shipper(endpoint, 3);
    queue_lines(&shipper, 5);
    let worker = shipper.spawn_worker();
    wait_for(&captured, 3, Duration::from_secs(5)).await;
    worker.abort();

    let requests = captured.lock().expect("lock").clone();
    assert!(
        requests.len() >= 3,
        "expected 3 requests, got {}",
        requests.len()
    );
    assert!(requests.iter().all(|request| request
        .header("authorization")
        .is_some_and(|value| value == "Bearer svc-token-123")));
    assert!(requests[0].head.starts_with("POST /logs"));

    assert_eq!(requests[0].json(), requests[1].json());
    assert_eq!(requests[0].entries(), 3);
    let first = requests[0].json();
    assert_eq!(first["entries"][0]["message"], "line 0");
    assert_eq!(first["entries"][0]["service"], "gateway");
    assert_eq!(first["entries"][0]["level"], "info");

    assert_eq!(requests[2].messages(), vec!["line 3", "line 4"]);
    assert_eq!(shipper.dropped(), 0);
    assert_eq!(shipper.queued(), 0);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn flush_delivers_queued_lines_without_a_worker() {
    let (endpoint, captured) = statuses(vec![202, 202]).await;
    let shipper = shipper(endpoint, 3);
    queue_lines(&shipper, 4);

    let drained = shipper.flush(Duration::from_secs(5)).await;

    assert!(drained);
    assert_eq!(shipper.queued(), 0);
    let delivered: usize = captured
        .lock()
        .expect("lock")
        .iter()
        .map(sink_support::Captured::entries)
        .sum();
    assert_eq!(delivered, 4);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn flush_reports_failure_when_the_server_keeps_failing() {
    let (endpoint, _captured) = statuses(vec![503, 503, 503]).await;
    let shipper = shipper(endpoint, 10);
    queue_lines(&shipper, 2);

    let drained = shipper.flush(Duration::from_secs(5)).await;

    assert!(!drained);
    assert_eq!(shipper.queued(), 2);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn flush_gives_up_at_its_limit_and_keeps_the_batch_for_a_retry() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let address = listener.local_addr().expect("address");
    tokio::spawn(async move {
        let mut held = Vec::new();
        while let Ok((stream, _)) = listener.accept().await {
            held.push(stream);
        }
    });
    let shipper = shipper(format!("http://{address}/logs"), 10);
    queue_lines(&shipper, 2);
    let started = std::time::Instant::now();

    let drained = shipper.flush(Duration::from_millis(200)).await;

    assert!(!drained);
    assert!(started.elapsed() < Duration::from_secs(2));
    assert_eq!(shipper.queued(), 2);
    assert_eq!(shipper.dropped(), 0);
}

#[tokio::test]
async fn flush_of_a_disabled_shipper_is_immediate() {
    let shipper = LogShipper::new(ShipperOptions::default());
    assert!(shipper.flush(Duration::from_secs(5)).await);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn each_request_carries_fresh_proof_headers_signed_for_the_bearer() {
    let (endpoint, captured) = statuses(vec![202]).await;
    let seen = Arc::new(Mutex::new(Vec::new()));
    let record = seen.clone();
    let shipper = LogShipper::new(options(10));
    shipper.configure(Some(destination(
        endpoint,
        Some(Arc::new(move |bearer: secrecy::SecretString| {
            use secrecy::ExposeSecret;
            record
                .lock()
                .expect("lock")
                .push(bearer.expose_secret().to_string());
            Box::pin(async {
                Some(Proof {
                    headers: vec![(
                        String::from("x-ellmgate-device-nonce"),
                        String::from("fresh-nonce"),
                    )],
                    on_refusal: None,
                })
            })
        })),
    )));
    queue_lines(&shipper, 1);

    assert!(shipper.flush(Duration::from_secs(5)).await);
    let requests = captured.lock().expect("lock").clone();
    assert_eq!(requests.len(), 1);
    assert_eq!(
        requests[0].header("x-ellmgate-device-nonce").as_deref(),
        Some("fresh-nonce")
    );
    assert_eq!(
        *seen.lock().expect("lock"),
        vec![String::from("svc-token-123")]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn nothing_is_sent_while_no_proof_can_be_made() {
    let (endpoint, captured) = statuses(vec![202]).await;
    let shipper = LogShipper::new(options(10));
    shipper.configure(Some(destination(
        endpoint,
        Some(Arc::new(|_bearer: secrecy::SecretString| {
            Box::pin(async { None })
        })),
    )));
    queue_lines(&shipper, 2);

    assert!(!shipper.flush(Duration::from_millis(300)).await);
    assert!(captured.lock().expect("lock").is_empty());
    assert_eq!(shipper.queued(), 2);
}
