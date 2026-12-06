use super::*;

const REACT_SHELL_WITH_JSON_LD: &str = r#"<!doctype html><html><head><title>Launch notes</title>
<meta name="description" content="Release notes for the spring launch.">
<meta property="og:description" content="Release notes for the spring launch.">
<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"NewsArticle","headline":"Spring launch notes","description":"Everything that shipped in the spring launch.","articleBody":"The spring launch adds offline sync, a redesigned editor and faster search across every workspace. Offline sync keeps drafts on the device until a connection returns. The editor now supports tables, callouts and inline comments. Search results arrive in under a hundred milliseconds for most workspaces."},{"@type":"Organization","name":"Example Pty Ltd"}]}</script>
<script src="/static/js/main.4f1c.js" defer></script></head>
<body><noscript>You need to enable JavaScript to run this app.</noscript><div id="root"></div></body></html>"#;

const VUE_SHELL_WITH_META_ONLY: &str = r#"<!doctype html><html><head><title>Dashboard</title>
<meta name="twitter:description" content='A live dashboard of rainfall across Queensland.'>
<script type="module" src="/assets/index.js"></script></head>
<body><div id="app">Loading…</div></body></html>"#;

const SHELL_WITH_NOSCRIPT_CONTENT: &str = r#"<html><head><title>Docs</title><script>boot()</script></head>
<body><div id="root"></div><noscript><h1>Installation guide</h1><p>Download the installer, run it, then sign in with your organisation account. The installer checks for updates on every launch and keeps previous versions for rollback. Administrators can deploy it silently with the provided MSI package and a configuration file.</p></noscript></body></html>"#;

#[test]
fn json_ld_article_body_fills_a_react_shell() {
    let content = supplement_thin_content(REACT_SHELL_WITH_JSON_LD, "");
    assert!(content.starts_with("Spring launch notes"));
    assert!(content.contains("Everything that shipped in the spring launch."));
    assert!(content.contains("offline sync, a redesigned editor"));
    assert!(content.contains("Release notes for the spring launch."));
    assert_eq!(
        content
            .matches("Release notes for the spring launch.")
            .count(),
        1
    );
    assert!(!content.contains("enable JavaScript"));
    assert!(!content.contains(SCRIPT_BUILT_NOTICE));
}

#[test]
fn a_shell_with_only_a_summary_says_the_page_needs_javascript() {
    let content = supplement_thin_content(VUE_SHELL_WITH_META_ONLY, "Loading…");
    assert_eq!(
        content,
        format!(
            "Loading…\n\nA live dashboard of rainfall across Queensland.\n\n{SCRIPT_BUILT_NOTICE}"
        )
    );
}

#[test]
fn noscript_content_is_used_when_it_carries_real_text() {
    let content = supplement_thin_content(SHELL_WITH_NOSCRIPT_CONTENT, "");
    assert!(content.contains("Installation guide"));
    assert!(content.contains("Download the installer"));
    assert!(!content.contains(SCRIPT_BUILT_NOTICE));
}

#[test]
fn an_empty_shell_gets_only_the_notice() {
    let html = r#"<html><head><script src="/app.js"></script></head><body><div id="root"></div></body></html>"#;
    assert_eq!(supplement_thin_content(html, ""), SCRIPT_BUILT_NOTICE);
}

#[test]
fn a_short_static_page_is_left_alone() {
    let html = r#"<html><head><script type="application/ld+json">{"@type":"WebPage"}</script></head><body><p>Closed today.</p></body></html>"#;
    assert_eq!(
        supplement_thin_content(html, "Closed today."),
        "Closed today."
    );
}

#[test]
fn substantial_content_is_never_supplemented() {
    let long = "word ".repeat(80);
    assert_eq!(
        supplement_thin_content(REACT_SHELL_WITH_JSON_LD, &long),
        long
    );
}

#[test]
fn malformed_json_ld_is_ignored() {
    let html = r#"<script type="application/ld+json">{"headline": "Broken"</script>"#;
    assert!(json_ld_texts(html).is_empty());
}

#[test]
fn json_ld_markup_and_entities_are_flattened() {
    let html = r#"<script type='application/ld+json'>[{"@type":"Article","headline":"Tips &amp; tricks","articleBody":"<p>First</p><p>Second</p>"}]</script>"#;
    assert_eq!(
        json_ld_texts(html),
        vec![String::from("Tips & tricks"), String::from("First Second")]
    );
}

#[test]
fn meta_attributes_are_read_in_any_order_and_quote_style() {
    let html = r#"<meta content="Summary first" name="description"><meta property=og:description content=Unquoted><meta name="keywords" content="ignored">"#;
    assert_eq!(
        meta_descriptions(html),
        vec![String::from("Summary first"), String::from("Unquoted")]
    );
}

#[test]
fn only_executable_scripts_count_as_javascript() {
    assert!(uses_scripts("<script>run()</script>"));
    assert!(uses_scripts(
        r#"<script type="module" src="a.js"></script>"#
    ));
    assert!(uses_scripts(r#"<script type="text/javascript"></script>"#));
    assert!(!uses_scripts(
        r#"<script type="application/ld+json">{}</script>"#
    ));
    assert!(!uses_scripts("<p>no scripts</p>"));
}
