use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use async_trait::async_trait;
use axum::Router;
use axum::http::{StatusCode, header};
use axum::routing::get;
use tokio::sync::Mutex;

use super::*;
use crate::admin::{WebAccessMode, WebAccessPolicy};
use crate::web::fetch::HostResolver;
use ellmgate_gateway_api::web::SearchCategory;

struct LoopbackResolver {
    port: u16,
}

#[async_trait]
impl HostResolver for LoopbackResolver {
    async fn resolve(&self, _host: &str, _port: u16) -> Result<Vec<SocketAddr>, String> {
        Ok(vec![SocketAddr::from(([127, 0, 0, 1], self.port))])
    }
}

#[derive(Default)]
struct MemoryCache {
    entries: Mutex<HashMap<String, Vec<SearchHit>>>,
}

#[async_trait]
impl SearchCache for MemoryCache {
    async fn get(&self, key: &str) -> Option<Vec<SearchHit>> {
        self.entries.lock().await.get(key).cloned()
    }

    async fn put(&self, key: &str, hits: &[SearchHit]) {
        self.entries
            .lock()
            .await
            .insert(key.to_string(), hits.to_vec());
    }
}

async fn serve_index(searches: Arc<AtomicUsize>) -> u16 {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let app = Router::new()
        .route(
            "/search",
            get(move || {
                let searches = searches.clone();
                async move {
                    searches.fetch_add(1, Ordering::SeqCst);
                    axum::Json(serde_json::json!({
                        "results": [
                            { "url": format!("http://docs.test:{port}/article"), "title": "Docs", "content": "Docs snippet", "engines": ["brave"] },
                            { "url": format!("http://facebook.com:{port}/x"), "title": "Blocked", "content": "nope" },
                            { "url": format!("http://news.test:{port}/article"), "title": "News", "content": "" }
                        ],
                        "unresponsive_engines": []
                    }))
                }
            }),
        )
        .route(
            "/long",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/plain")],
                    "word ".repeat(30_000),
                )
            }),
        )
        .route(
            "/article",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/html")],
                    "<html><head><title>Article</title></head><body><p>Readable page body.</p></body></html>",
                )
            }),
        );
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    port
}

fn policy() -> WebPolicy {
    policy_fields().into()
}

fn policy_fields() -> WebAccessPolicy {
    WebAccessPolicy {
        enabled: true,
        mode: WebAccessMode::Blocklist,
        blocked_domains: vec![String::from("facebook.com")],
        allowed_domains: Vec::new(),
        enforcement: crate::admin::WebAccessEnforcement::Enforce,
        record_search_terms: false,
        ..WebAccessPolicy::default()
    }
}

fn request(include_content: bool) -> SearchRequest {
    SearchRequest {
        query: String::from("readable pages"),
        num_results: 8,
        category: SearchCategory::General,
        time_range: None,
        language: None,
        page: 1,
        include_content,
    }
}

fn tenant() -> TenantId {
    TenantId::new(uuid::Uuid::new_v4())
}

#[tokio::test]
async fn search_filters_withholds_extracts_and_renders() {
    let searches = Arc::new(AtomicUsize::new(0));
    let port = serve_index(searches.clone()).await;
    let service = WebService::new(
        Some(format!("http://127.0.0.1:{port}")),
        Fetcher::permitting_loopback_for_tests(Arc::new(LoopbackResolver { port })),
    );
    let response = service
        .search_with_policy(tenant(), &policy(), &request(true), &NoSearchCache)
        .await
        .unwrap();
    assert_eq!(response.withheld, 1);
    assert_eq!(response.results.len(), 2);
    assert_eq!(
        response.results[0].content.as_deref(),
        Some("Readable page body.")
    );
    assert!(
        response
            .text
            .starts_with("Search results for \"readable pages\":")
    );
    assert!(
        response
            .text
            .contains(&format!("   Page extract:\n<<<web_content source=\"http://docs.test:{port}/article\">>>\n   Readable page body.\n<<<end_web_content>>>"))
    );
    assert!(
        response
            .text
            .ends_with("1 result was withheld by this organisation's web access policy.")
    );
    let json = serde_json::to_value(&response).unwrap();
    assert_eq!(
        json["results"][1]["url"],
        format!("http://news.test:{port}/article")
    );
    assert!(json["results"][0].get("publishedDate").is_none());
}

#[tokio::test]
async fn cached_raw_results_are_refiltered_under_the_current_policy() {
    let searches = Arc::new(AtomicUsize::new(0));
    let port = serve_index(searches.clone()).await;
    let service = WebService::new(
        Some(format!("http://127.0.0.1:{port}/")),
        Fetcher::permitting_loopback_for_tests(Arc::new(LoopbackResolver { port })),
    );
    let cache = MemoryCache::default();
    let tenant = tenant();
    let current = policy();
    let current_fields = policy_fields();
    let first = service
        .search_with_policy(tenant, &current, &request(false), &cache)
        .await
        .unwrap();
    assert_eq!(first.withheld, 1);
    let stricter: WebPolicy = WebAccessPolicy {
        blocked_domains: vec![String::from("facebook.com"), String::from("news.test")],
        ..current_fields
    }
    .into();
    let second = service
        .search_with_policy(tenant, &stricter, &request(false), &cache)
        .await
        .unwrap();
    assert_eq!(searches.load(Ordering::SeqCst), 1);
    assert_eq!(second.withheld, 2);
    assert_eq!(second.results.len(), 1);
    assert!(second.results[0].content.is_none());
}

#[tokio::test]
async fn search_without_the_operator_index_is_unavailable() {
    let service = WebService::new(None, Fetcher::new());
    let error = service
        .search_with_policy(tenant(), &policy(), &request(false), &NoSearchCache)
        .await
        .unwrap_err();
    assert_eq!(error.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(error.code(), "web_search_unavailable");
    assert_eq!(error.reason(), Some("not_configured"));
}

#[tokio::test]
async fn a_blank_operator_index_address_counts_as_unset() {
    let service = WebService::new(Some(String::from("   ")), Fetcher::new());
    let error = service.backend_url().unwrap_err();
    assert_eq!(error.status(), StatusCode::SERVICE_UNAVAILABLE);
}

#[tokio::test]
async fn searches_always_use_the_operator_index() {
    let service = WebService::new(Some(String::from(" http://searxng:8080 ")), Fetcher::new());
    assert_eq!(service.backend_url().unwrap(), "http://searxng:8080");
    assert_eq!(service.search_index().unwrap().base, "http://searxng:8080");
}

#[tokio::test]
async fn an_unreachable_index_is_unavailable_rather_than_empty() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    drop(listener);
    let service = WebService::new(Some(format!("http://127.0.0.1:{port}")), Fetcher::new());
    let error = service
        .search_with_policy(tenant(), &policy(), &request(false), &NoSearchCache)
        .await
        .unwrap_err();
    assert_eq!(error.status(), StatusCode::SERVICE_UNAVAILABLE);
}

#[tokio::test]
async fn fetch_returns_the_final_url_type_title_and_markdown() {
    let port = serve_index(Arc::new(AtomicUsize::new(0))).await;
    let service = WebService::new(
        None,
        Fetcher::permitting_loopback_for_tests(Arc::new(LoopbackResolver { port })),
    );
    let response = service
        .fetch_with_policy(
            &policy(),
            &FetchRequest {
                url: reqwest::Url::parse(&format!("http://docs.test:{port}/article")).unwrap(),
                format: FetchFormat::Markdown,
                timeout_secs: 5,
                max_chars: crate::web::request::DEFAULT_FETCH_MAX_CHARS,
            },
        )
        .await
        .unwrap();
    assert_eq!(response.url, format!("http://docs.test:{port}/article"));
    assert_eq!(response.content_type, "text/html");
    assert_eq!(response.title.as_deref(), Some("Article"));
    assert_eq!(
        response.content,
        format!(
            "<<<web_content source=\"http://docs.test:{port}/article\">>>\nReadable page body.\n<<<end_web_content>>>"
        )
    );
    assert!(!response.truncated);
    let rendered = crate::agent_tools::render_fetch_for_model(&response);
    assert!(rendered.starts_with(&format!("http://docs.test:{port}/article (text/html)\n\n")));
}

#[tokio::test]
async fn fetch_of_a_blocked_url_is_denied() {
    let service = WebService::new(None, Fetcher::new());
    let error = service
        .fetch_with_policy(
            &policy(),
            &FetchRequest {
                url: reqwest::Url::parse("https://www.facebook.com/profile").unwrap(),
                format: FetchFormat::Text,
                timeout_secs: 5,
                max_chars: crate::web::request::DEFAULT_FETCH_MAX_CHARS,
            },
        )
        .await
        .unwrap_err();
    assert_eq!(error.status(), StatusCode::FORBIDDEN);
    assert_eq!(error.message(), crate::web::error::ACCESS_DENIED_MESSAGE);
    assert_eq!(error.details()["host"], "www.facebook.com");
}

#[tokio::test]
#[ignore = "needs a live search index: GATEWAY_WEB_SEARCH_LIVE_URL"]
async fn the_live_service_filters_by_policy_and_extracts_pages() {
    let base = std::env::var("GATEWAY_WEB_SEARCH_LIVE_URL")
        .expect("set GATEWAY_WEB_SEARCH_LIVE_URL to the search index address");
    let service = WebService::new(Some(base), Fetcher::new());
    let policy: WebPolicy = WebAccessPolicy {
        enabled: true,
        mode: WebAccessMode::Blocklist,
        blocked_domains: vec![String::from("wikipedia.org")],
        allowed_domains: Vec::new(),
        enforcement: crate::admin::WebAccessEnforcement::Enforce,
        record_search_terms: false,
        ..WebAccessPolicy::default()
    }
    .into();
    let request = SearchRequest {
        query: String::from("bun javascript runtime"),
        num_results: 20,
        category: SearchCategory::General,
        time_range: None,
        language: None,
        page: 1,
        include_content: true,
    };
    let response = service
        .search_with_policy(tenant(), &policy, &request, &MemoryCache::default())
        .await
        .unwrap_or_else(|error| panic!("live search failed: {}", error.status()));
    assert!(!response.results.is_empty());
    assert!(
        response
            .results
            .iter()
            .all(|item| !item.url.contains("wikipedia.org"))
    );
    assert!(
        response.withheld >= 1,
        "wikipedia should have been withheld"
    );
    assert!(
        response.results.iter().any(|item| item
            .content
            .as_deref()
            .is_some_and(|content| content.len() > 200)),
        "no page extract was produced"
    );
    let extracts = response
        .results
        .iter()
        .filter(|item| item.content.is_some())
        .count();
    assert_eq!(
        response.text.matches("<<<web_content source=\"").count(),
        extracts
    );
    assert_eq!(
        response.text.matches("<<<end_web_content>>>").count(),
        extracts
    );
    assert!(
        response
            .text
            .contains("withheld by this organisation's web access policy")
    );
    let fetched = service
        .fetch_with_policy(
            &policy,
            &FetchRequest {
                url: reqwest::Url::parse("https://arxiv.org/pdf/1706.03762").unwrap(),
                format: FetchFormat::Text,
                timeout_secs: 30,
                max_chars: crate::web::request::DEFAULT_FETCH_MAX_CHARS,
            },
        )
        .await;
    assert!(
        fetched.is_ok(),
        "live PDF fetch failed: {:?}",
        fetched
            .as_ref()
            .err()
            .map(|error| error.message().to_string())
    );
    let pdf = fetched.unwrap();
    assert_eq!(pdf.content_type, "application/pdf");
    assert!(
        pdf.content
            .starts_with("<<<web_content source=\"https://arxiv.org/pdf/1706.03762")
    );
    assert!(pdf.content.ends_with("\n<<<end_web_content>>>"));
    assert!(
        pdf.content.contains("Attention Is All You Need"),
        "{}",
        pdf.content.chars().take(600).collect::<String>()
    );
    assert!(pdf.content.contains("Transformer"));
}

#[test]
fn page_extracts_drop_blank_lines_to_save_context() {
    assert_eq!(
        dense_lines("  Title \n\n\n  Body line\n \n Next  "),
        "Title\nBody line\nNext"
    );
}

async fn fetch_long_page(max_chars: usize) -> WebFetchResponse {
    let port = serve_index(Arc::new(AtomicUsize::new(0))).await;
    let service = WebService::new(
        None,
        Fetcher::permitting_loopback_for_tests(Arc::new(LoopbackResolver { port })),
    );
    service
        .fetch_with_policy(
            &policy(),
            &FetchRequest {
                url: reqwest::Url::parse(&format!("http://docs.test:{port}/long")).unwrap(),
                format: FetchFormat::Text,
                timeout_secs: 5,
                max_chars,
            },
        )
        .await
        .unwrap()
}

#[tokio::test]
async fn fetched_content_is_cut_to_the_model_facing_budget_and_marked_truncated() {
    let response = fetch_long_page(crate::web::request::DEFAULT_FETCH_MAX_CHARS).await;
    assert!(response.truncated);
    let body = response
        .content
        .lines()
        .nth(1)
        .map(|line| line.chars().count())
        .unwrap();
    assert_eq!(body, crate::web::request::DEFAULT_FETCH_MAX_CHARS);
    let smaller = fetch_long_page(2_000).await;
    assert!(smaller.truncated);
    assert!(smaller.content.chars().count() < 2_200);
    let whole = fetch_long_page(crate::web::request::MAX_FETCH_MAX_CHARS).await;
    assert!(!whole.truncated);
}

const CREDENTIAL_SAMPLE: &str = "ghp_0123456789abcdefghijklmnopqrstuvwxyz";

fn scan_auth() -> AuthContext {
    AuthContext::for_test(tenant(), crate::ids::UserId::new(uuid::Uuid::new_v4()))
}

fn fake_admin() -> Arc<dyn AdminClient> {
    Arc::new(crate::test_support::fake_admin::FakeAdmin::default())
}

fn no_op_scanner(_admin: Arc<dyn AdminClient>) -> Arc<dyn crate::content_dlp::ContentScanner> {
    Arc::new(crate::content_dlp::NoOpContentScanner)
}

struct RedactingScanner;

#[async_trait]
impl crate::content_dlp::ContentScanner for RedactingScanner {
    async fn process(
        &self,
        _auth: &AuthContext,
        _ctx: &gateway_core::content_dlp::DlpScanContext,
        inbound: &str,
    ) -> crate::error::Result<gateway_core::content_dlp::ScanOutcome> {
        Ok(gateway_core::content_dlp::ScanOutcome {
            text: inbound.replace(CREDENTIAL_SAMPLE, "[REDACTED:github_token]"),
            reply_masker: None,
            redactions: inbound.matches(CREDENTIAL_SAMPLE).count(),
        })
    }
}

async fn scanned_text(
    scanner: Option<&dyn crate::content_dlp::ContentScanner>,
    surface: &'static str,
    text: &str,
) -> String {
    scan_with(scanner, &scan_auth(), surface, text)
        .await
        .expect("scan")
        .text
}

#[tokio::test]
async fn a_community_gateway_with_data_protection_granted_still_refuses_a_credential_in_a_search_query()
 {
    let community = crate::extensions::community();
    let scanner = crate::routes::chat::entitled_content_scanner(&community, true, fake_admin());
    assert!(
        scanner.is_none(),
        "the Community edition installs no content scanner, so a licence flag must not stand one up"
    );
    let query = scanned_text(
        scanner.as_deref(),
        gateway_core::content_dlp::DLP_SURFACE_WEB_SEARCH,
        &format!("deploy notes {CREDENTIAL_SAMPLE}"),
    )
    .await;
    assert!(refuse_secret_query(&query).is_err());
    let url = scanned_text(
        scanner.as_deref(),
        gateway_core::content_dlp::DLP_SURFACE_WEB_FETCH,
        &format!("https://example.test/{CREDENTIAL_SAMPLE}"),
    )
    .await;
    assert!(refuse_secret_url(&url).is_err());
}

#[tokio::test]
async fn an_enterprise_scanner_that_scans_nothing_still_leaves_the_credential_refusal_in_force() {
    let enterprise_like = crate::extensions::Extensions {
        content_scanner: Some(no_op_scanner),
        ..crate::extensions::community()
    };
    assert!(
        crate::routes::chat::entitled_content_scanner(&enterprise_like, false, fake_admin())
            .is_none()
    );
    let scanner =
        crate::routes::chat::entitled_content_scanner(&enterprise_like, true, fake_admin());
    assert!(scanner.is_some());
    let query = scanned_text(
        scanner.as_deref(),
        gateway_core::content_dlp::DLP_SURFACE_WEB_SEARCH,
        &format!("deploy notes {CREDENTIAL_SAMPLE}"),
    )
    .await;
    assert!(refuse_secret_query(&query).is_err());
    let url = scanned_text(
        scanner.as_deref(),
        gateway_core::content_dlp::DLP_SURFACE_WEB_FETCH,
        &format!("https://example.test/{CREDENTIAL_SAMPLE}"),
    )
    .await;
    assert!(refuse_secret_url(&url).is_err());
}

#[tokio::test]
async fn a_query_the_scanner_redacted_passes_the_credential_refusal() {
    let query = scanned_text(
        Some(&RedactingScanner),
        gateway_core::content_dlp::DLP_SURFACE_WEB_SEARCH,
        &format!("deploy notes {CREDENTIAL_SAMPLE}"),
    )
    .await;
    assert_eq!(query, "deploy notes [REDACTED:github_token]");
    assert!(refuse_secret_query(&query).is_ok());
}

struct RefuseContentHost(&'static str);

#[async_trait]
impl crate::web::fetch::HopGuard for RefuseContentHost {
    async fn check(&self, url: &reqwest::Url) -> Result<(), WebError> {
        if crate::web::fetch::host_label(url) == self.0 {
            return Err(WebError::tool_policy_blocked());
        }
        Ok(())
    }
}

#[tokio::test]
async fn a_search_result_page_the_tool_policy_refuses_keeps_its_entry_but_loses_its_content() {
    let searches = Arc::new(AtomicUsize::new(0));
    let port = serve_index(searches.clone()).await;
    let service = WebService::new(
        Some(format!("http://127.0.0.1:{port}")),
        Fetcher::permitting_loopback_for_tests(Arc::new(LoopbackResolver { port })),
    );
    let response = service
        .search_with_policy_guarded(
            tenant(),
            &policy(),
            &request(true),
            &NoSearchCache,
            &RefuseContentHost("docs.test"),
        )
        .await
        .unwrap();
    assert_eq!(response.results.len(), 2);
    assert_eq!(
        response.results[0].url,
        format!("http://docs.test:{port}/article")
    );
    assert_eq!(response.results[0].content, None);
    assert_eq!(
        response.results[1].content.as_deref(),
        Some("Readable page body.")
    );
    assert!(!response.text.contains(&format!(
        "<<<web_content source=\"http://docs.test:{port}/article\">>>"
    )));
}

#[test]
fn every_search_caller_passes_the_content_guard() {
    let tools = include_str!("../agent_tools.rs");
    let route = include_str!("../routes/web.rs");
    let service = include_str!("service.rs");
    assert!(tools.contains("ContentFetchGuard::new("));
    assert!(route.contains("ContentFetchGuard::new("));
    let extract = service
        .split("async fn page_extract(")
        .nth(1)
        .expect("page_extract");
    let checked = extract.find("content.check(").expect("start check");
    let fetched = extract.find(".fetch_guarded(").expect("guarded fetch");
    assert!(checked < fetched);
}
