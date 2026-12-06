use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use async_trait::async_trait;
use axum::http::StatusCode;

use super::*;
use crate::admin::{WebAccessMode, WebAccessPolicy};
use crate::outbound::test_support::{ScratchFile, TestCa, TestProxy, TlsUpstream, UPSTREAM_HOST};
use crate::outbound::{OutboundNetwork, OutboundSettings};
use crate::web::policy::WebPolicy;

struct ProxyNetworkResolver;

struct FlippingResolver {
    calls: AtomicUsize,
}

#[async_trait]
impl HostResolver for FlippingResolver {
    async fn resolve(&self, _host: &str, port: u16) -> Result<Vec<SocketAddr>, String> {
        let call = self.calls.fetch_add(1, Ordering::SeqCst);
        let address = if call == 0 {
            [93, 184, 216, 34]
        } else {
            [10, 0, 0, 1]
        };
        Ok(vec![SocketAddr::from((address, port))])
    }
}

#[async_trait]
impl HostResolver for ProxyNetworkResolver {
    async fn resolve(&self, host: &str, port: u16) -> Result<Vec<SocketAddr>, String> {
        match host {
            "upstream.test" => Ok(vec![SocketAddr::from(([93, 184, 216, 34], port))]),
            "rebind.test" => Ok(vec![SocketAddr::from(([10, 9, 8, 7], port))]),
            "public.test" => Ok(vec![SocketAddr::from(([93, 184, 216, 34], port))]),
            "internal.test" => Ok(vec![SocketAddr::from(([10, 1, 2, 3], port))]),
            _ => Err(String::from("no answer from the local resolver")),
        }
    }
}

struct Harness {
    upstream: TlsUpstream,
    proxy: TestProxy,
    _bundle: ScratchFile,
    network: OutboundNetwork,
}

async fn harness(no_proxy: Option<&str>) -> Harness {
    let ca = TestCa::new("Bank Inspection Root");
    let upstream = TlsUpstream::start(&ca, UPSTREAM_HOST).await;
    let proxy = TestProxy::start(HashMap::from([(
        format!("93.184.216.34:{}", upstream.port),
        upstream.address(),
    )]))
    .await;
    let bundle = ScratchFile::with_contents("bundle.pem", ca.pem.as_bytes());
    let network = OutboundNetwork::from_settings(&OutboundSettings {
        proxy: Some(proxy.url()),
        no_proxy: no_proxy.map(String::from),
        extra_ca_file: Some(bundle.path_str()),
        proxy_resolves_names: None,
    })
    .expect("outbound settings");
    Harness {
        upstream,
        proxy,
        _bundle: bundle,
        network,
    }
}

fn fetcher(network: &OutboundNetwork) -> Fetcher {
    Fetcher::with_resolver(Arc::new(ProxyNetworkResolver)).with_outbound(network.clone())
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

fn url(raw: &str) -> reqwest::Url {
    reqwest::Url::parse(raw).expect("url")
}

const WAIT: Duration = Duration::from_secs(10);

#[tokio::test]
async fn a_proxied_fetch_connects_to_the_checked_address_and_verifies_the_host_name() {
    let h = harness(None).await;
    let page = fetcher(&h.network)
        .fetch(
            &policy(&[]),
            &url(&h.upstream.url("/article")),
            "text/html",
            WAIT,
        )
        .await
        .expect("fetch through the proxy");

    assert_eq!(String::from_utf8_lossy(&page.bytes), "ok");
    let seen = h.proxy.requests();
    assert_eq!(seen.len(), 1);
    assert_eq!(seen[0].method, "CONNECT");
    assert_eq!(seen[0].target, format!("93.184.216.34:{}", h.upstream.port));
    assert_eq!(
        h.upstream.request_lines(),
        vec![String::from("GET /article HTTP/1.1")]
    );
}

#[tokio::test]
async fn a_proxied_fetch_refuses_a_name_the_gateway_cannot_resolve() {
    let h = harness(None).await;
    let error = fetcher(&h.network)
        .fetch(
            &policy(&[]),
            &url("https://only-internal-dns.test/"),
            "text/html",
            WAIT,
        )
        .await
        .expect_err("unresolvable name refused");

    assert_eq!(error.status(), StatusCode::BAD_GATEWAY);
    assert!(h.proxy.requests().is_empty());
}

#[tokio::test]
async fn a_rebinding_name_is_resolved_once_and_the_first_answer_is_pinned() {
    let h = harness(None).await;
    let resolver = Arc::new(FlippingResolver {
        calls: AtomicUsize::new(0),
    });
    let fetcher = Fetcher::with_resolver(resolver.clone()).with_outbound(h.network.clone());
    let page = fetcher
        .fetch(
            &policy(&[]),
            &url(&h.upstream.url("/rebind")),
            "text/html",
            WAIT,
        )
        .await
        .expect("pinned fetch");

    assert_eq!(String::from_utf8_lossy(&page.bytes), "ok");
    assert_eq!(resolver.calls.load(Ordering::SeqCst), 1);
    assert_eq!(
        h.proxy.requests()[0].target,
        format!("93.184.216.34:{}", h.upstream.port)
    );
}

#[tokio::test]
async fn a_proxied_fetch_still_refuses_a_host_the_gateway_sees_resolving_to_a_private_address() {
    let h = harness(None).await;
    let error = fetcher(&h.network)
        .fetch(
            &policy(&[]),
            &url("https://rebind.test/"),
            "text/html",
            WAIT,
        )
        .await
        .expect_err("private resolution refused");

    assert_eq!(error.code(), "web_private_address");
    assert!(h.proxy.requests().is_empty());
}

#[tokio::test]
async fn a_proxied_fetch_refuses_private_and_metadata_ip_literals_before_the_proxy() {
    let h = harness(None).await;
    for raw in [
        "http://10.0.0.5/",
        "http://169.254.169.254/latest/meta-data",
        "https://[fd00::1]/",
        "http://2130706433/",
    ] {
        let error = fetcher(&h.network)
            .fetch(&policy(&[]), &url(raw), "text/html", WAIT)
            .await
            .expect_err("private literal refused");
        assert_eq!(error.code(), "web_private_address", "{raw}");
    }
    assert!(h.proxy.requests().is_empty());
}

#[tokio::test]
async fn a_proxied_fetch_applies_the_web_access_policy_to_the_host_name() {
    let h = harness(None).await;
    let error = fetcher(&h.network)
        .fetch(
            &policy(&[UPSTREAM_HOST]),
            &url(&h.upstream.url("/")),
            "text/html",
            WAIT,
        )
        .await
        .expect_err("policy denial");

    assert_eq!(error.status(), StatusCode::FORBIDDEN);
    assert!(h.proxy.requests().is_empty());
}

#[tokio::test]
async fn a_bypassed_host_keeps_dns_pinning_and_the_private_address_refusal() {
    let h = harness(Some("internal.test")).await;
    let error = fetcher(&h.network)
        .fetch(
            &policy(&[]),
            &url("https://internal.test/"),
            "text/html",
            WAIT,
        )
        .await
        .expect_err("bypassed private host refused");

    assert_eq!(error.code(), "web_private_address");
    assert!(h.proxy.requests().is_empty());
}

#[tokio::test]
async fn a_bypassed_unresolvable_host_fails_instead_of_falling_back_to_the_proxy() {
    let h = harness(Some(UPSTREAM_HOST)).await;
    let error = fetcher(&h.network)
        .fetch(&policy(&[]), &url(&h.upstream.url("/")), "text/html", WAIT)
        .await
        .expect_err("direct route needs local resolution");

    assert_eq!(error.status(), StatusCode::BAD_GATEWAY);
    assert!(h.proxy.requests().is_empty());
}

struct NamedHarness {
    upstream: TlsUpstream,
    proxy: TestProxy,
    _bundle: ScratchFile,
    network: OutboundNetwork,
}

async fn proxy_resolving(host: &str) -> NamedHarness {
    let ca = TestCa::new("Bank Inspection Root");
    let upstream = TlsUpstream::start(&ca, host).await;
    let proxy = TestProxy::start(HashMap::from([
        (format!("{host}:{}", upstream.port), upstream.address()),
        (
            format!("93.184.216.34:{}", upstream.port),
            upstream.address(),
        ),
    ]))
    .await;
    let bundle = ScratchFile::with_contents("bundle.pem", ca.pem.as_bytes());
    let network = OutboundNetwork::from_settings(&OutboundSettings {
        proxy: Some(proxy.url()),
        no_proxy: None,
        extra_ca_file: Some(bundle.path_str()),
        proxy_resolves_names: Some(String::from("true")),
    })
    .expect("outbound settings");
    NamedHarness {
        upstream,
        proxy,
        _bundle: bundle,
        network,
    }
}

#[tokio::test]
async fn with_proxy_name_resolution_on_an_unresolvable_name_goes_to_the_proxy_by_name() {
    let h = proxy_resolving("internal-only.test").await;
    let target = format!("https://internal-only.test:{}/doc", h.upstream.port);
    let page = fetcher(&h.network)
        .fetch(&policy(&[]), &url(&target), "text/html", WAIT)
        .await
        .expect("by-name fetch");

    assert_eq!(String::from_utf8_lossy(&page.bytes), "ok");
    assert_eq!(
        h.proxy.requests()[0].target,
        format!("internal-only.test:{}", h.upstream.port)
    );
}

#[tokio::test]
async fn with_proxy_name_resolution_on_resolvable_names_stay_pinned_and_checked() {
    let h = proxy_resolving(UPSTREAM_HOST).await;
    fetcher(&h.network)
        .fetch(
            &policy(&[]),
            &url(&h.upstream.url("/pinned")),
            "text/html",
            WAIT,
        )
        .await
        .expect("pinned fetch");
    assert_eq!(
        h.proxy.requests()[0].target,
        format!("93.184.216.34:{}", h.upstream.port)
    );
    for raw in [
        "https://rebind.test/",
        "http://10.0.0.5/",
        "http://169.254.169.254/x",
    ] {
        let error = fetcher(&h.network)
            .fetch(&policy(&[]), &url(raw), "text/html", WAIT)
            .await
            .expect_err("private refused");
        assert_eq!(error.code(), "web_private_address", "{raw}");
    }
    let denied = fetcher(&h.network)
        .fetch(
            &policy(&["internal-only.test"]),
            &url("https://internal-only.test/"),
            "text/html",
            WAIT,
        )
        .await
        .expect_err("policy applies to the name");
    assert_eq!(denied.status(), StatusCode::FORBIDDEN);
    assert_eq!(h.proxy.requests().len(), 1);
}

#[tokio::test]
async fn with_proxy_name_resolution_on_internal_style_names_are_still_refused() {
    let h = proxy_resolving("internal-only.test").await;
    for raw in [
        "https://db.internal/",
        "https://intranet/",
        "https://metadata.goog/computeMetadata/v1/",
    ] {
        let outcome = fetcher(&h.network)
            .fetch(&policy(&[]), &url(raw), "text/html", WAIT)
            .await;
        assert!(outcome.is_err(), "{raw}");
    }
    assert!(h.proxy.requests().is_empty());
}
