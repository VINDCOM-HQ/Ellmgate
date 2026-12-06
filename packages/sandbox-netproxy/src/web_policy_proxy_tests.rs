use crate::accept_gate::AcceptGate;
use crate::allowlist::Allowlist;
use crate::audit::AuditLog;
use crate::config::ProxyConfig;
use crate::http_proxy::HttpProxy;
use crate::socks5_proxy::Socks5Proxy;
use crate::web_policy::WebPolicy;
use serde_json::{json, Value};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::atomic::AtomicU64;
use std::sync::Arc;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;

const REP_SUCCESS: u8 = 0x00;
const REP_DENIED: u8 = 0x02;

struct Harness {
    address: SocketAddr,
    log: PathBuf,
    _shutdown: watch::Sender<bool>,
}

impl Drop for Harness {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.log);
    }
}

impl Harness {
    fn events(&self) -> Vec<Value> {
        std::fs::read_to_string(&self.log)
            .unwrap_or_default()
            .lines()
            .filter_map(|line| serde_json::from_str::<Value>(line).ok())
            .collect()
    }

    fn has_event(&self, kind: &str, host: &str) -> bool {
        self.events().iter().any(|event| {
            event["event"] == kind && event["host"] == host && event["reason"] == "web_policy"
        })
    }
}

fn unique_log(tag: &str) -> PathBuf {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    std::env::temp_dir().join(format!(
        "netproxy-web-{tag}-{}-{nanos}.jsonl",
        std::process::id()
    ))
}

fn blocklist(domains: &[&str], enforcement: &str) -> Value {
    json!({
        "enabled": true,
        "mode": "blocklist",
        "blockedDomains": domains,
        "allowedDomains": [],
        "enforcement": enforcement
    })
}

fn allowlist(domains: &[&str]) -> Value {
    json!({
        "enabled": true,
        "mode": "allowlist",
        "blockedDomains": [],
        "allowedDomains": domains
    })
}

fn config(policy: &Value, hosts: &[&str]) -> (Arc<Allowlist>, ProxyConfig) {
    let parsed = WebPolicy::from_json(policy.to_string().as_bytes()).expect("valid policy");
    let owned: Vec<String> = hosts.iter().map(|h| h.to_string()).collect();
    let allow = Allowlist::from_args(&owned).expect("valid hosts");
    let open_egress = hosts.is_empty();
    let config =
        ProxyConfig::new(Vec::new(), false, 0).with_web_policy(Some(Arc::new(parsed)), open_egress);
    (Arc::new(allow), config)
}

async fn echo_upstream() -> SocketAddr {
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .await
        .expect("bind upstream");
    let address = listener.local_addr().expect("upstream address");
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

async fn http_harness(tag: &str, policy: &Value, hosts: &[&str], upstream: SocketAddr) -> Harness {
    let log = unique_log(tag);
    let audit = AuditLog::open(&log).await.expect("open audit log");
    let (allow, config) = config(policy, hosts);
    let proxy = HttpProxy::new(
        allow,
        audit,
        Arc::new(AtomicU64::new(0)),
        false,
        config,
        AcceptGate::new(64, 1000),
    )
    .with_upstream_override(upstream);
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .await
        .expect("bind proxy");
    let address = listener.local_addr().expect("proxy address");
    let (tx, rx) = watch::channel(false);
    let proxy = Arc::new(proxy);
    tokio::spawn(async move { proxy.serve(listener, rx).await });
    Harness {
        address,
        log,
        _shutdown: tx,
    }
}

async fn socks_harness(tag: &str, policy: &Value, hosts: &[&str], upstream: SocketAddr) -> Harness {
    let log = unique_log(tag);
    let audit = AuditLog::open(&log).await.expect("open audit log");
    let (allow, config) = config(policy, hosts);
    let proxy = Socks5Proxy::new(
        allow,
        audit,
        Arc::new(AtomicU64::new(0)),
        false,
        config,
        AcceptGate::new(64, 1000),
    )
    .with_upstream_override(upstream);
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .await
        .expect("bind proxy");
    let address = listener.local_addr().expect("proxy address");
    let (tx, rx) = watch::channel(false);
    let proxy = Arc::new(proxy);
    tokio::spawn(async move { proxy.serve(listener, rx).await });
    Harness {
        address,
        log,
        _shutdown: tx,
    }
}

async fn connect_via_http(proxy: SocketAddr, target: &str) -> (String, TcpStream) {
    let mut client = TcpStream::connect(proxy).await.expect("reach proxy");
    let request = format!("CONNECT {target} HTTP/1.1\r\nHost: {target}\r\n\r\n");
    client
        .write_all(request.as_bytes())
        .await
        .expect("send connect");
    let mut head = Vec::new();
    let mut chunk = [0u8; 512];
    loop {
        let read = client.read(&mut chunk).await.expect("read response");
        if read == 0 {
            break;
        }
        head.extend_from_slice(&chunk[..read]);
        if head.windows(4).any(|w| w == b"\r\n\r\n") {
            let text = String::from_utf8_lossy(&head).to_string();
            if text.starts_with("HTTP/1.1 200") {
                break;
            }
        }
    }
    (String::from_utf8_lossy(&head).to_string(), client)
}

async fn assert_tunnel_echoes(mut client: TcpStream) {
    client.write_all(b"Z").await.expect("write through tunnel");
    let mut byte = [0u8; 1];
    let read = client.read(&mut byte).await.expect("read through tunnel");
    assert_eq!((read, byte[0]), (1, b'Z'));
}

async fn socks_connect(proxy: SocketAddr, atyp: u8, address: &[u8], port: u16) -> (u8, TcpStream) {
    let mut client = TcpStream::connect(proxy).await.expect("reach proxy");
    client.write_all(&[0x05, 1, 0x00]).await.expect("greeting");
    let mut method = [0u8; 2];
    client.read_exact(&mut method).await.expect("method reply");
    client
        .write_all(&[0x05, 0x01, 0x00, atyp])
        .await
        .expect("request head");
    if atyp == 0x03 {
        client
            .write_all(&[address.len() as u8])
            .await
            .expect("domain length");
    }
    client.write_all(address).await.expect("address");
    client.write_all(&port.to_be_bytes()).await.expect("port");
    let mut reply = [0u8; 10];
    client.read_exact(&mut reply).await.expect("reply");
    (reply[1], client)
}

#[tokio::test]
async fn http_connect_to_a_blocklisted_host_is_refused_with_the_policy_message() {
    let upstream = echo_upstream().await;
    let harness = http_harness(
        "h-deny",
        &blocklist(&["facebook.com"], "enforce"),
        &[],
        upstream,
    )
    .await;
    let (response, _client) = connect_via_http(harness.address, "www.facebook.com:443").await;
    assert!(response.starts_with("HTTP/1.1 403"), "{response}");
    assert!(response.contains("web access policy does not permit www.facebook.com"));
    assert!(harness.has_event("connect_denied", "www.facebook.com"));
}

#[tokio::test]
async fn http_connect_to_a_permitted_host_is_tunnelled() {
    let upstream = echo_upstream().await;
    let harness = http_harness(
        "h-allow",
        &blocklist(&["facebook.com"], "enforce"),
        &[],
        upstream,
    )
    .await;
    let (response, client) = connect_via_http(harness.address, "docs.rs:443").await;
    assert!(response.starts_with("HTTP/1.1 200"), "{response}");
    assert_tunnel_echoes(client).await;
}

#[tokio::test]
async fn http_connect_in_allowlist_mode_denies_unlisted_hosts_and_public_ip_literals() {
    let upstream = echo_upstream().await;
    let harness = http_harness("h-allowlist", &allowlist(&["docs.rs"]), &[], upstream).await;
    let (denied, _a) = connect_via_http(harness.address, "github.com:443").await;
    assert!(denied.starts_with("HTTP/1.1 403"), "{denied}");
    let (literal, _b) = connect_via_http(harness.address, "93.184.216.34:443").await;
    assert!(literal.starts_with("HTTP/1.1 403"), "{literal}");
    let (allowed, client) = connect_via_http(harness.address, "docs.rs:443").await;
    assert!(allowed.starts_with("HTTP/1.1 200"), "{allowed}");
    assert_tunnel_echoes(client).await;
}

#[tokio::test]
async fn http_connect_to_loopback_passes_an_empty_allowlist_policy() {
    let upstream = echo_upstream().await;
    let harness = http_harness("h-loopback", &allowlist(&[]), &[], upstream).await;
    let (response, client) = connect_via_http(harness.address, "localhost:3000").await;
    assert!(response.starts_with("HTTP/1.1 200"), "{response}");
    assert_tunnel_echoes(client).await;
}

#[tokio::test]
async fn http_observe_mode_logs_would_deny_and_still_tunnels() {
    let upstream = echo_upstream().await;
    let harness = http_harness(
        "h-observe",
        &blocklist(&["facebook.com"], "observe"),
        &[],
        upstream,
    )
    .await;
    let (response, client) = connect_via_http(harness.address, "facebook.com:443").await;
    assert!(response.starts_with("HTTP/1.1 200"), "{response}");
    assert_tunnel_echoes(client).await;
    assert!(harness.has_event("connect_would_deny", "facebook.com"));
    assert!(!harness.has_event("connect_denied", "facebook.com"));
}

#[tokio::test]
async fn http_web_policy_and_sandbox_allow_hosts_must_both_pass() {
    let upstream = echo_upstream().await;
    let policy = blocklist(&["blocked.example"], "enforce");
    let harness = http_harness(
        "h-intersect",
        &policy,
        &["blocked.example", "sandbox.example"],
        upstream,
    )
    .await;
    let (web_denied, _a) = connect_via_http(harness.address, "blocked.example:443").await;
    assert!(web_denied.contains("web access policy"), "{web_denied}");
    let (sandbox_denied, _b) = connect_via_http(harness.address, "elsewhere.example:443").await;
    assert!(
        sandbox_denied.contains("Blocked by sandbox policy"),
        "{sandbox_denied}"
    );
    let (allowed, client) = connect_via_http(harness.address, "sandbox.example:443").await;
    assert!(allowed.starts_with("HTTP/1.1 200"), "{allowed}");
    assert_tunnel_echoes(client).await;
}

#[tokio::test]
async fn http_web_policy_only_mode_lifts_the_sandbox_port_restriction() {
    let upstream = echo_upstream().await;
    let harness = http_harness("h-port", &blocklist(&[], "enforce"), &[], upstream).await;
    let (response, client) = connect_via_http(harness.address, "api.example:5432").await;
    assert!(response.starts_with("HTTP/1.1 200"), "{response}");
    assert_tunnel_echoes(client).await;
}

#[tokio::test]
async fn socks_domain_on_the_blocklist_is_denied_and_recorded() {
    let upstream = echo_upstream().await;
    let harness = socks_harness(
        "s-deny",
        &blocklist(&["reddit.com"], "enforce"),
        &[],
        upstream,
    )
    .await;
    let (reply, _client) = socks_connect(harness.address, 0x03, b"old.reddit.com", 443).await;
    assert_eq!(reply, REP_DENIED);
    assert!(harness.has_event("connect_denied", "old.reddit.com"));
}

#[tokio::test]
async fn socks_permitted_domain_is_tunnelled() {
    let upstream = echo_upstream().await;
    let harness = socks_harness(
        "s-allow",
        &blocklist(&["reddit.com"], "enforce"),
        &[],
        upstream,
    )
    .await;
    let (reply, client) = socks_connect(harness.address, 0x03, b"docs.rs", 443).await;
    assert_eq!(reply, REP_SUCCESS);
    assert_tunnel_echoes(client).await;
}

#[tokio::test]
async fn socks_observe_mode_logs_would_deny_and_still_tunnels() {
    let upstream = echo_upstream().await;
    let harness = socks_harness(
        "s-observe",
        &blocklist(&["reddit.com"], "observe"),
        &[],
        upstream,
    )
    .await;
    let (reply, client) = socks_connect(harness.address, 0x03, b"reddit.com", 443).await;
    assert_eq!(reply, REP_SUCCESS);
    assert_tunnel_echoes(client).await;
    assert!(harness.has_event("connect_would_deny", "reddit.com"));
}

#[tokio::test]
async fn socks_public_ip_literal_is_denied_in_allowlist_mode() {
    let upstream = echo_upstream().await;
    let harness = socks_harness("s-ip-allowlist", &allowlist(&["docs.rs"]), &[], upstream).await;
    let (reply, _client) = socks_connect(harness.address, 0x01, &[93, 184, 216, 34], 443).await;
    assert_eq!(reply, REP_DENIED);
    assert!(harness.has_event("connect_denied", "93.184.216.34"));
}

#[tokio::test]
async fn socks_public_ip_literal_is_allowed_in_blocklist_mode_without_a_sandbox_allowlist() {
    let upstream = echo_upstream().await;
    let harness = socks_harness(
        "s-ip-blocklist",
        &blocklist(&["reddit.com"], "enforce"),
        &[],
        upstream,
    )
    .await;
    let (reply, client) = socks_connect(harness.address, 0x01, &[93, 184, 216, 34], 443).await;
    assert_eq!(reply, REP_SUCCESS);
    assert_tunnel_echoes(client).await;
}

#[tokio::test]
async fn socks_ip_literals_stay_refused_when_a_sandbox_allowlist_is_active() {
    let upstream = echo_upstream().await;
    let harness = socks_harness(
        "s-ip-sandbox",
        &blocklist(&[], "enforce"),
        &["docs.rs"],
        upstream,
    )
    .await;
    let (reply, _client) = socks_connect(harness.address, 0x01, &[93, 184, 216, 34], 443).await;
    assert_eq!(reply, REP_DENIED);
}

const TINY_PACK: &[u8] = include_bytes!("../../web-category-pack/tests/fixtures/tiny.pack");

fn category_pack_policy(tag: &str) -> (Value, PathBuf) {
    let path = std::env::temp_dir().join(format!(
        "netproxy-proxy-pack-{tag}-{}.pack",
        std::process::id()
    ));
    std::fs::write(&path, TINY_PACK).expect("write fixture pack");
    let policy = json!({
        "enabled": true,
        "mode": "blocklist",
        "blockedDomains": [],
        "allowedDomains": [],
        "blockedCategories": ["adult"],
        "categoryPackPath": path,
        "categoryPackSha256": ellmgate_web_category_pack::sha256_hex(TINY_PACK)
    });
    (policy, path)
}

fn has_category(harness: &Harness, host: &str, category: &str) -> bool {
    harness.events().iter().any(|event| {
        event["event"] == "connect_denied"
            && event["host"] == host
            && event["detail"] == "category"
            && event["category_id"] == category
    })
}

#[tokio::test]
async fn http_connect_to_a_blocked_category_is_refused_and_names_the_category() {
    let upstream = echo_upstream().await;
    let (policy, pack) = category_pack_policy("http");
    let harness = http_harness("h-category", &policy, &[], upstream).await;
    let (response, _client) = connect_via_http(harness.address, "www.adult-fixture.test:443").await;
    assert!(response.starts_with("HTTP/1.1 403"), "{response}");
    assert!(
        response.contains("(blocked category: Adult content)"),
        "{response}"
    );
    assert!(has_category(&harness, "www.adult-fixture.test", "adult"));
    let (allowed, client) = connect_via_http(harness.address, "docs.rs:443").await;
    assert!(allowed.starts_with("HTTP/1.1 200"), "{allowed}");
    assert_tunnel_echoes(client).await;
    std::fs::remove_file(pack).ok();
}

#[tokio::test]
async fn socks_connect_to_a_blocked_category_is_denied_and_recorded() {
    let upstream = echo_upstream().await;
    let (policy, pack) = category_pack_policy("socks");
    let harness = socks_harness("s-category", &policy, &[], upstream).await;
    let (reply, _client) = socks_connect(harness.address, 0x03, b"adult-fixture.test", 443).await;
    assert_eq!(reply, REP_DENIED);
    assert!(has_category(&harness, "adult-fixture.test", "adult"));
    std::fs::remove_file(pack).ok();
}
