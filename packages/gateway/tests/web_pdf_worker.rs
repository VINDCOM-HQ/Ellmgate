use std::path::Path;

use ellmgate_gateway::web::pdf::{
    PDF_EXTRACT_TIMEOUT, PdfFailure, read_pdf_in_worker, render_pdf_text,
};
use ellmgate_gateway::web::pdf_fixture::pdf_with_pages;

fn gateway_binary() -> &'static Path {
    Path::new(env!("CARGO_BIN_EXE_ellmgate-gateway"))
}

#[tokio::test]
async fn the_isolated_worker_reads_a_pdf() {
    let bytes = pdf_with_pages(&["Isolated worker text", "Second page words"]);
    let text = read_pdf_in_worker(gateway_binary(), bytes, PDF_EXTRACT_TIMEOUT)
        .await
        .expect("the worker should read a valid PDF");
    assert_eq!(text.page_count, 2);
    let rendered = render_pdf_text(&text);
    assert!(rendered.contains("Isolated worker text"), "{rendered}");
    assert!(rendered.contains("Second page words"), "{rendered}");
}

#[tokio::test]
async fn the_isolated_worker_rejects_a_corrupt_pdf_without_harming_the_caller() {
    let outcome = read_pdf_in_worker(
        gateway_binary(),
        b"%PDF-1.7\n1 0 obj << /Type /Catalog /Pages 9 0 R".to_vec(),
        PDF_EXTRACT_TIMEOUT,
    )
    .await;
    assert_eq!(outcome, Err(PdfFailure::Unreadable));
}

#[tokio::test]
async fn the_isolated_worker_is_abandoned_at_the_deadline() {
    let bytes = pdf_with_pages(&["Slow"]);
    let outcome =
        read_pdf_in_worker(gateway_binary(), bytes, std::time::Duration::from_millis(1)).await;
    assert_eq!(outcome, Err(PdfFailure::TimedOut));
}
