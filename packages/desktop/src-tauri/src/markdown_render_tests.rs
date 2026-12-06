use super::render_markdown;

#[test]
fn links_open_externally_without_an_opener() {
    let html = render_markdown("[docs](https://example.com/a \"Read me\")");
    assert!(html.contains(
        "<a class=\"external-link\" target=\"_blank\" rel=\"noopener noreferrer\" href=\"https://example.com/a\" title=\"Read me\">docs</a>"
    ));
}

#[test]
fn bare_urls_become_external_links() {
    let html = render_markdown("see https://example.com now");
    assert!(html.contains(
        "<a class=\"external-link\" target=\"_blank\" rel=\"noopener noreferrer\" href=\"https://example.com\">https://example.com</a>"
    ));
}

#[test]
fn script_urls_lose_their_target() {
    let html = render_markdown("[click](javascript:alert(1))");
    assert!(html.contains("href=\"\""));
    assert!(!html.contains("javascript:"));
}

#[test]
fn raw_html_is_not_passed_through() {
    let html = render_markdown("<a href=\"https://evil.example\">x</a> <script>alert(1)</script>");
    assert!(!html.contains("<script>"));
    assert!(!html.contains("evil.example\">"));
}

#[test]
fn anchor_text_inside_code_stays_escaped() {
    let html = render_markdown("`<a href=\"x\">`");
    assert!(html.contains("&lt;a href=&quot;x&quot;&gt;"));
    assert!(!html.contains("external-link"));
}

#[test]
fn github_flavoured_extensions_are_enabled() {
    let html = render_markdown("~~old~~\n\n- [x] done\n\n| a | b |\n|---|---|\n| 1 | 2 |\n");
    assert!(html.contains("<del>old</del>"));
    assert!(html.contains("type=\"checkbox\""));
    assert!(html.contains("<table>"));
}
