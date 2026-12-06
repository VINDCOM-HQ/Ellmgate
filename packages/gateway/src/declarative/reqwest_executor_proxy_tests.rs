use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::Arc;

use async_trait::async_trait;

use super::*;
use crate::outbound::test_support::{ScratchFile, TestCa, TestProxy, TlsUpstream, UPSTREAM_HOST};
use crate::outbound::{OutboundNetwork, OutboundSettings};
use crate::web::fetch::HostResolver;

struct MapResolver;

#[async_trait]
impl HostResolver for MapResolver {
    async fn resolve(&self, host: &str, port: u16) -> Result<Vec<SocketAddr>, String> {
        match host {
            "upstream.test" => Ok(vec![SocketAddr::from(([93, 184, 216, 34], port))]),
            "rebind.test" => Ok(vec![SocketAddr::from(([169, 254, 169, 254], port))]),
            _ => Err(String::from("no answer")),
        }
    }
}

fn get(url: String) -> RenderedRequest {
    RenderedRequest {
        method: ellmgate_declarative::Method::Get,
        url,
        headers: Vec::new(),
        body: None,
    }
}

fn host_of(url: &str) -> Vec<String> {
    reqwest::Url::parse(url)
        .ok()
        .and_then(|url| {
            url.host_str()
                .map(|host| host.trim_matches(['[', ']']).to_string())
        })
        .into_iter()
        .collect()
}

async fn call(
    executor: &ReqwestExecutor,
    url: String,
    timeout_ms: u64,
) -> Result<ellmgate_declarative::UpstreamResponse, String> {
    let allowed = host_of(&url);
    executor
        .send(
            &get(url),
            &allowed,
            std::time::Duration::from_millis(timeout_ms),
        )
        .await
        .map(ellmgate_declarative::UpstreamResponse::from_raw)
}

fn proxied(proxy: &TestProxy, bundle: Option<&ScratchFile>) -> OutboundNetwork {
    OutboundNetwork::from_settings(&OutboundSettings {
        proxy: Some(proxy.url()),
        no_proxy: None,
        extra_ca_file: bundle.map(ScratchFile::path_str),
        proxy_resolves_names: None,
    })
    .expect("outbound settings")
}

#[tokio::test]
async fn proxied_declarative_calls_connect_to_the_checked_address() {
    let ca = TestCa::new("Bank Inspection Root");
    let upstream = TlsUpstream::start(&ca, UPSTREAM_HOST).await;
    let proxy = TestProxy::start(HashMap::from([(
        format!("93.184.216.34:{}", upstream.port),
        upstream.address(),
    )]))
    .await;
    let bundle = ScratchFile::with_contents("bundle.pem", ca.pem.as_bytes());
    let executor = ReqwestExecutor::with_outbound(proxied(&proxy, Some(&bundle)))
        .with_resolver(Arc::new(MapResolver));

    let response = call(&executor, upstream.url("/v1/items"), 10_000)
        .await
        .expect("declarative call through the proxy");

    assert_eq!(response.status, 200);
    let seen = proxy.requests();
    assert_eq!(seen.len(), 1);
    assert_eq!(seen[0].method, "CONNECT");
    assert_eq!(seen[0].target, format!("93.184.216.34:{}", upstream.port));
    assert_eq!(
        upstream.request_lines(),
        vec![String::from("GET /v1/items HTTP/1.1")]
    );
}

#[tokio::test]
async fn proxied_declarative_calls_refuse_unresolvable_and_private_names() {
    let proxy = TestProxy::start(HashMap::new()).await;
    let executor =
        ReqwestExecutor::with_outbound(proxied(&proxy, None)).with_resolver(Arc::new(MapResolver));
    for raw in [
        "https://only-internal-dns.test/x",
        "https://rebind.test/x",
        "http://10.0.0.5/x",
        "http://169.254.169.254/latest",
        "http://[::ffff:10.0.0.1]/x",
        "http://localhost/x",
    ] {
        assert!(call(&executor, raw.into(), 1_000).await.is_err(), "{raw}");
    }
    assert!(proxy.requests().is_empty());
}

#[tokio::test]
async fn with_proxy_name_resolution_on_unresolvable_names_go_to_the_proxy_by_name() {
    let ca = TestCa::new("Bank Inspection Root");
    let upstream = TlsUpstream::start(&ca, "internal-only.test").await;
    let proxy = TestProxy::start(HashMap::from([(
        format!("internal-only.test:{}", upstream.port),
        upstream.address(),
    )]))
    .await;
    let bundle = ScratchFile::with_contents("bundle.pem", ca.pem.as_bytes());
    let network = OutboundNetwork::from_settings(&OutboundSettings {
        proxy: Some(proxy.url()),
        no_proxy: None,
        extra_ca_file: Some(bundle.path_str()),
        proxy_resolves_names: Some(String::from("on")),
    })
    .expect("outbound settings");
    let executor = ReqwestExecutor::with_outbound(network).with_resolver(Arc::new(MapResolver));

    let response = call(
        &executor,
        format!("https://internal-only.test:{}/v1/items", upstream.port),
        10_000,
    )
    .await
    .expect("by-name declarative call");

    assert_eq!(response.status, 200);
    assert_eq!(
        proxy.requests()[0].target,
        format!("internal-only.test:{}", upstream.port)
    );
    for raw in [
        "https://rebind.test/x",
        "http://10.0.0.5/x",
        "http://localhost/x",
        "https://db.internal/x",
        "https://intranet/x",
        "https://metadata.goog/x",
    ] {
        assert!(call(&executor, raw.into(), 1_000).await.is_err(), "{raw}");
    }
    assert_eq!(proxy.requests().len(), 1);
}
