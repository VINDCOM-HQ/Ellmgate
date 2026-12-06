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

const PRIVATE_TARGETS: &[&str] = &[
    "10.0.0.5:443",
    "172.16.4.2:80",
    "192.168.1.9:8080",
    "169.254.169.254:80",
    "100.64.0.1:443",
    "[fd00::1]:443",
    "[fe80::1]:443",
];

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

async fn local_echo() -> SocketAddr {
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

struct Upstream {
    address: SocketAddr,
    heads: mpsc::UnboundedReceiver<String>,
}

async fn tunnelling_upstream() -> Upstream {
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let address = listener.local_addr().unwrap();
    let (sender, heads) = mpsc::unbounded_channel();
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            let sender = sender.clone();
            tokio::spawn(async move {
                let head = read_head(&mut stream).await;
                let connect = head.starts_with("CONNECT ");
                let _ = sender.send(head);
                if !connect {
                    let _ = stream
                        .write_all(
                            b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok",
                        )
                        .await;
                    return;
                }
                let _ = stream
                    .write_all(b"HTTP/1.1 200 Connection established\r\n\r\n")
                    .await;
                let mut byte = [0u8; 1];
                if stream.read(&mut byte).await.unwrap_or(0) == 1 {
                    let _ = stream.write_all(&byte).await;
                }
            });
        }
    });
    Upstream { address, heads }
}

fn upstream_at(address: SocketAddr, no_proxy: &str) -> Option<UpstreamProxies> {
    let url = format!("http://{address}");
    let no_proxy = no_proxy.to_string();
    UpstreamProxies::from_lookup(move |name| match name {
        "HTTPS_PROXY" | "HTTP_PROXY" => Some(url.clone()),
        "NO_PROXY" => Some(no_proxy.clone()),
        _ => None,
    })
}

fn internet_only(policy: bool, upstream: Option<UpstreamProxies>) -> ProxyConfig {
    let web_policy = policy.then(|| {
        Arc::new(
            WebPolicy::from_json(
                br#"{"enabled":true,"mode":"blocklist","blockedDomains":["facebook.com"],"allowedDomains":[],"allowLocalServices":true}"#,
            )
            .unwrap(),
        )
    });
    ProxyConfig::new(Vec::new(), false, 0)
        .with_web_policy(web_policy, true)
        .with_egress_options(EgressOptions {
            report_decisions: false,
            deny_loopback: false,
            internet_only: true,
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

async fn plain_get(proxy: SocketAddr, authority: &str) -> String {
    let mut client = TcpStream::connect(proxy).await.unwrap();
    client
        .write_all(
            format!("GET http://{authority}/ HTTP/1.1\r\nHost: {authority}\r\n\r\n").as_bytes(),
        )
        .await
        .unwrap();
    let mut response = Vec::new();
    let _ = client.read_to_end(&mut response).await;
    String::from_utf8_lossy(&response).to_string()
}

async fn socks_reply(proxy: SocketAddr, name: &str, port: u16) -> u8 {
    let mut client = TcpStream::connect(proxy).await.unwrap();
    client.write_all(&[0x05, 0x01, 0x00]).await.unwrap();
    let mut method = [0u8; 2];
    client.read_exact(&mut method).await.unwrap();
    let mut request = vec![0x05, 0x01, 0x00, 0x03, name.len() as u8];
    request.extend_from_slice(name.as_bytes());
    request.extend_from_slice(&port.to_be_bytes());
    client.write_all(&request).await.unwrap();
    let mut reply = [0u8; 2];
    match client.read_exact(&mut reply).await {
        Ok(_) => reply[1],
        Err(_) => 0xff,
    }
}

fn this_machine(port: u16) -> Vec<String> {
    vec![
        format!("127.0.0.1:{port}"),
        format!("localhost:{port}"),
        format!("[::1]:{port}"),
        format!("0.0.0.0:{port}"),
        format!("app.localhost:{port}"),
    ]
}

#[tokio::test]
async fn an_internet_only_proxy_never_tunnels_to_this_machine_or_a_private_network() {
    let echo = local_echo().await;
    for policy in [false, true] {
        let (proxy, _shutdown) = serve_http(internet_only(policy, None)).await;
        let targets = this_machine(echo.port())
            .into_iter()
            .chain(PRIVATE_TARGETS.iter().map(|target| target.to_string()));
        for target in targets {
            let (head, _client) = http_connect(proxy, &target).await;
            assert!(
                head.starts_with("HTTP/1.1 403"),
                "{policy} {target}: {head}"
            );
        }
    }
}

#[tokio::test]
async fn an_internet_only_proxy_never_forwards_plain_http_to_this_machine() {
    let echo = local_echo().await;
    let (proxy, _shutdown) = serve_http(internet_only(false, None)).await;
    for target in [
        format!("127.0.0.1:{}", echo.port()),
        String::from("10.0.0.5:80"),
    ] {
        let response = plain_get(proxy, &target).await;
        assert!(response.starts_with("HTTP/1.1 403"), "{target}: {response}");
    }
}

#[tokio::test]
async fn an_internet_only_socks_proxy_never_connects_to_this_machine() {
    let echo = local_echo().await;
    let (proxy, _shutdown) = serve_socks(internet_only(false, None)).await;
    for name in ["127.0.0.1", "localhost"] {
        assert_ne!(socks_reply(proxy, name, echo.port()).await, 0x00, "{name}");
    }
    assert_ne!(socks_reply(proxy, "10.0.0.5", 443).await, 0x00);
}

#[tokio::test]
async fn an_internet_only_proxy_still_reaches_the_internet_through_a_corporate_upstream() {
    let mut upstream = tunnelling_upstream().await;
    let (proxy, _shutdown) =
        serve_http(internet_only(false, upstream_at(upstream.address, ""))).await;
    let (head, mut client) = http_connect(proxy, "151.101.1.69:443").await;
    assert!(head.starts_with("HTTP/1.1 200"), "{head}");
    client.write_all(b"Z").await.unwrap();
    let mut byte = [0u8; 1];
    assert_eq!(client.read(&mut byte).await.unwrap(), 1);
    let seen = upstream.heads.recv().await.unwrap();
    assert!(
        seen.starts_with("CONNECT 151.101.1.69:443 HTTP/1.1\r\n"),
        "{seen}"
    );
}

#[tokio::test]
async fn an_internet_only_proxy_never_hands_a_private_destination_to_the_upstream() {
    let echo = local_echo().await;
    let mut upstream = tunnelling_upstream().await;
    let (proxy, _shutdown) = serve_http(internet_only(
        false,
        upstream_at(upstream.address, "localhost,127.0.0.1"),
    ))
    .await;
    for target in [
        String::from("10.0.0.5:443"),
        String::from("192.168.1.9:443"),
        format!("127.0.0.1:{}", echo.port()),
    ] {
        let (head, _client) = http_connect(proxy, &target).await;
        assert!(head.starts_with("HTTP/1.1 403"), "{target}: {head}");
    }
    let response = plain_get(proxy, "10.0.0.5:80").await;
    assert!(response.starts_with("HTTP/1.1 403"), "{response}");
    assert!(upstream.heads.try_recv().is_err());
}
