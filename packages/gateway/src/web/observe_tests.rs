use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use axum::Router;
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use tokio::sync::Mutex;

use crate::admin::{WebAccessEnforcement, WebAccessMode, WebAccessPolicy};
use crate::ids::TenantId;
use crate::web::fetch::{Fetcher, HostResolver};
use crate::web::policy::{ObservedDenial, WebPolicy, observing_denials};
use crate::web::request::{FetchRequest, SearchRequest};
use crate::web::searxng::SearchHit;
use crate::web::service::{SearchCache, WebService};
use ellmgate_gateway_api::web::{FetchFormat, SearchCategory};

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
struct RecordingCache {
    unresponsive: Mutex<Vec<(String, String, Vec<String>)>>,
}

#[async_trait]
impl SearchCache for RecordingCache {
    async fn get(&self, _key: &str) -> Option<Vec<SearchHit>> {
        None
    }

    async fn put(&self, _key: &str, _hits: &[SearchHit]) {}

    async fn note_unresponsive(&self, backend: &str, category: &str, engines: &[String]) {
        self.unresponsive.lock().await.push((
            backend.to_string(),
            category.to_string(),
            engines.to_vec(),
        ));
    }
}

fn html(body: &str) -> Response {
    (
        [(header::CONTENT_TYPE, "text/html")],
        format!("<html><head><title>Page</title></head><body><p>{body}</p></body></html>"),
    )
        .into_response()
}

async fn serve() -> u16 {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let app = Router::new()
        .route(
            "/search",
            get(move || async move {
                axum::Json(serde_json::json!({
                    "results": [
                        { "url": format!("http://docs.test:{port}/page"), "title": "Docs", "content": "d" },
                        { "url": format!("http://facebook.com:{port}/page"), "title": "Blocked", "content": "b" }
                    ],
                    "unresponsive_engines": [["brave", "timeout"]]
                }))
            }),
        )
        .route("/page", get(|| async { html("Readable body.") }))
        .route(
            "/hop",
            get(move || async move {
                (
                    StatusCode::FOUND,
                    [(header::LOCATION, format!("http://facebook.com:{port}/page"))],
                )
                    .into_response()
            }),
        );
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    port
}

fn observing() -> WebPolicy {
    observing_policy().into()
}

fn observing_policy() -> WebAccessPolicy {
    WebAccessPolicy {
        enabled: true,
        mode: WebAccessMode::Blocklist,
        blocked_domains: vec![String::from("facebook.com")],
        allowed_domains: Vec::new(),
        enforcement: WebAccessEnforcement::Observe,
        record_search_terms: false,
        ..WebAccessPolicy::default()
    }
}

fn enforcing() -> WebPolicy {
    WebAccessPolicy {
        enforcement: WebAccessEnforcement::Enforce,
        ..observing_policy()
    }
    .into()
}

fn search_request() -> SearchRequest {
    SearchRequest {
        query: String::from("pages"),
        num_results: 8,
        category: SearchCategory::General,
        time_range: None,
        language: None,
        page: 1,
        include_content: false,
    }
}

fn fetch_request(raw: &str) -> FetchRequest {
    FetchRequest {
        url: reqwest::Url::parse(raw).unwrap(),
        format: FetchFormat::Text,
        timeout_secs: 10,
        max_chars: crate::web::request::DEFAULT_FETCH_MAX_CHARS,
    }
}

fn service(port: u16) -> WebService {
    WebService::new(
        Some(format!("http://127.0.0.1:{port}")),
        Fetcher::permitting_loopback_for_tests(Arc::new(LoopbackResolver { port })),
    )
}

#[tokio::test]
async fn observe_mode_withholds_no_search_results() {
    let port = serve().await;
    let tenant = TenantId::new(uuid::Uuid::new_v4());
    let cache = RecordingCache::default();
    let observed = service(port)
        .search_with_policy(tenant, &observing(), &search_request(), &cache)
        .await
        .unwrap();
    assert_eq!(observed.withheld, 0);
    assert_eq!(observed.results.len(), 2);
    let enforced = service(port)
        .search_with_policy(tenant, &enforcing(), &search_request(), &cache)
        .await
        .unwrap();
    assert_eq!(enforced.withheld, 1);
    assert_eq!(enforced.results.len(), 1);
}

#[tokio::test]
async fn unresponsive_engines_from_real_searches_are_noted_for_health() {
    let port = serve().await;
    let cache = RecordingCache::default();
    service(port)
        .search_with_policy(
            TenantId::new(uuid::Uuid::new_v4()),
            &enforcing(),
            &search_request(),
            &cache,
        )
        .await
        .unwrap();
    let noted = cache.unresponsive.lock().await.clone();
    assert_eq!(
        noted,
        vec![(
            format!("http://127.0.0.1:{port}"),
            String::from("general"),
            vec![String::from("brave")]
        )]
    );
}

#[tokio::test]
async fn observe_mode_follows_a_redirect_to_a_blocked_host_and_records_the_hop() {
    let port = serve().await;
    let (outcome, denials) = observing_denials(service(port).fetch_with_policy(
        &observing(),
        &fetch_request(&format!("http://docs.test:{port}/hop")),
    ))
    .await;
    let response = outcome.unwrap();
    assert!(response.url.starts_with("http://facebook.com:"));
    assert_eq!(
        denials,
        vec![ObservedDenial {
            host: String::from("facebook.com"),
            detail: crate::web::event_detail::EventDetail::of(
                ellmgate_gateway_api::web::WebAccessDetail::Policy
            ),
        }]
    );
}

#[tokio::test]
async fn enforce_mode_denies_the_same_redirect_hop() {
    let port = serve().await;
    let (outcome, denials) = observing_denials(service(port).fetch_with_policy(
        &enforcing(),
        &fetch_request(&format!("http://docs.test:{port}/hop")),
    ))
    .await;
    let error = outcome.unwrap_err();
    assert_eq!(error.code(), "web_access_denied");
    assert_eq!(error.host(), Some("facebook.com"));
    assert!(denials.is_empty());
}

#[tokio::test]
async fn observe_mode_never_relaxes_the_private_address_refusal() {
    let production = WebService::new(None, Fetcher::new());
    for target in ["http://127.0.0.1/", "http://10.0.0.5/", "http://localhost/"] {
        let (outcome, _) = tokio::time::timeout(
            Duration::from_secs(5),
            observing_denials(production.fetch_with_policy(&observing(), &fetch_request(target))),
        )
        .await
        .unwrap();
        assert_eq!(
            outcome.unwrap_err().code(),
            "web_private_address",
            "{target} must stay refused in observe mode"
        );
    }
}
