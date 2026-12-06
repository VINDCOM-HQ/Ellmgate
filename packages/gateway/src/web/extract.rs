use dom_smoothie::{Config, Readability, TextMode};
use serde::{Deserialize, Serialize};

use crate::web::error::{FetchFailure, WebError};
use crate::web::fetch::{FetchedPage, MAX_BODY_BYTES};
use crate::web::pdf::{PDF_EXTRACT_TIMEOUT, PdfFailure, read_pdf, render_pdf_text};
use crate::web::structured::supplement_thin_content;
use crate::web::text::{collapse_whitespace, html_to_plain_text, strip_tags, tidy_lines};
use crate::web::worker::extract_isolated_html;
use ellmgate_gateway_api::web::FetchFormat;

const MAX_READABILITY_ELEMENTS: usize = 20_000;
pub const MAX_PARSE_DEPTH: usize = 256;
const VOID_ELEMENTS: [&str; 14] = [
    "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source",
    "track", "wbr",
];
const RAW_TEXT_ELEMENTS: [&str; 6] = ["script", "style", "textarea", "title", "xmp", "plaintext"];
const SIBLING_CLOSING_ELEMENTS: [&str; 9] = [
    "p", "li", "dt", "dd", "tr", "td", "th", "option", "optgroup",
];
const FOREIGN_ROOTS: [&str; 2] = ["svg", "math"];
const SKIPPED_MARKDOWN_TAGS: [&str; 8] = [
    "script", "style", "noscript", "template", "svg", "iframe", "head", "form",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PageKind {
    Html,
    Text,
    Pdf,
    Binary,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExtractedPage {
    pub title: Option<String>,
    pub content: String,
}

fn media_type(content_type: &str) -> String {
    content_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase()
}

fn looks_like_html(bytes: &[u8]) -> bool {
    let head: String = String::from_utf8_lossy(&bytes[..bytes.len().min(1024)])
        .trim_start()
        .chars()
        .take(200)
        .collect::<String>()
        .to_ascii_lowercase();
    head.starts_with("<!doctype html") || head.starts_with("<html") || head.contains("<head")
}

fn looks_like_pdf(bytes: &[u8]) -> bool {
    bytes.trim_ascii_start().starts_with(b"%PDF-")
}

pub fn classify(content_type: &str, bytes: &[u8]) -> PageKind {
    let media = media_type(content_type);
    if media == "application/pdf" || media == "application/x-pdf" {
        return PageKind::Pdf;
    }
    if media == "text/html" || media == "application/xhtml+xml" {
        return PageKind::Html;
    }
    if media.starts_with("text/")
        || media == "application/json"
        || media == "application/xml"
        || media == "application/javascript"
        || media == "application/ecmascript"
        || media == "application/x-ndjson"
        || media == "application/yaml"
        || media == "application/x-yaml"
        || media == "application/toml"
        || media.ends_with("+json")
        || media.ends_with("+xml")
    {
        return PageKind::Text;
    }
    if looks_like_pdf(bytes) {
        return PageKind::Pdf;
    }
    if media.is_empty() {
        if looks_like_html(bytes) {
            return PageKind::Html;
        }
        if std::str::from_utf8(bytes).is_ok() {
            return PageKind::Text;
        }
    }
    PageKind::Binary
}

fn html_title(html: &str) -> Option<String> {
    let lower = html.to_ascii_lowercase();
    let start = lower.find("<title")?;
    let open_end = lower[start..].find('>')? + start + 1;
    let close = lower[open_end..].find("</title")? + open_end;
    let title = strip_tags(&html[open_end..close]);
    (!title.is_empty()).then_some(title)
}

fn markdown_of(html: &str) -> String {
    let converter = htmd::HtmlToMarkdown::builder()
        .skip_tags(SKIPPED_MARKDOWN_TAGS.to_vec())
        .build();
    converter
        .convert(html)
        .map(|markdown| tidy_lines(&markdown))
        .unwrap_or_else(|_| html_to_plain_text(html))
}

fn readable_article(html: &str, url: &str) -> Option<(Option<String>, String, String)> {
    let config = Config {
        max_elements_to_parse: MAX_READABILITY_ELEMENTS,
        text_mode: TextMode::Formatted,
        ..Default::default()
    };
    let mut readability = Readability::new(html, Some(url), Some(config)).ok()?;
    let article = readability.parse().ok()?;
    let text = tidy_lines(&article.text_content);
    if text.is_empty() {
        return None;
    }
    let title = Some(collapse_whitespace(&article.title)).filter(|title| !title.is_empty());
    Some((title, article.content.to_string(), text))
}

struct TagToken<'a> {
    name: &'a str,
    closing: bool,
    self_closing: bool,
    end: usize,
}

fn tag_name_end(bytes: &[u8], start: usize) -> usize {
    bytes[start..]
        .iter()
        .position(|byte| !(byte.is_ascii_alphanumeric() || *byte == b'-' || *byte == b':'))
        .map_or(bytes.len(), |offset| start + offset)
}

fn tag_at(html: &str, open: usize) -> Option<TagToken<'_>> {
    let bytes = html.as_bytes();
    let mut cursor = open + 1;
    let closing = bytes.get(cursor) == Some(&b'/');
    if closing {
        cursor += 1;
    }
    if !bytes.get(cursor).is_some_and(u8::is_ascii_alphabetic) {
        return None;
    }
    let name_end = tag_name_end(bytes, cursor);
    let close = bytes[name_end..]
        .iter()
        .position(|byte| *byte == b'>')
        .map_or(bytes.len(), |offset| name_end + offset);
    let self_closing = close > name_end && bytes.get(close - 1) == Some(&b'/');
    Some(TagToken {
        name: &html[cursor..name_end],
        closing,
        self_closing,
        end: (close + 1).min(bytes.len()),
    })
}

fn skip_markup_declaration(html: &str, open: usize) -> Option<usize> {
    let rest = &html[open..];
    if rest.starts_with("<!--") {
        return Some(rest.find("-->").map_or(html.len(), |end| open + end + 3));
    }
    if rest.starts_with("<!") || rest.starts_with("<?") {
        return Some(rest.find('>').map_or(html.len(), |end| open + end + 1));
    }
    None
}

fn raw_text_end(lowered: &str, from: usize, name: &str) -> usize {
    lowered[from..]
        .find(&format!("</{name}"))
        .map_or(lowered.len(), |offset| from + offset)
}

pub fn nesting_exceeds(html: &str, limit: usize) -> bool {
    let lowered = html.to_ascii_lowercase();
    let mut open_counts: std::collections::HashMap<String, usize> =
        std::collections::HashMap::new();
    let mut depth = 0usize;
    let mut foreign = 0usize;
    let mut cursor = 0usize;
    while let Some(offset) = lowered[cursor..].find('<') {
        let open = cursor + offset;
        if let Some(next) = skip_markup_declaration(&lowered, open) {
            cursor = next;
            continue;
        }
        let Some(tag) = tag_at(&lowered, open) else {
            cursor = open + 1;
            continue;
        };
        cursor = tag.end;
        let name = tag.name;
        if tag.closing {
            if let Some(count) = open_counts.get_mut(name).filter(|count| **count > 0) {
                *count -= 1;
                depth = depth.saturating_sub(1);
                if FOREIGN_ROOTS.contains(&name) {
                    foreign = foreign.saturating_sub(1);
                }
            }
            continue;
        }
        if VOID_ELEMENTS.contains(&name) || (foreign > 0 && tag.self_closing) {
            continue;
        }
        if RAW_TEXT_ELEMENTS.contains(&name) {
            cursor = raw_text_end(&lowered, cursor, name);
            continue;
        }
        let count = open_counts.entry(name.to_string()).or_insert(0);
        if SIBLING_CLOSING_ELEMENTS.contains(&name) && *count > 0 {
            continue;
        }
        *count += 1;
        depth += 1;
        if FOREIGN_ROOTS.contains(&name) {
            foreign += 1;
        }
        if depth > limit {
            return true;
        }
    }
    false
}

pub fn plain_text_page(html: &str) -> ExtractedPage {
    ExtractedPage {
        title: html_title(html),
        content: supplement_thin_content(html, &html_to_plain_text(html)),
    }
}

pub fn extract_html(html: &str, url: &str, format: FetchFormat) -> ExtractedPage {
    let fallback_title = html_title(html);
    if format == FetchFormat::Html {
        return ExtractedPage {
            title: fallback_title,
            content: html.to_string(),
        };
    }
    if nesting_exceeds(html, MAX_PARSE_DEPTH) {
        return plain_text_page(html);
    }
    let page = match readable_article(html, url) {
        Some((title, article_html, article_text)) => ExtractedPage {
            title: title.or(fallback_title),
            content: match format {
                FetchFormat::Markdown => markdown_of(&article_html),
                _ => article_text,
            },
        },
        None => ExtractedPage {
            title: fallback_title,
            content: match format {
                FetchFormat::Markdown => markdown_of(html),
                _ => html_to_plain_text(html),
            },
        },
    };
    ExtractedPage {
        content: supplement_thin_content(html, &page.content),
        ..page
    }
}

pub fn extract_page(page: &FetchedPage, format: FetchFormat) -> Result<ExtractedPage, WebError> {
    match classify(&page.content_type, &page.bytes) {
        PageKind::Html => Ok(extract_html(
            &String::from_utf8_lossy(&page.bytes),
            page.final_url.as_str(),
            format,
        )),
        PageKind::Text => Ok(ExtractedPage {
            title: None,
            content: String::from_utf8_lossy(&page.bytes).into_owned(),
        }),
        PageKind::Pdf | PageKind::Binary => {
            let media = media_type(&page.content_type);
            let failure = WebError::fetch_failed(FetchFailure::NotText);
            Err(if media.is_empty() {
                failure
            } else {
                failure.with_media_type(&media)
            })
        }
    }
}

fn pdf_failure(failure: PdfFailure, truncated: bool) -> WebError {
    match failure {
        PdfFailure::Unreadable if truncated => WebError::fetch_failed(FetchFailure::PdfTooLarge)
            .with_maximum(u64::try_from(MAX_BODY_BYTES).unwrap_or(u64::MAX)),
        PdfFailure::Unreadable => WebError::fetch_failed(FetchFailure::PdfUnreadable),
        PdfFailure::TimedOut => WebError::fetch_failed(FetchFailure::PdfTimeout)
            .with_maximum(PDF_EXTRACT_TIMEOUT.as_secs()),
        PdfFailure::ReaderUnavailable => WebError::fetch_failed(FetchFailure::PdfReaderUnavailable),
    }
}

async fn extract_pdf_page(
    page: FetchedPage,
    format: FetchFormat,
) -> Result<ExtractedPage, WebError> {
    if format == FetchFormat::Html {
        return Err(WebError::invalid(
            "format",
            "This page is a PDF, which has no HTML form. Fetch it with the markdown or text format instead.",
        ));
    }
    let text = read_pdf(page.bytes)
        .await
        .map_err(|failure| pdf_failure(failure, page.truncated))?;
    Ok(ExtractedPage {
        title: None,
        content: render_pdf_text(&text),
    })
}

async fn extract_html_page(page: FetchedPage, format: FetchFormat) -> ExtractedPage {
    let fallback_source = page.bytes.clone();
    match extract_isolated_html(page.bytes, page.final_url.to_string(), format).await {
        Ok(extracted) => extracted,
        Err(failure) => {
            tracing::debug!(
                ?failure,
                "isolated page extraction failed; using the plain text reader"
            );
            tokio::task::spawn_blocking(move || {
                plain_text_page(&String::from_utf8_lossy(&fallback_source))
            })
            .await
            .unwrap_or_else(|_| ExtractedPage {
                title: None,
                content: String::new(),
            })
        }
    }
}

pub async fn extract_page_blocking(
    page: FetchedPage,
    format: FetchFormat,
) -> Result<ExtractedPage, WebError> {
    match classify(&page.content_type, &page.bytes) {
        PageKind::Pdf => extract_pdf_page(page, format).await,
        PageKind::Html if format != FetchFormat::Html => Ok(extract_html_page(page, format).await),
        _ => tokio::task::spawn_blocking(move || extract_page(&page, format))
            .await
            .map_err(|_| WebError::fetch_failed(FetchFailure::FetchFailed))?,
    }
}

#[cfg(test)]
#[path = "extract_tests.rs"]
mod tests;
