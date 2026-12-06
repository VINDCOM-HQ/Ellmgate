use crate::accept_gate::AcceptGate;
use crate::allowlist::Allowlist;
use crate::config::{EgressOptions, ProxyConfig};
use crate::http_proxy::HttpProxy;
use crate::socks5_proxy::Socks5Proxy;
use crate::upstream_proxy::UpstreamProxies;
use crate::web_policy::WebPolicy;
use std::net::SocketAddr;
use std::sync::atomic::AtomicU64;
use std::sync::Arc;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, watch};

struct FakeUpstream {
    address: SocketAddr,
    heads: mpsc::UnboundedReceiver<String>,
}

async fn read_head(stream: &mut TcpStream) -> String {
    let mut head = Vec::new();
    let mut byte = [0u8; 1];
    while !head.ends_with(b"\r\n\r\n") {
        if stream.read(&mut byte).await.unwrap_or(0) != 1 {
            break;
        }
        head.push(byte[0]);
    }
    String::from_utf8_lossy(&head).to_string()
}

async fn fake_upstream(connect_status: &'static str) -> FakeUpstream {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let address = listener.local_addr().unwrap();
    let (sender, heads) = mpsc::unbounded_channel();
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            let sender = sender.clone();
            tokio::spawn(async move {
                let head = read_head(&mut stream).await;
                let is_connect = head.starts_with("CONNECT ");
                let _ = sender.send(head);
                if !is_connect {
                    let _ = stream
                        .write_all(
                            b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok",
                        )
                        .await;
                    return;
                }
                let reply = format!("HTTP/1.1 {connect_status}\r\n\r\n");
                let _ = stream.write_all(reply.as_bytes()).await;
                if !connect_status.starts_with("200") {
                    return;
                }
                let mut byte = [0u8; 1];
                if stream.read(&mut byte).await.unwrap_or(0) == 1 {
                    let _ = stream.write_all(&byte).await;
                }
            });
        }
    });
    FakeUpstream { address, heads }
}

async fn direct_echo() -> SocketAddr {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            tokio::spawn(async move {
                let mut byte = [0u8; 1];
                if stream.read(&mut byte).await.unwrap_or(0) == 1 {
                    let _ = stream.write_all(&byte).await;
                }
            });
        }
    });
    address
}

fn config(upstream: Option<(SocketAddr, &str)>, deny_loopback: bool) -> ProxyConfig {
    let policy = WebPolicy::from_json(
        br#"{"enabled":true,"mode":"blocklist","blockedDomains":["facebook.com"],"allowedDomains":[]}"#,
    )
    .unwrap();
    let upstream = upstream.and_then(|(address, no_proxy)| {
        let url = format!("http://user:p%40ss@{address}");
        let no_proxy = no_proxy.to_string();
        UpstreamProxies::from_lookup(move |name| match name {
            "HTTPS_PROXY" | "HTTP_PROXY" => Some(url.clone()),
            "NO_PROXY" => Some(no_proxy.clone()),
            _ => None,
        })
    });
    ProxyConfig::new(Vec::new(), false, 0)
        .with_web_policy(Some(Arc::new(policy)), true)
        .with_egress_options(EgressOptions {
            report_decisions: false,
            deny_loopback,
            internet_only: false,
            upstream,
        })
}

async fn serve_http(config: ProxyConfig) -> (SocketAddr, watch::Sender<bool>) {
    let proxy = Arc::new(HttpProxy::new(
        Arc::new(Allowlist::from_args(&[]).unwrap()),
        crate::test_util::audit_noop().await,
        Arc::new(AtomicU64::new(0)),
        false,
        config,
        AcceptGate::new(64, 1000),
    ));
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let address = listener.local_addr().unwrap();
    let (shutdown, receiver) = watch::channel(false);
    tokio::spawn(async move { proxy.serve(listener, receiver).await });
    (address, shutdown)
}

async fn serve_socks(config: ProxyConfig) -> (SocketAddr, watch::Sender<bool>) {
    let proxy = Arc::new(Socks5Proxy::new(
        Arc::new(Allowlist::from_args(&[]).unwrap()),
        crate::test_util::audit_noop().await,
        Arc::new(AtomicU64::new(0)),
        false,
        config,
        AcceptGate::new(64, 1000),
    ));
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let address = listener.local_addr().unwrap();
    let (shutdown, receiver) = watch::channel(false);
    tokio::spawn(async move { proxy.serve(listener, receiver).await });
    (address, shutdown)
}

async fn http_connect(proxy: SocketAddr, target: &str) -> (String, TcpStream) {
    let mut client = TcpStream::connect(proxy).await.unwrap();
    client
        .write_all(format!("CONNECT {target} HTTP/1.1\r\nHost: {target}\r\n\r\n").as_bytes())
        .await
        .unwrap();
    let head = read_head(&mut client).await;
    (head, client)
}

async fn assert_echo(client: &mut TcpStream) {
    client.write_all(b"Z").await.unwrap();
    let mut byte = [0u8; 1];
    assert_eq!(client.read(&mut byte).await.unwrap(), 1);
    assert_eq!(byte[0], b'Z');
}

#[tokio::test]
async fn an_allowed_connect_is_chained_through_the_upstream_with_credentials() {
    let mut upstream = fake_upstream("200 Connection established").await;
    let (proxy, _shutdown) = serve_http(config(Some((upstream.address, "")), false)).await;
    let (head, mut client) = http_connect(proxy, "docs.rs:443").await;
    assert!(head.starts_with("HTTP/1.1 200"), "{head}");
    assert_echo(&mut client).await;
    let seen = upstream.heads.recv().await.unwrap();
    assert!(
        seen.starts_with("CONNECT docs.rs:443 HTTP/1.1\r\n"),
        "{seen}"
    );
    assert!(
        seen.contains("Proxy-Authorization: Basic dXNlcjpwQHNz\r\n"),
        "{seen}"
    );
}

#[tokio::test]
async fn a_blocked_host_never_reaches_the_upstream() {
    let mut upstream = fake_upstream("200 Connection established").await;
    let (proxy, _shutdown) = serve_http(config(Some((upstream.address, "")), false)).await;
    let (head, _client) = http_connect(proxy, "www.facebook.com:443").await;
    assert!(head.starts_with("HTTP/1.1 403"), "{head}");
    assert!(upstream.heads.try_recv().is_err());
}

#[tokio::test]
async fn an_upstream_refusal_becomes_a_bad_gateway() {
    let upstream = fake_upstream("407 Proxy Authentication Required").await;
    let (proxy, _shutdown) = serve_http(config(Some((upstream.address, "")), false)).await;
    let (head, _client) = http_connect(proxy, "docs.rs:443").await;
    assert!(head.starts_with("HTTP/1.1 502"), "{head}");
}

#[tokio::test]
async fn no_proxy_and_local_hosts_bypass_the_upstream() {
    let mut upstream = fake_upstream("200 Connection established").await;
    let echo = direct_echo().await;
    let (proxy, _shutdown) = serve_http(config(
        Some((upstream.address, "localhost,127.0.0.1")),
        false,
    ))
    .await;
    let (head, mut client) = http_connect(proxy, &format!("127.0.0.1:{}", echo.port())).await;
    assert!(head.starts_with("HTTP/1.1 200"), "{head}");
    assert_echo(&mut client).await;
    assert!(upstream.heads.try_recv().is_err());
}

#[tokio::test]
async fn plain_http_is_forwarded_in_absolute_form_with_credentials() {
    let mut upstream = fake_upstream("200 Connection established").await;
    let (proxy, _shutdown) = serve_http(config(Some((upstream.address, "")), false)).await;
    let mut client = TcpStream::connect(proxy).await.unwrap();
    client
        .write_all(b"GET http://docs.rs/crates?q=1 HTTP/1.1\r\nHost: docs.rs\r\nProxy-Authorization: Basic Y2hpbGQ6Zm9yZ2Vk\r\n\r\n")
        .await
        .unwrap();
    let mut response = Vec::new();
    let _ = client.read_to_end(&mut response).await;
    assert!(String::from_utf8_lossy(&response).ends_with("ok"));
    let seen = upstream.heads.recv().await.unwrap();
    assert!(
        seen.starts_with("GET http://docs.rs/crates?q=1 HTTP/1.1\r\n"),
        "{seen}"
    );
    assert!(
        seen.contains("Proxy-Authorization: Basic dXNlcjpwQHNz\r\n"),
        "{seen}"
    );
    assert!(!seen.contains("Y2hpbGQ6Zm9yZ2Vk"), "{seen}");
}

#[tokio::test]
async fn socks_requests_are_chained_through_the_upstream_tunnel() {
    let mut upstream = fake_upstream("200 Connection established").await;
    let (proxy, _shutdown) = serve_socks(config(Some((upstream.address, "")), false)).await;
    let mut client = TcpStream::connect(proxy).await.unwrap();
    client.write_all(&[0x05, 0x01, 0x00]).await.unwrap();
    let mut method = [0u8; 2];
    client.read_exact(&mut method).await.unwrap();
    let name = b"docs.rs";
    let mut request = vec![0x05, 0x01, 0x00, 0x03, name.len() as u8];
    request.extend_from_slice(name);
    request.extend_from_slice(&443u16.to_be_bytes());
    client.write_all(&request).await.unwrap();
    let mut reply = [0u8; 10];
    client.read_exact(&mut reply).await.unwrap();
    assert_eq!(reply[1], 0x00);
    assert_echo(&mut client).await;
    let seen = upstream.heads.recv().await.unwrap();
    assert!(
        seen.starts_with("CONNECT docs.rs:443 HTTP/1.1\r\n"),
        "{seen}"
    );
}

#[tokio::test]
async fn deny_loopback_refuses_every_route_to_this_machine() {
    let echo = direct_echo().await;
    let (proxy, _shutdown) = serve_http(config(None, true)).await;
    for target in [
        format!("127.0.0.1:{}", echo.port()),
        format!("localhost:{}", echo.port()),
        format!("[::1]:{}", echo.port()),
        format!("0.0.0.0:{}", echo.port()),
        format!("app.localhost:{}", echo.port()),
    ] {
        let (head, _client) = http_connect(proxy, &target).await;
        assert!(head.starts_with("HTTP/1.1 403"), "{target}: {head}");
    }
    let (open_proxy, _open_shutdown) = serve_http(config(None, false)).await;
    let (head, mut client) = http_connect(open_proxy, &format!("127.0.0.1:{}", echo.port())).await;
    assert!(head.starts_with("HTTP/1.1 200"), "{head}");
    assert_echo(&mut client).await;
}

fn upstream_for(url: String, no_proxy: &str) -> Option<UpstreamProxies> {
    let no_proxy = no_proxy.to_string();
    UpstreamProxies::from_lookup(move |name| match name {
        "HTTPS_PROXY" | "HTTP_PROXY" => Some(url.clone()),
        "NO_PROXY" => Some(no_proxy.clone()),
        _ => None,
    })
}

async fn serve_http_allowing(
    config: ProxyConfig,
    hosts: &[&str],
) -> (SocketAddr, watch::Sender<bool>) {
    let patterns: Vec<String> = hosts.iter().map(|host| host.to_string()).collect();
    let proxy = Arc::new(HttpProxy::new(
        Arc::new(Allowlist::from_args(&patterns).unwrap()),
        crate::test_util::audit_noop().await,
        Arc::new(AtomicU64::new(0)),
        false,
        config,
        AcceptGate::new(64, 1000),
    ));
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let address = listener.local_addr().unwrap();
    let (shutdown, receiver) = watch::channel(false);
    tokio::spawn(async move { proxy.serve(listener, receiver).await });
    (address, shutdown)
}

fn allow_host_config(upstream: Option<UpstreamProxies>) -> ProxyConfig {
    ProxyConfig::new(Vec::new(), false, 0).with_egress_options(EgressOptions {
        report_decisions: false,
        deny_loopback: false,
        internet_only: false,
        upstream,
    })
}

fn resolving(proxies: Option<UpstreamProxies>) -> Option<UpstreamProxies> {
    proxies.map(|proxies| proxies.with_resolves_names(true))
}

async fn plain_get(proxy: SocketAddr, url: &str, host: &str) -> String {
    let mut client = TcpStream::connect(proxy).await.unwrap();
    client
        .write_all(format!("GET {url} HTTP/1.1\r\nHost: {host}\r\n\r\n").as_bytes())
        .await
        .unwrap();
    let mut response = Vec::new();
    let _ = client.read_to_end(&mut response).await;
    String::from_utf8_lossy(&response).to_string()
}

#[tokio::test]
async fn allow_host_mode_refuses_a_name_this_device_cannot_resolve_by_default() {
    let mut upstream = fake_upstream("200 Connection established").await;
    let config = allow_host_config(upstream_for(format!("http://{}", upstream.address), ""));
    let (proxy, _shutdown) = serve_http_allowing(config, &["docs.invalid"]).await;
    let (head, _client) = http_connect(proxy, "docs.invalid:443").await;
    assert!(head.starts_with("HTTP/1.1 502"), "{head}");
    let response = plain_get(proxy, "http://docs.invalid/x", "docs.invalid").await;
    assert!(response.starts_with("HTTP/1.1 502"), "{response}");
    assert!(upstream.heads.try_recv().is_err());
}

#[tokio::test]
async fn allow_host_mode_sends_plain_http_for_an_unresolvable_name_by_name_when_allowed() {
    let mut upstream = fake_upstream("200 Connection established").await;
    let config = allow_host_config(resolving(upstream_for(
        format!("http://{}", upstream.address),
        "",
    )));
    let (proxy, _shutdown) = serve_http_allowing(config, &["docs.invalid"]).await;
    let response = plain_get(proxy, "http://docs.invalid/x", "docs.invalid").await;
    assert!(response.ends_with("ok"), "{response}");
    let seen = upstream.heads.recv().await.unwrap();
    assert!(
        seen.starts_with("GET http://docs.invalid/x HTTP/1.1\r\n"),
        "{seen}"
    );
}

#[tokio::test]
async fn allow_host_mode_chains_allowed_hosts_through_the_upstream() {
    let mut upstream = fake_upstream("200 Connection established").await;
    let config = allow_host_config(resolving(upstream_for(
        format!("http://{}", upstream.address),
        "",
    )));
    let (proxy, _shutdown) = serve_http_allowing(config, &["docs.invalid"]).await;
    let (head, mut client) = http_connect(proxy, "docs.invalid:443").await;
    assert!(head.starts_with("HTTP/1.1 200"), "{head}");
    assert_echo(&mut client).await;
    let seen = upstream.heads.recv().await.unwrap();
    assert!(
        seen.starts_with("CONNECT docs.invalid:443 HTTP/1.1\r\n"),
        "{seen}"
    );
}

#[tokio::test]
async fn allow_host_mode_never_sends_a_host_outside_the_allowlist_upstream() {
    let mut upstream = fake_upstream("200 Connection established").await;
    let config = allow_host_config(upstream_for(format!("http://{}", upstream.address), ""));
    let (proxy, _shutdown) = serve_http_allowing(config, &["docs.invalid"]).await;
    let (head, _client) = http_connect(proxy, "evil.example:443").await;
    assert!(head.starts_with("HTTP/1.1 403"), "{head}");
    assert!(upstream.heads.try_recv().is_err());
}

struct TlsUpstream {
    address: SocketAddr,
    authority_pem: String,
    heads: mpsc::UnboundedReceiver<String>,
}

async fn tls_fake_upstream() -> TlsUpstream {
    use rustls::pki_types::pem::PemObject;
    let authority_key = rcgen::KeyPair::generate().unwrap();
    let mut authority_params = rcgen::CertificateParams::new(Vec::<String>::new()).unwrap();
    authority_params.is_ca = rcgen::IsCa::Ca(rcgen::BasicConstraints::Unconstrained);
    let authority = authority_params.self_signed(&authority_key).unwrap();
    let issuer = rcgen::Issuer::new(authority_params, authority_key);
    let server_key = rcgen::KeyPair::generate().unwrap();
    let server = rcgen::CertificateParams::new(vec!["localhost".to_string()])
        .unwrap()
        .signed_by(&server_key, &issuer)
        .unwrap();
    let chain =
        vec![rustls::pki_types::CertificateDer::from_pem_slice(server.pem().as_bytes()).unwrap()];
    let key =
        rustls::pki_types::PrivateKeyDer::from_pem_slice(server_key.serialize_pem().as_bytes())
            .unwrap();
    let config = rustls::ServerConfig::builder_with_provider(Arc::new(
        rustls::crypto::ring::default_provider(),
    ))
    .with_safe_default_protocol_versions()
    .unwrap()
    .with_no_client_auth()
    .with_single_cert(chain, key)
    .unwrap();
    let acceptor = tokio_rustls::TlsAcceptor::from(Arc::new(config));
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let address = listener.local_addr().unwrap();
    let (sender, heads) = mpsc::unbounded_channel();
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            let acceptor = acceptor.clone();
            let sender = sender.clone();
            tokio::spawn(async move {
                let Ok(mut tls) = acceptor.accept(stream).await else {
                    return;
                };
                let mut head = Vec::new();
                let mut byte = [0u8; 1];
                while !head.ends_with(b"\r\n\r\n") {
                    if tls.read(&mut byte).await.unwrap_or(0) != 1 {
                        return;
                    }
                    head.push(byte[0]);
                }
                let _ = sender.send(String::from_utf8_lossy(&head).to_string());
                let _ = tls
                    .write_all(b"HTTP/1.1 200 Connection established\r\n\r\n")
                    .await;
                if tls.read(&mut byte).await.unwrap_or(0) == 1 {
                    let _ = tls.write_all(&byte).await;
                }
            });
        }
    });
    TlsUpstream {
        address,
        authority_pem: authority.pem(),
        heads,
    }
}

#[tokio::test]
async fn an_https_upstream_is_reached_over_tls_with_a_managed_authority() {
    let mut upstream = tls_fake_upstream().await;
    let trust = crate::upstream_tls::client_config_from_pem(Some(&upstream.authority_pem)).unwrap();
    let proxies = upstream_for(format!("https://localhost:{}", upstream.address.port()), "")
        .map(|proxies| proxies.with_trust(trust));
    let (proxy, _shutdown) = serve_http(config_with(proxies)).await;
    let (head, mut client) = http_connect(proxy, "docs.rs:443").await;
    assert!(head.starts_with("HTTP/1.1 200"), "{head}");
    assert_echo(&mut client).await;
    let seen = upstream.heads.recv().await.unwrap();
    assert!(
        seen.starts_with("CONNECT docs.rs:443 HTTP/1.1\r\n"),
        "{seen}"
    );
}

#[tokio::test]
async fn an_https_upstream_with_an_unknown_authority_is_refused() {
    let mut upstream = tls_fake_upstream().await;
    let proxies = upstream_for(format!("https://localhost:{}", upstream.address.port()), "");
    let (proxy, _shutdown) = serve_http(config_with(proxies)).await;
    let (head, _client) = http_connect(proxy, "docs.rs:443").await;
    assert!(head.starts_with("HTTP/1.1 502"), "{head}");
    assert!(upstream.heads.try_recv().is_err());
}

fn config_with(upstream: Option<UpstreamProxies>) -> ProxyConfig {
    let policy = WebPolicy::from_json(
        br#"{"enabled":true,"mode":"blocklist","blockedDomains":["facebook.com"],"allowedDomains":[]}"#,
    )
    .unwrap();
    ProxyConfig::new(Vec::new(), false, 0)
        .with_web_policy(Some(Arc::new(policy)), true)
        .with_egress_options(EgressOptions {
            report_decisions: false,
            deny_loopback: false,
            internet_only: false,
            upstream,
        })
}
