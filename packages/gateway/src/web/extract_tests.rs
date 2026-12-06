use axum::http::StatusCode;

use super::*;
use crate::web::pdf::tests::pdf_with_pages;

const ARTICLE: &str = r#"<!doctype html><html><head><title>Rust ownership explained</title><script>track()</script></head>
<body><nav><a href="/">Home</a> <a href="/about">About</a></nav>
<article><h1>Rust ownership explained</h1>
<p>Ownership is a set of rules that govern how a Rust program manages memory. Every value has a single owner, and the value is dropped when the owner goes out of scope. This keeps memory safe without a garbage collector.</p>
<p>Borrowing lets code refer to a value without taking ownership. References must always be valid, and the borrow checker enforces this at compile time so that dangling pointers never happen.</p>
<p>Moves transfer ownership between variables. After a move the original binding can no longer be used, which prevents double frees and use after free errors in a way that costs nothing at run time.</p>
<p>Read more in <a href="https://doc.rust-lang.org/book/">the book</a>.</p>
</article><footer>Copyright</footer></body></html>"#;

fn page(content_type: &str, body: &[u8]) -> FetchedPage {
    FetchedPage {
        final_url: reqwest::Url::parse("https://blog.example/ownership").unwrap(),
        content_type: content_type.to_string(),
        bytes: body.to_vec(),
        truncated: false,
    }
}

#[test]
fn classification_covers_html_text_and_binary() {
    assert_eq!(classify("text/html; charset=utf-8", b""), PageKind::Html);
    assert_eq!(classify("application/xhtml+xml", b""), PageKind::Html);
    assert_eq!(classify("text/plain", b""), PageKind::Text);
    assert_eq!(classify("application/json", b""), PageKind::Text);
    assert_eq!(classify("application/ld+json", b""), PageKind::Text);
    assert_eq!(classify("application/pdf", b"%PDF"), PageKind::Pdf);
    assert_eq!(
        classify("application/octet-stream", b"%PDF-1.7\n"),
        PageKind::Pdf
    );
    assert_eq!(classify("", b"\n%PDF-1.4\n"), PageKind::Pdf);
    assert_eq!(classify("text/html", b"%PDF-1.4"), PageKind::Html);
    assert_eq!(classify("image/png", b""), PageKind::Binary);
    assert_eq!(classify("", b"<!DOCTYPE html><html>"), PageKind::Html);
    assert_eq!(classify("", b"plain words"), PageKind::Text);
    assert_eq!(classify("", &[0xff, 0xfe, 0x00, 0x81]), PageKind::Binary);
}

#[test]
fn markdown_keeps_the_article_and_drops_navigation_and_scripts() {
    let extracted = extract_page(
        &page("text/html", ARTICLE.as_bytes()),
        FetchFormat::Markdown,
    )
    .unwrap();
    assert_eq!(extracted.title.as_deref(), Some("Rust ownership explained"));
    assert!(extracted.content.contains("Ownership is a set of rules"));
    assert!(
        extracted
            .content
            .contains("[the book](https://doc.rust-lang.org/book/)")
    );
    assert!(!extracted.content.contains("track()"));
    assert!(!extracted.content.contains("About"));
}

#[test]
fn text_format_is_plain_text() {
    let extracted =
        extract_page(&page("text/html", ARTICLE.as_bytes()), FetchFormat::Text).unwrap();
    assert!(
        extracted
            .content
            .contains("Borrowing lets code refer to a value")
    );
    assert!(!extracted.content.contains('<'));
    assert!(!extracted.content.contains("]("));
}

#[test]
fn html_format_returns_the_raw_document() {
    let extracted =
        extract_page(&page("text/html", ARTICLE.as_bytes()), FetchFormat::Html).unwrap();
    assert_eq!(extracted.content, ARTICLE);
}

#[test]
fn a_page_without_an_article_falls_back_to_the_whole_body() {
    let html =
        "<html><head><title>Tiny</title></head><body><div>Just a short line.</div></body></html>";
    let extracted = extract_page(&page("text/html", html.as_bytes()), FetchFormat::Text).unwrap();
    assert!(extracted.content.contains("Just a short line."));
    assert_eq!(extracted.title.as_deref(), Some("Tiny"));
}

#[test]
fn text_types_pass_through_unchanged() {
    let extracted = extract_page(
        &page("application/json", br#"{"a":1}"#),
        FetchFormat::Markdown,
    )
    .unwrap();
    assert_eq!(extracted.content, r#"{"a":1}"#);
    assert!(extracted.title.is_none());
}

#[test]
fn binary_types_are_refused_with_a_clear_message() {
    let error = extract_page(&page("image/png", b"\x89PNG"), FetchFormat::Markdown).unwrap_err();
    assert_eq!(error.status(), StatusCode::BAD_GATEWAY);
    assert_eq!(error.reason(), Some("not_text"));
    assert_eq!(error.details()["mediaType"], "image/png");
    assert_eq!(error.message(), crate::web::error::FETCH_FAILED_MESSAGE);
}

#[tokio::test]
async fn pdfs_are_read_as_text_for_markdown_and_text_formats() {
    let bytes = pdf_with_pages(&["Quarterly results were strong"]);
    for format in [FetchFormat::Markdown, FetchFormat::Text] {
        let extracted = extract_page_blocking(page("application/pdf", &bytes), format)
            .await
            .unwrap();
        assert!(extracted.content.contains("Quarterly results were strong"));
        assert!(extracted.title.is_none());
    }
    let sniffed =
        extract_page_blocking(page("application/octet-stream", &bytes), FetchFormat::Text)
            .await
            .unwrap();
    assert!(sniffed.content.contains("Quarterly results were strong"));
}

#[tokio::test]
async fn pdfs_have_no_html_form() {
    let bytes = pdf_with_pages(&["Anything"]);
    let error = extract_page_blocking(page("application/pdf", &bytes), FetchFormat::Html)
        .await
        .unwrap_err();
    assert_eq!(error.status(), StatusCode::BAD_REQUEST);
    assert_eq!(error.code(), "invalid_request");
    assert_eq!(error.details()["issues"][0]["path"], "format");
}

#[tokio::test]
async fn a_corrupt_pdf_is_a_clean_bad_gateway_error() {
    let error = extract_page_blocking(
        page(
            "application/pdf",
            b"%PDF-1.7\n1 0 obj << /Type /Catalog /Pages 9 0 R",
        ),
        FetchFormat::Markdown,
    )
    .await
    .unwrap_err();
    assert_eq!(error.status(), StatusCode::BAD_GATEWAY);
    assert_eq!(error.message(), crate::web::error::FETCH_FAILED_MESSAGE);
    assert_eq!(error.reason(), Some("pdf_unreadable"));
    assert!(!format!("{:?}", error.details()).contains("blog.example"));
}

#[tokio::test]
async fn a_truncated_pdf_explains_the_size_limit() {
    let mut fetched = page("application/pdf", b"%PDF-1.7\n1 0 obj");
    fetched.truncated = true;
    let error = extract_page_blocking(fetched, FetchFormat::Text)
        .await
        .unwrap_err();
    assert_eq!(error.status(), StatusCode::BAD_GATEWAY);
    assert_eq!(error.reason(), Some("pdf_too_large"));
    assert_eq!(error.details()["maximum"], 5 * 1024 * 1024);
}

#[test]
fn a_javascript_shell_falls_back_to_its_structured_summary() {
    let html = r#"<!doctype html><html><head><title>Store</title>
<meta name="description" content="Hand made ceramics from Hobart.">
<script type="application/ld+json">{"@type":"Product","name":"Speckled mug","description":"A 350 ml stoneware mug glazed in speckled white."}</script>
<script src="/bundle.js"></script></head><body><div id="root"></div></body></html>"#;
    for format in [FetchFormat::Markdown, FetchFormat::Text] {
        let extracted = extract_page(&page("text/html", html.as_bytes()), format).unwrap();
        assert!(
            extracted.content.contains("Speckled mug"),
            "{}",
            extracted.content
        );
        assert!(extracted.content.contains("A 350 ml stoneware mug"));
        assert!(
            extracted
                .content
                .contains("Hand made ceramics from Hobart.")
        );
        assert!(
            extracted
                .content
                .ends_with(crate::web::structured::SCRIPT_BUILT_NOTICE)
        );
    }
    let raw = extract_page(&page("text/html", html.as_bytes()), FetchFormat::Html).unwrap();
    assert_eq!(raw.content, html);
}

#[test]
fn full_articles_are_not_supplemented() {
    let extracted =
        extract_page(&page("text/html", ARTICLE.as_bytes()), FetchFormat::Text).unwrap();
    assert!(
        !extracted
            .content
            .contains(crate::web::structured::SCRIPT_BUILT_NOTICE)
    );
}

#[test]
fn the_nesting_scan_counts_open_elements_and_ignores_void_and_closed_ones() {
    assert!(!nesting_exceeds(ARTICLE, MAX_PARSE_DEPTH));
    assert!(nesting_exceeds(&"<div>".repeat(300), MAX_PARSE_DEPTH));
    assert!(!nesting_exceeds(
        &"<div></div>".repeat(5_000),
        MAX_PARSE_DEPTH
    ));
    assert!(!nesting_exceeds(
        &"<br><img src=x>".repeat(5_000),
        MAX_PARSE_DEPTH
    ));
    assert!(!nesting_exceeds(&"<li>item".repeat(5_000), MAX_PARSE_DEPTH));
    assert!(!nesting_exceeds(
        &format!("<svg>{}</svg>", "<path d=\"M0\"/>".repeat(5_000)),
        MAX_PARSE_DEPTH
    ));
    assert!(!nesting_exceeds(
        &format!("<script>{}</script>", "<div>".repeat(5_000)),
        MAX_PARSE_DEPTH
    ));
    assert!(!nesting_exceeds(
        &format!("<!-- {} -->", "<div>".repeat(5_000)),
        MAX_PARSE_DEPTH
    ));
}

#[test]
fn stray_closing_tags_do_not_hide_real_nesting() {
    assert!(nesting_exceeds(
        &"<div></span>".repeat(1_000),
        MAX_PARSE_DEPTH
    ));
    assert!(nesting_exceeds(&"<div/>".repeat(1_000), MAX_PARSE_DEPTH));
}

#[test]
fn a_page_nested_past_the_limit_is_read_with_the_plain_text_reader() {
    let html = format!(
        "<html><head><title>Deep</title></head><body>{}{}Buried words{}</body></html>",
        "<i></i>".repeat(20_001),
        "<div>".repeat(3_000),
        "</div>".repeat(3_000)
    );
    let markdown = extract_html(&html, "https://deep.example/", FetchFormat::Markdown);
    assert_eq!(markdown.title.as_deref(), Some("Deep"));
    assert!(markdown.content.contains("Buried words"));
    let text = extract_html(&html, "https://deep.example/", FetchFormat::Text);
    assert!(text.content.contains("Buried words"));
}

#[tokio::test]
async fn extraction_of_a_deep_page_through_the_blocking_path_does_not_crash() {
    let html = format!("{}Buried{}", "<div>".repeat(4_000), "</div>".repeat(4_000));
    let extracted =
        extract_page_blocking(page("text/html", html.as_bytes()), FetchFormat::Markdown)
            .await
            .unwrap();
    assert!(extracted.content.contains("Buried"));
}
