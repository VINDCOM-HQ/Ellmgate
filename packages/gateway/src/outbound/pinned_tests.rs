use std::collections::HashMap;
use std::net::SocketAddr;

use super::test_support::{Behaviour, ScratchFile, TestCa, TestProxy, TlsUpstream, UPSTREAM_HOST};
use super::*;

const LONG: std::time::Duration = std::time::Duration::from_secs(10);

const PINNED: [u8; 4] = [93, 184, 216, 34];

fn pinned(port: u16) -> SocketAddr {
    SocketAddr::from((PINNED, port))
}

fn network(proxy: &str, ca: Option<&ScratchFile>) -> OutboundNetwork {
    OutboundNetwork::from_settings(&OutboundSettings {
        proxy: Some(proxy.to_string()),
        no_proxy: None,
        extra_ca_file: ca.map(ScratchFile::path_str),
        proxy_resolves_names: None,
    })
    .expect("outbound settings")
}

fn get(url: &str) -> reqwest::Request {
    reqwest::Request::new(reqwest::Method::GET, reqwest::Url::parse(url).expect("url"))
}

#[tokio::test]
async fn an_https_hop_connects_to_the_checked_address_and_verifies_the_host_name() {
    let ca = TestCa::new("Bank Inspection Root");
    let upstream = TlsUpstream::start(&ca, UPSTREAM_HOST).await;
    let routes = HashMap::from([(
        format!("93.184.216.34:{}", upstream.port),
        upstream.address(),
    )]);
    let proxy = TestProxy::start(routes).await;
    let bundle = ScratchFile::with_contents("bundle.pem", ca.pem.as_bytes());
    let network = network(&proxy.url_with_credentials("svc", "pass"), Some(&bundle));

    let response = send_pinned(
        &network,
        get(&format!(
            "https://{UPSTREAM_HOST}:{}/page?q=1",
            upstream.port
        )),
        &[pinned(upstream.port)],
        LONG,
    )
    .await
    .expect("pinned request");

    assert_eq!(response.status(), 200);
    assert_eq!(response.text().await.expect("body"), "ok");
    let seen = proxy.requests();
    assert_eq!(seen.len(), 1);
    assert_eq!(seen[0].method, "CONNECT");
    assert_eq!(seen[0].target, format!("93.184.216.34:{}", upstream.port));
    assert!(seen[0].authorization.is_some());
    assert_eq!(
        upstream.request_lines(),
        vec![String::from("GET /page?q=1 HTTP/1.1")]
    );
}

#[tokio::test]
async fn a_pinned_https_hop_never_accepts_a_certificate_for_another_name() {
    let ca = TestCa::new("Bank Inspection Root");
    let upstream = TlsUpstream::start(&ca, "other.test").await;
    let routes = HashMap::from([(
        format!("93.184.216.34:{}", upstream.port),
        upstream.address(),
    )]);
    let proxy = TestProxy::start(routes).await;
    let bundle = ScratchFile::with_contents("bundle.pem", ca.pem.as_bytes());

    let outcome = send_pinned(
        &network(&proxy.url(), Some(&bundle)),
        get(&format!("https://{UPSTREAM_HOST}:{}/", upstream.port)),
        &[pinned(upstream.port)],
        LONG,
    )
    .await;

    assert!(outcome.is_err());
    assert!(upstream.request_lines().is_empty());
}

#[tokio::test]
async fn a_plain_http_hop_is_absolute_form_to_the_checked_address_with_the_host_header() {
    let proxy = TestProxy::start(HashMap::new()).await;

    let response = send_pinned(
        &network(&proxy.url(), None),
        get("http://plain.test:8080/doc?x=1"),
        &[pinned(8080)],
        LONG,
    )
    .await
    .expect("forwarded request");

    assert_eq!(response.status(), 200);
    let seen = proxy.requests();
    assert_eq!(seen[0].method, "GET");
    assert_eq!(seen[0].target, "http://93.184.216.34:8080/doc?x=1");
    assert_eq!(seen[0].host.as_deref(), Some("plain.test:8080"));
}

#[tokio::test]
async fn the_next_checked_address_is_tried_when_the_proxy_refuses_one() {
    let ca = TestCa::new("Bank Inspection Root");
    let upstream = TlsUpstream::start(&ca, UPSTREAM_HOST).await;
    let routes = HashMap::from([(
        format!("93.184.216.35:{}", upstream.port),
        upstream.address(),
    )]);
    let proxy = TestProxy::start(routes).await;
    let bundle = ScratchFile::with_contents("bundle.pem", ca.pem.as_bytes());

    let response = send_pinned(
        &network(&proxy.url(), Some(&bundle)),
        get(&format!("https://{UPSTREAM_HOST}:{}/", upstream.port)),
        &[
            pinned(upstream.port),
            SocketAddr::from(([93, 184, 216, 35], upstream.port)),
        ],
        LONG,
    )
    .await
    .expect("second address");

    assert_eq!(response.status(), 200);
    assert_eq!(proxy.requests().len(), 2);
}

#[tokio::test]
async fn pinned_sending_needs_a_proxy_and_at_least_one_address() {
    let direct = OutboundNetwork::default();
    assert!(
        send_pinned(&direct, get("https://example.test/"), &[pinned(443)], LONG)
            .await
            .is_err()
    );
    let proxy = TestProxy::start(HashMap::new()).await;
    assert!(
        send_pinned(
            &network(&proxy.url(), None),
            get("https://example.test/"),
            &[],
            LONG
        )
        .await
        .is_err()
    );
    assert!(proxy.requests().is_empty());
}

#[tokio::test]
async fn a_by_name_https_hop_lets_the_proxy_resolve_the_host_name() {
    let ca = TestCa::new("Bank Inspection Root");
    let upstream = TlsUpstream::start(&ca, UPSTREAM_HOST).await;
    let routes = HashMap::from([(
        format!("{UPSTREAM_HOST}:{}", upstream.port),
        upstream.address(),
    )]);
    let proxy = TestProxy::start(routes).await;
    let bundle = ScratchFile::with_contents("bundle.pem", ca.pem.as_bytes());

    let response = send_by_name(
        &network(&proxy.url(), Some(&bundle)),
        get(&format!("https://{UPSTREAM_HOST}:{}/named", upstream.port)),
        LONG,
    )
    .await
    .expect("by-name request");

    assert_eq!(response.status(), 200);
    assert_eq!(
        proxy.requests()[0].target,
        format!("{UPSTREAM_HOST}:{}", upstream.port)
    );
}

#[tokio::test]
async fn a_by_name_http_hop_is_absolute_form_with_the_host_name() {
    let proxy = TestProxy::start(HashMap::new()).await;

    let response = send_by_name(
        &network(&proxy.url(), None),
        get("http://plain.test:8080/doc"),
        LONG,
    )
    .await
    .expect("forwarded request");

    assert_eq!(response.status(), 200);
    let seen = proxy.requests();
    assert_eq!(seen[0].target, "http://plain.test:8080/doc");
    assert_eq!(seen[0].host.as_deref(), Some("plain.test:8080"));
}

const DEADLINE: std::time::Duration = std::time::Duration::from_millis(400);

async fn stalling(behaviour: Behaviour) -> (TlsUpstream, TestProxy, ScratchFile, OutboundNetwork) {
    let ca = TestCa::new("Bank Inspection Root");
    let upstream = TlsUpstream::start_with(&ca, UPSTREAM_HOST, behaviour).await;
    let routes = HashMap::from([(
        format!("93.184.216.34:{}", upstream.port),
        upstream.address(),
    )]);
    let proxy = TestProxy::start(routes).await;
    let bundle = ScratchFile::with_contents("bundle.pem", ca.pem.as_bytes());
    let network = network(&proxy.url(), Some(&bundle));
    (upstream, proxy, bundle, network)
}

#[tokio::test]
async fn the_deadline_ends_a_pinned_request_to_an_endpoint_that_never_answers() {
    let (upstream, _proxy, _bundle, network) = stalling(Behaviour::NeverAnswer).await;
    let started = std::time::Instant::now();
    let outcome = send_pinned(
        &network,
        get(&format!("https://{UPSTREAM_HOST}:{}/token", upstream.port)),
        &[pinned(upstream.port)],
        DEADLINE,
    )
    .await;
    assert!(matches!(outcome, Err(PinnedError::Timeout)));
    assert!(started.elapsed() < std::time::Duration::from_secs(3));
}

#[tokio::test]
async fn the_deadline_also_bounds_reading_the_body() {
    let (upstream, _proxy, _bundle, network) = stalling(Behaviour::HeadersThenStall).await;
    let started = std::time::Instant::now();
    let response = send_pinned(
        &network,
        get(&format!("https://{UPSTREAM_HOST}:{}/token", upstream.port)),
        &[pinned(upstream.port)],
        DEADLINE,
    )
    .await
    .expect("headers arrive");
    assert!(response.bytes().await.is_err());
    assert!(started.elapsed() < std::time::Duration::from_secs(3));
}

#[tokio::test]
async fn the_deadline_covers_by_name_requests_too() {
    let ca = TestCa::new("Bank Inspection Root");
    let upstream = TlsUpstream::start_with(&ca, UPSTREAM_HOST, Behaviour::NeverAnswer).await;
    let routes = HashMap::from([(
        format!("{UPSTREAM_HOST}:{}", upstream.port),
        upstream.address(),
    )]);
    let proxy = TestProxy::start(routes).await;
    let bundle = ScratchFile::with_contents("bundle.pem", ca.pem.as_bytes());
    let outcome = send_by_name(
        &network(&proxy.url(), Some(&bundle)),
        get(&format!("https://{UPSTREAM_HOST}:{}/token", upstream.port)),
        DEADLINE,
    )
    .await;
    assert!(matches!(outcome, Err(PinnedError::Timeout)));
}
