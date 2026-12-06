use super::*;
use crate::web::extract::MAX_PARSE_DEPTH;

fn deeply_nested_page(depth: usize) -> String {
    format!(
        "<html><head><title>Deep</title></head><body>{}{}Buried words{}</body></html>",
        "<i></i>".repeat(20_001),
        "<div>".repeat(depth),
        "</div>".repeat(depth)
    )
}

#[test]
fn a_job_header_and_body_round_trip_through_the_framing() {
    let job = ExtractionJob::Html {
        url: String::from("https://example.com/"),
        format: FetchFormat::Markdown,
    };
    let mut framed = serde_json::to_vec(&job).unwrap();
    framed.push(b'\n');
    framed.extend_from_slice(b"<p>body\nwith newline</p>");
    let (parsed, body) = split_job(&framed).unwrap();
    assert_eq!(parsed, job);
    assert_eq!(body, b"<p>body\nwith newline</p>");
}

#[test]
fn a_frame_without_a_header_is_rejected() {
    assert!(split_job(b"no header here").is_none());
    assert!(split_job(b"{\"kind\":\"exe\"}\nbody").is_none());
}

#[test]
fn a_pathologically_nested_page_is_read_as_plain_text_without_recursing() {
    let html = deeply_nested_page(MAX_PARSE_DEPTH * 20);
    let job = ExtractionJob::Html {
        url: String::from("https://deep.example/"),
        format: FetchFormat::Markdown,
    };
    let encoded = perform_job(&job, html.as_bytes()).unwrap();
    let page: ExtractedPage = serde_json::from_slice(&encoded).unwrap();
    assert!(page.content.contains("Buried words"), "{}", page.content);
    assert_eq!(page.title.as_deref(), Some("Deep"));
}

#[tokio::test]
async fn in_process_extraction_is_abandoned_at_the_deadline() {
    let slots = Semaphore::new(1);
    let outcome: Result<(), WorkerFailure> =
        run_in_process_with(&slots, Duration::from_millis(20), || {
            std::thread::sleep(Duration::from_millis(500));
            Ok(())
        })
        .await;
    assert_eq!(outcome, Err(WorkerFailure::TimedOut));
}

#[tokio::test]
async fn extraction_waits_for_a_free_slot_and_the_wait_counts_towards_the_deadline() {
    let slots = Semaphore::new(1);
    let held = slots.acquire().await.unwrap();
    let blocked: Result<u8, WorkerFailure> =
        run_in_process_with(&slots, Duration::from_millis(50), || Ok(1)).await;
    assert_eq!(blocked, Err(WorkerFailure::TimedOut));
    drop(held);
    let admitted: Result<u8, WorkerFailure> =
        run_in_process_with(&slots, Duration::from_secs(5), || Ok(2)).await;
    assert_eq!(admitted, Ok(2));
}

#[tokio::test]
async fn the_shared_extraction_pool_admits_at_most_four_workers() {
    let slots = Semaphore::new(MAX_CONCURRENT_EXTRACTIONS);
    let running = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let peak = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let tasks = (0..12).map(|_| {
        let running = running.clone();
        let peak = peak.clone();
        run_in_process_with(&slots, Duration::from_secs(10), move || {
            let now = running.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
            peak.fetch_max(now, std::sync::atomic::Ordering::SeqCst);
            std::thread::sleep(Duration::from_millis(40));
            running.fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
            Ok(())
        })
    });
    let outcomes = futures::future::join_all(tasks).await;
    assert!(outcomes.iter().all(Result::is_ok));
    assert_eq!(MAX_CONCURRENT_EXTRACTIONS, 4);
    assert!(peak.load(std::sync::atomic::Ordering::SeqCst) <= MAX_CONCURRENT_EXTRACTIONS);
    assert_eq!(
        extraction_slots().available_permits(),
        MAX_CONCURRENT_EXTRACTIONS
    );
}

#[tokio::test]
async fn a_missing_worker_program_is_reported_as_unavailable() {
    let outcome: Result<ExtractedPage, WorkerFailure> = run_in_worker(
        Path::new("/nonexistent/ellmgate-gateway"),
        &ExtractionJob::Html {
            url: String::from("https://example.com/"),
            format: FetchFormat::Text,
        },
        b"<p>x</p>".to_vec(),
        EXTRACTION_TIMEOUT,
    )
    .await;
    assert_eq!(outcome, Err(WorkerFailure::ReaderUnavailable));
}
