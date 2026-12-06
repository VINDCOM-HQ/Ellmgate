use std::path::Path;
use std::time::Duration;

use ellmgate_gateway::web::extract::ExtractedPage;
use ellmgate_gateway::web::worker::{
    EXTRACTION_TIMEOUT, ExtractionJob, WorkerFailure, run_in_worker,
};
use ellmgate_gateway_api::web::FetchFormat;

fn gateway_binary() -> &'static Path {
    Path::new(env!("CARGO_BIN_EXE_ellmgate-gateway"))
}

fn html_job(format: FetchFormat) -> ExtractionJob {
    ExtractionJob::Html {
        url: String::from("https://deep.example/page"),
        format,
    }
}

fn deeply_nested_page(depth: usize) -> Vec<u8> {
    format!(
        "<html><head><title>Deep page</title></head><body>{}{}Words at the bottom{}</body></html>",
        "<i></i>".repeat(20_001),
        "<div>".repeat(depth),
        "</div>".repeat(depth)
    )
    .into_bytes()
}

#[tokio::test]
async fn the_isolated_worker_reads_an_ordinary_page_as_markdown() {
    let html = b"<html><head><title>Plain</title></head><body><article><h1>Heading</h1><p>Some ordinary words about Rust ownership and borrowing that make up an article body long enough to be readable.</p></article></body></html>".to_vec();
    let page: ExtractedPage = run_in_worker(
        gateway_binary(),
        &html_job(FetchFormat::Markdown),
        html,
        EXTRACTION_TIMEOUT,
    )
    .await
    .expect("the worker should read an ordinary page");
    assert!(page.content.contains("ordinary words"), "{}", page.content);
}

#[tokio::test]
async fn a_deeply_nested_page_no_longer_crashes_extraction() {
    let page: ExtractedPage = run_in_worker(
        gateway_binary(),
        &html_job(FetchFormat::Markdown),
        deeply_nested_page(20_000),
        EXTRACTION_TIMEOUT,
    )
    .await
    .expect("a deeply nested page should still yield text");
    assert!(
        page.content.contains("Words at the bottom"),
        "{}",
        page.content
    );
    assert_eq!(page.title.as_deref(), Some("Deep page"));
}

#[tokio::test]
async fn the_isolated_html_worker_is_abandoned_at_the_deadline() {
    let outcome: Result<ExtractedPage, WorkerFailure> = run_in_worker(
        gateway_binary(),
        &html_job(FetchFormat::Text),
        deeply_nested_page(2_000),
        Duration::from_millis(1),
    )
    .await;
    assert_eq!(outcome, Err(WorkerFailure::TimedOut));
}
