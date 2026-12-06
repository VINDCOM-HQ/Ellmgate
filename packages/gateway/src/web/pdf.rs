use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::Path;
use std::time::Duration;

use pdf_extract::{ConvertToFmt, Document, PlainTextOutput, output_doc_page};
use serde::{Deserialize, Serialize};

use crate::web::text::tidy_lines;
use crate::web::worker::{
    EXTRACTION_TIMEOUT, ExtractionJob, extract_isolated_pdf, extraction_slots, run_in_process_with,
    run_in_worker,
};

pub use crate::web::worker::WorkerFailure as PdfFailure;

pub const MAX_PDF_PAGES: u32 = 50;
pub const MAX_PDF_TEXT_CHARS: usize = 400_000;
pub const PDF_EXTRACT_TIMEOUT: Duration = EXTRACTION_TIMEOUT;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfText {
    pub pages: Vec<String>,
    pub page_count: u32,
    pub cut_short: bool,
}

struct CappedText {
    text: String,
    limit: usize,
    overflowed: bool,
}

impl std::fmt::Write for CappedText {
    fn write_str(&mut self, piece: &str) -> std::fmt::Result {
        let room = self.limit.saturating_sub(self.text.len());
        if piece.len() <= room {
            self.text.push_str(piece);
            return Ok(());
        }
        let cut = (0..=room)
            .rev()
            .find(|index| piece.is_char_boundary(*index))
            .unwrap_or(0);
        self.text.push_str(&piece[..cut]);
        self.overflowed = true;
        Err(std::fmt::Error)
    }
}

impl<'a> ConvertToFmt for &'a mut CappedText {
    type Writer = &'a mut CappedText;

    fn convert(self) -> Self::Writer {
        self
    }
}

fn page_text(document: &Document, page_number: u32, limit: usize) -> (String, bool) {
    let mut capped = CappedText {
        text: String::new(),
        limit,
        overflowed: false,
    };
    {
        let mut output = PlainTextOutput::new(&mut capped);
        let _ = output_doc_page(document, &mut output, page_number);
    }
    (tidy_lines(&capped.text), capped.overflowed)
}

pub fn read_pdf_text(bytes: &[u8]) -> Result<PdfText, PdfFailure> {
    let mut document = Document::load_mem(bytes).map_err(|_| PdfFailure::Unreadable)?;
    if document.is_encrypted() && document.decrypt("").is_err() {
        return Err(PdfFailure::Unreadable);
    }
    let page_numbers: Vec<u32> = document.get_pages().keys().copied().collect();
    let page_count = u32::try_from(page_numbers.len()).unwrap_or(u32::MAX);
    if page_count == 0 {
        return Err(PdfFailure::Unreadable);
    }
    let mut pages = Vec::new();
    let mut used = 0usize;
    let mut cut_short = page_count > MAX_PDF_PAGES;
    for page_number in page_numbers.into_iter().take(MAX_PDF_PAGES as usize) {
        let room = MAX_PDF_TEXT_CHARS.saturating_sub(used);
        if room == 0 {
            cut_short = true;
            break;
        }
        let (text, overflowed) = page_text(&document, page_number, room);
        used += text.len();
        pages.push(text);
        if overflowed {
            cut_short = true;
            break;
        }
    }
    Ok(PdfText {
        pages,
        page_count,
        cut_short,
    })
}

pub fn read_pdf_text_guarded(bytes: &[u8]) -> Result<PdfText, PdfFailure> {
    catch_unwind(AssertUnwindSafe(|| read_pdf_text(bytes))).unwrap_or(Err(PdfFailure::Unreadable))
}

pub async fn read_pdf_in_process(bytes: Vec<u8>, limit: Duration) -> Result<PdfText, PdfFailure> {
    run_in_process_with(extraction_slots(), limit, move || {
        read_pdf_text_guarded(&bytes)
    })
    .await
}

pub async fn read_pdf_in_worker(
    program: &Path,
    bytes: Vec<u8>,
    limit: Duration,
) -> Result<PdfText, PdfFailure> {
    run_in_worker(program, &ExtractionJob::Pdf, bytes, limit).await
}

pub async fn read_pdf(bytes: Vec<u8>) -> Result<PdfText, PdfFailure> {
    extract_isolated_pdf(bytes).await
}

pub fn render_pdf_text(text: &PdfText) -> String {
    let body = text
        .pages
        .iter()
        .map(|page| page.trim())
        .filter(|page| !page.is_empty())
        .collect::<Vec<_>>()
        .join("\n\n");
    let mut sections = Vec::new();
    if body.is_empty() {
        sections.push(String::from(
            "This PDF contains no extractable text. It may consist of scanned images.",
        ));
    } else {
        sections.push(body);
    }
    if text.cut_short {
        sections.push(format!(
            "Only part of this PDF was read: {} of its {} pages, up to {} characters.",
            text.pages.len(),
            text.page_count,
            MAX_PDF_TEXT_CHARS
        ));
    }
    sections.join("\n\n")
}

#[cfg(test)]
#[path = "pdf_tests.rs"]
pub(crate) mod tests;
