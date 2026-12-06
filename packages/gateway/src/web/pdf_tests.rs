use super::*;
pub(crate) use crate::web::pdf_fixture::pdf_with_pages;

#[test]
fn a_generated_pdf_yields_its_text() {
    let bytes = pdf_with_pages(&["Hello from the Ellmgate PDF reader"]);
    let text = read_pdf_text_guarded(&bytes).unwrap();
    assert_eq!(text.page_count, 1);
    assert!(!text.cut_short);
    assert!(
        render_pdf_text(&text).contains("Hello from the Ellmgate PDF reader"),
        "{text:?}"
    );
}

#[test]
fn pages_beyond_the_cap_are_not_read_and_the_cut_is_reported() {
    let labels: Vec<String> = (1..=MAX_PDF_PAGES + 2)
        .map(|page| format!("Page number {page}"))
        .collect();
    let refs: Vec<&str> = labels.iter().map(String::as_str).collect();
    let text = read_pdf_text_guarded(&pdf_with_pages(&refs)).unwrap();
    assert_eq!(text.page_count, MAX_PDF_PAGES + 2);
    assert_eq!(text.pages.len(), MAX_PDF_PAGES as usize);
    assert!(text.cut_short);
    let rendered = render_pdf_text(&text);
    assert!(rendered.contains(&format!("Page number {MAX_PDF_PAGES}")));
    assert!(!rendered.contains(&format!("Page number {}", MAX_PDF_PAGES + 1)));
    assert!(rendered.contains(&format!(
        "Only part of this PDF was read: {MAX_PDF_PAGES} of its {} pages",
        MAX_PDF_PAGES + 2
    )));
}

#[test]
fn corrupt_pdfs_fail_cleanly() {
    assert_eq!(
        read_pdf_text_guarded(b"%PDF-1.7\n1 0 obj << /Type /Catalog"),
        Err(PdfFailure::Unreadable)
    );
    assert_eq!(read_pdf_text_guarded(b""), Err(PdfFailure::Unreadable));
    let mut garbage = b"%PDF-1.4\n".to_vec();
    garbage.extend((0..4096u32).map(|index| (index.wrapping_mul(2_654_435_761) >> 24) as u8));
    assert_eq!(read_pdf_text_guarded(&garbage), Err(PdfFailure::Unreadable));
}

#[test]
fn an_image_only_pdf_says_there_is_no_text() {
    let text = PdfText {
        pages: vec![String::new()],
        page_count: 1,
        cut_short: false,
    };
    assert_eq!(
        render_pdf_text(&text),
        "This PDF contains no extractable text. It may consist of scanned images."
    );
}

#[test]
fn capped_text_stops_on_a_character_boundary() {
    use std::fmt::Write as _;
    let mut capped = CappedText {
        text: String::new(),
        limit: 4,
        overflowed: false,
    };
    assert!(capped.write_str("ab").is_ok());
    assert!(capped.write_str("cé").is_err());
    assert_eq!(capped.text, "abc");
    assert!(capped.overflowed);
}

#[tokio::test]
async fn a_missing_reader_program_is_reported_as_unavailable() {
    let outcome = read_pdf_in_worker(
        Path::new("/nonexistent/ellmgate-gateway"),
        pdf_with_pages(&["x"]),
        PDF_EXTRACT_TIMEOUT,
    )
    .await;
    assert_eq!(outcome, Err(PdfFailure::ReaderUnavailable));
}
