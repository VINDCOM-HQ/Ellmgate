use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use axum::Router;
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;

use super::*;
use crate::admin::{WebAccessMode, WebAccessPolicy};
use crate::web::policy::WebPolicy;

struct MapResolver {
    loopback_port: u16,
}

#[async_trait]
impl HostResolver for MapResolver {
    async fn resolve(&self, host: &str, port: u16) -> Result<Vec<SocketAddr>, String> {
        match host {
            "allowed.test" | "blocked.test" => {
                Ok(vec![SocketAddr::from(([127, 0, 0, 1], self.loopback_port))])
            }
            "internal.test" => Ok(vec![SocketAddr::from(([10, 1, 2, 3], port))]),
            "mixed.test" => Ok(vec![
                SocketAddr::from(([93, 184, 216, 34], port)),
                SocketAddr::from(([192, 168, 1, 1], port)),
            ]),
            _ => Err(String::from("unknown host")),
        }
    }
}

fn redirect(location: String) -> Response {
    (StatusCode::FOUND, [(header::LOCATION, location)]).into_response()
}

async fn serve() -> u16 {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let app = Router::new()
        .route(
            "/page",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/html; charset=utf-8")],
                    "<html><head><title>Landing</title></head><body><p>Landing page.</p></body></html>",
                )
            }),
        )
        .route(
            "/redirect-blocked",
            get(move || async move { redirect(format!("http://blocked.test:{port}/page")) }),
        )
        .route(
            "/redirect-allowed",
            get(move || async move { redirect(format!("http://allowed.test:{port}/page")) }),
        )
        .route(
            "/redirect-private",
            get(|| async { redirect(String::from("http://10.0.0.5/page")) }),
        )
        .route(
            "/redirect-relative",
            get(|| async { redirect(String::from("/page#section")) }),
        )
        .route("/loop", get(|| async { redirect(String::from("/loop")) }))
        .route(
            "/agent",
            get(|headers: axum::http::HeaderMap| async move {
                (
                    [(header::CONTENT_TYPE, "text/plain")],
                    headers
                        .get(header::USER_AGENT)
                        .and_then(|value| value.to_str().ok())
                        .unwrap_or_default()
                        .to_string(),
                )
            }),
        )
        .route(
            "/missing",
            get(|| async { (StatusCode::NOT_FOUND, "gone").into_response() }),
        )
        .route(
            "/big",
            get(|| async {
                (
                    [(header::CONTENT_TYPE, "text/plain")],
                    "a".repeat(MAX_BODY_BYTES + 1024),
                )
            }),
        )
        .route(
            "/slow",
            get(|| async {
                tokio::time::sleep(Duration::from_secs(5)).await;
                "late"
            }),
        );
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    port
}

fn policy(blocked: &[&str]) -> WebPolicy {
    WebAccessPolicy {
        enabled: true,
        mode: WebAccessMode::Blocklist,
        blocked_domains: blocked.iter().map(|entry| entry.to_string()).collect(),
        allowed_domains: Vec::new(),
        enforcement: crate::admin::WebAccessEnforcement::Enforce,
        record_search_terms: false,
        ..WebAccessPolicy::default()
    }
    .into()
}

fn url(raw: String) -> reqwest::Url {
    reqwest::Url::parse(&raw).unwrap()
}

fn test_fetcher(port: u16) -> Fetcher {
    Fetcher::permitting_loopback_for_tests(Arc::new(MapResolver {
        loopback_port: port,
    }))
}

const WAIT: Duration = Duration::from_secs(5);

#[tokio::test]
async fn web_fetch_identifies_itself_and_never_impersonates_a_browser() {
    let port = serve().await;
    let page = test_fetcher(port)
        .fetch(
            &policy(&[]),
            &url(format!("http://127.0.0.1:{port}/agent")),
            "text/plain",
            WAIT,
        )
        .await
        .unwrap();
    let sent = String::from_utf8_lossy(&page.bytes).to_string();
    assert_eq!(sent, crate::gateway_identity::user_agent());
    assert_eq!(
        sent,
        format!("Ellmgate-Gateway/{}", ellmgate_product_version::current())
    );
    assert!(!sent.contains("Mozilla"));
}

#[tokio::test]
async fn a_redirect_to_an_allowed_host_is_followed_through_the_pinned_address() {
    let port = serve().await;
    let page = test_fetcher(port)
        .fetch(
            &policy(&["blocked.test"]),
            &url(format!("http://127.0.0.1:{port}/redirect-allowed")),
            "text/html",
            WAIT,
        )
        .await
        .unwrap();
    assert_eq!(
        page.final_url.as_str(),
        format!("http://allowed.test:{port}/page")
    );
    assert!(page.content_type.starts_with("text/html"));
    assert!(String::from_utf8_lossy(&page.bytes).contains("Landing page."));
    assert!(!page.truncated);
}

#[tokio::test]
async fn a_redirect_hop_to_a_blocked_host_is_denied_by_policy() {
    let port = serve().await;
    let error = test_fetcher(port)
        .fetch(
            &policy(&["blocked.test"]),
            &url(format!("http://127.0.0.1:{port}/redirect-blocked")),
            "text/html",
            WAIT,
        )
        .await
        .unwrap_err();
    assert_eq!(error.status(), StatusCode::FORBIDDEN);
    assert_eq!(error.code(), "web_access_denied");
    assert_eq!(error.message(), crate::web::error::ACCESS_DENIED_MESSAGE);
    assert_eq!(error.details()["host"], "blocked.test");
}

#[tokio::test]
async fn a_redirect_hop_to_a_private_address_is_refused() {
    let port = serve().await;
    let error = test_fetcher(port)
        .fetch(
            &policy(&[]),
            &url(format!("http://127.0.0.1:{port}/redirect-private")),
            "text/html",
            WAIT,
        )
        .await
        .unwrap_err();
    assert_eq!(error.status(), StatusCode::BAD_REQUEST);
    assert_eq!(error.code(), "web_private_address");
}

#[tokio::test]
async fn relative_redirects_resolve_and_drop_the_fragment() {
    let port = serve().await;
    let page = test_fetcher(port)
        .fetch(
            &policy(&[]),
            &url(format!("http://127.0.0.1:{port}/redirect-relative")),
            "text/html",
            WAIT,
        )
        .await
        .unwrap();
    assert_eq!(
        page.final_url.as_str(),
        format!("http://127.0.0.1:{port}/page")
    );
}

#[tokio::test]
async fn redirect_loops_stop_after_five_hops() {
    let port = serve().await;
    let error = test_fetcher(port)
        .fetch(
            &policy(&[]),
            &url(format!("http://127.0.0.1:{port}/loop")),
            "text/html",
            WAIT,
        )
        .await
        .unwrap_err();
    assert_eq!(error.status(), StatusCode::BAD_GATEWAY);
    assert_eq!(error.reason(), Some("too_many_redirects"));
    assert_eq!(error.details()["maximum"], 5);
}

#[tokio::test]
async fn upstream_errors_and_timeouts_are_bad_gateway() {
    let port = serve().await;
    let fetcher = test_fetcher(port);
    let missing = fetcher
        .fetch(
            &policy(&[]),
            &url(format!("http://127.0.0.1:{port}/missing")),
            "text/html",
            WAIT,
        )
        .await
        .unwrap_err();
    assert_eq!(missing.status(), StatusCode::BAD_GATEWAY);
    assert_eq!(missing.reason(), Some("http_error"));
    assert_eq!(missing.details()["upstreamStatus"], 404);
    assert_eq!(missing.details()["host"], "127.0.0.1");
    let slow = fetcher
        .fetch(
            &policy(&[]),
            &url(format!("http://127.0.0.1:{port}/slow")),
            "text/html",
            Duration::from_millis(300),
        )
        .await
        .unwrap_err();
    assert_eq!(slow.status(), StatusCode::BAD_GATEWAY);
    assert_eq!(slow.reason(), Some("timeout"));
}

#[tokio::test]
async fn bodies_are_capped_at_five_megabytes() {
    let port = serve().await;
    let page = test_fetcher(port)
        .fetch(
            &policy(&[]),
            &url(format!("http://127.0.0.1:{port}/big")),
            "text/plain",
            WAIT,
        )
        .await
        .unwrap();
    assert_eq!(page.bytes.len(), MAX_BODY_BYTES);
    assert!(page.truncated);
}

#[tokio::test]
async fn the_start_url_is_checked_against_policy_before_any_request() {
    let port = serve().await;
    let error = test_fetcher(port)
        .fetch(
            &policy(&["allowed.test"]),
            &url(format!("http://allowed.test:{port}/page")),
            "text/html",
            WAIT,
        )
        .await
        .unwrap_err();
    assert_eq!(error.status(), StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn production_fetcher_refuses_loopback_private_and_mixed_resolutions() {
    let fetcher = Fetcher::with_resolver(Arc::new(MapResolver { loopback_port: 1 }));
    for raw in [
        "http://127.0.0.1/",
        "http://localhost/",
        "http://[::1]/",
        "http://169.254.169.254/latest/meta-data",
        "http://internal.test/",
        "http://mixed.test/",
        "http://2130706433/",
    ] {
        let error = fetcher
            .pinned_addresses(&url(raw.to_string()))
            .await
            .unwrap_err();
        assert_eq!(error.status(), StatusCode::BAD_REQUEST, "{raw}");
        assert_eq!(error.code(), "web_private_address", "{raw}");
    }
}

#[tokio::test]
async fn unresolvable_hosts_are_a_fetch_failure() {
    let fetcher = Fetcher::with_resolver(Arc::new(MapResolver { loopback_port: 1 }));
    let error = fetcher
        .pinned_addresses(&url(String::from("http://nowhere.test/")))
        .await
        .unwrap_err();
    assert_eq!(error.status(), StatusCode::BAD_GATEWAY);
}

#[test]
fn host_labels_never_carry_ipv6_brackets() {
    let url = reqwest::Url::parse("http://[2001:DB8::1]:8080/x").unwrap();
    assert_eq!(host_label(&url), "2001:db8::1");
}

#[tokio::test]
async fn a_refused_ipv6_literal_names_the_bare_address() {
    let fetcher = Fetcher::new();
    let url = reqwest::Url::parse("http://[::1]/").unwrap();
    let error = fetcher.pinned_addresses(&url).await.unwrap_err();
    assert_eq!(error.code(), "web_private_address");
    assert_eq!(error.host(), Some("::1"));
}

struct RefuseHost(&'static str);

#[async_trait]
impl HopGuard for RefuseHost {
    async fn check(&self, url: &reqwest::Url) -> Result<(), WebError> {
        if host_label(url) == self.0 {
            return Err(WebError::tool_policy_blocked());
        }
        Ok(())
    }
}

#[tokio::test]
async fn every_redirect_hop_is_put_to_the_hop_guard_before_it_is_requested() {
    let port = serve().await;
    let fetcher = test_fetcher(port);
    let refused = fetcher
        .fetch_guarded(
            &policy(&[]),
            &url(format!("http://127.0.0.1:{port}/redirect-allowed")),
            "text/html",
            WAIT,
            &RefuseHost("allowed.test"),
        )
        .await
        .unwrap_err();
    assert_eq!(refused.status(), StatusCode::FORBIDDEN);
    assert_eq!(
        refused.code(),
        gateway_core::error::TOOL_POLICY_BLOCKED_CODE
    );
    let followed = fetcher
        .fetch_guarded(
            &policy(&[]),
            &url(format!("http://127.0.0.1:{port}/redirect-allowed")),
            "text/html",
            WAIT,
            &RefuseHost("blocked.test"),
        )
        .await
        .unwrap();
    assert!(String::from_utf8_lossy(&followed.bytes).contains("Landing page."));
}
