use super::*;

async fn mk_proxy(hosts: &[&str]) -> Arc<HttpProxy> {
    mk_proxy_with_ports(hosts, &[]).await
}

async fn mk_proxy_with_ports(hosts: &[&str], extra_ports: &[u16]) -> Arc<HttpProxy> {
    let allow =
        Allowlist::from_args(&hosts.iter().map(|s| s.to_string()).collect::<Vec<_>>()).unwrap();
    let config = ProxyConfig::new(extra_ports.to_vec(), false, 0);
    let gate = AcceptGate::new(64, 1000);
    let mut proxy = HttpProxy::new(
        Arc::new(allow),
        crate::test_util::audit_noop().await,
        Arc::new(AtomicU64::new(0)),
        false,
        config,
        gate,
    );
    proxy.allow_private_upstream = true;
    Arc::new(proxy)
}

#[tokio::test]
async fn connect_denied_host_returns_403() {
    let proxy = mk_proxy(&["allowed.example"]).await;
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let addr = listener.local_addr().unwrap();
    let (tx, rx) = tokio::sync::watch::channel(false);
    let px = Arc::clone(&proxy);
    let h = tokio::spawn(async move { px.serve(listener, rx).await });

    let mut c = TcpStream::connect(addr).await.unwrap();
    c.write_all(b"CONNECT denied.example:443 HTTP/1.1\r\nHost: denied.example:443\r\n\r\n")
        .await
        .unwrap();
    let mut buf = [0u8; 512];
    let n = c.read(&mut buf).await.unwrap();
    let resp = std::str::from_utf8(&buf[..n]).unwrap();
    assert!(resp.starts_with("HTTP/1.1 403"), "unexpected: {resp}");
    assert!(resp.contains("Blocked by sandbox policy"));

    let _ = tx.send(true);
    drop(h);
}

#[tokio::test]
async fn connect_denied_port_returns_403() {
    let proxy = mk_proxy(&["allowed.example"]).await;
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let addr = listener.local_addr().unwrap();
    let (tx, rx) = tokio::sync::watch::channel(false);
    let px = Arc::clone(&proxy);
    let h = tokio::spawn(async move { px.serve(listener, rx).await });

    let mut c = TcpStream::connect(addr).await.unwrap();
    c.write_all(b"CONNECT allowed.example:22 HTTP/1.1\r\n\r\n")
        .await
        .unwrap();
    let mut buf = [0u8; 256];
    let n = c.read(&mut buf).await.unwrap();
    assert!(std::str::from_utf8(&buf[..n])
        .unwrap()
        .starts_with("HTTP/1.1 403"));
    let _ = tx.send(true);
    drop(h);
}

#[tokio::test]
async fn connect_allowed_establishes_tunnel() {
    let upstream = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let up_addr = upstream.local_addr().unwrap();
    tokio::spawn(async move {
        let (mut s, _) = upstream.accept().await.unwrap();
        let mut b = [0u8; 1];
        if s.read(&mut b).await.unwrap_or(0) == 1 {
            let _ = s.write_all(&b).await;
        }
    });

    let proxy = mk_proxy_with_ports(&["localhost"], &[up_addr.port()]).await;
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let addr = listener.local_addr().unwrap();
    let (tx, rx) = tokio::sync::watch::channel(false);
    let px = Arc::clone(&proxy);
    let h = tokio::spawn(async move { px.serve(listener, rx).await });

    let mut c = TcpStream::connect(addr).await.unwrap();
    let req = format!(
        "CONNECT localhost:{port} HTTP/1.1\r\nHost: localhost:{port}\r\n\r\n",
        port = up_addr.port()
    );
    c.write_all(req.as_bytes()).await.unwrap();
    let mut buf = [0u8; 256];
    let mut accumulated = Vec::new();
    loop {
        let n = c.read(&mut buf).await.unwrap();
        accumulated.extend_from_slice(&buf[..n]);
        if accumulated.windows(4).any(|w| w == b"\r\n\r\n") {
            break;
        }
    }
    assert!(
        std::str::from_utf8(&accumulated)
            .unwrap()
            .starts_with("HTTP/1.1 200"),
        "want 200, got: {:?}",
        String::from_utf8_lossy(&accumulated)
    );
    c.write_all(b"Z").await.unwrap();
    let mut b = [0u8; 1];
    let n = c.read(&mut b).await.unwrap();
    assert_eq!(n, 1);
    assert_eq!(b[0], b'Z');

    let _ = tx.send(true);
    drop(h);
}

#[tokio::test]
async fn connect_default_rejects_9090() {
    let proxy = mk_proxy(&["allowed.example"]).await;
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let addr = listener.local_addr().unwrap();
    let (tx, rx) = tokio::sync::watch::channel(false);
    let px = Arc::clone(&proxy);
    let h = tokio::spawn(async move { px.serve(listener, rx).await });

    let mut c = TcpStream::connect(addr).await.unwrap();
    c.write_all(b"CONNECT allowed.example:9090 HTTP/1.1\r\n\r\n")
        .await
        .unwrap();
    let mut buf = [0u8; 256];
    let n = c.read(&mut buf).await.unwrap();
    let r = std::str::from_utf8(&buf[..n]).unwrap();
    assert!(r.starts_with("HTTP/1.1 403"), "want 403, got {r}");

    let _ = tx.send(true);
    drop(h);
}

#[tokio::test]
async fn allow_port_opt_in_9090() {
    let proxy = mk_proxy_with_ports(&["allowed.example"], &[9090u16]).await;
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let addr = listener.local_addr().unwrap();
    let (tx, rx) = tokio::sync::watch::channel(false);
    let px = Arc::clone(&proxy);
    let h = tokio::spawn(async move { px.serve(listener, rx).await });

    let mut c = TcpStream::connect(addr).await.unwrap();
    c.write_all(b"CONNECT allowed.example:9090 HTTP/1.1\r\n\r\n")
        .await
        .unwrap();
    let mut buf = [0u8; 256];
    let _ = tokio::time::timeout(Duration::from_millis(500), c.read(&mut buf)).await;
    let r = std::str::from_utf8(&buf).unwrap_or("");
    assert!(
        !r.starts_with("HTTP/1.1 403 Forbidden"),
        "port 9090 should pass when opted in, got: {r}"
    );

    let _ = tx.send(true);
    drop(h);
}

#[tokio::test]
async fn unknown_method_returns_405() {
    let proxy = mk_proxy(&["allowed.example"]).await;
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let addr = listener.local_addr().unwrap();
    let (tx, rx) = tokio::sync::watch::channel(false);
    let px = Arc::clone(&proxy);
    let h = tokio::spawn(async move { px.serve(listener, rx).await });

    let mut c = TcpStream::connect(addr).await.unwrap();
    c.write_all(
        b"PROPFIND http://allowed.example/ HTTP/1.1\r\n\
Host: allowed.example\r\n\r\n",
    )
    .await
    .unwrap();
    let mut buf = [0u8; 256];
    let n = c.read(&mut buf).await.unwrap();
    let r = std::str::from_utf8(&buf[..n]).unwrap();
    assert!(r.starts_with("HTTP/1.1 405"), "want 405, got {r}");

    let _ = tx.send(true);
    drop(h);
}

#[cfg(unix)]
#[tokio::test]
async fn poisoned_audit_closes_new_connections() {
    use std::sync::atomic::AtomicBool;
    use tokio::sync::Mutex;

    let tmp = std::env::temp_dir().join(format!(
        "ellmgate-netproxy-http-poison-{}-{}.jsonl",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0),
    ));
    let _ = std::fs::remove_file(&tmp);
    let raw = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&tmp)
        .unwrap();
    let f = tokio::fs::File::from_std(raw);
    let audit = AuditLog::from_parts(Arc::new(Mutex::new(f)), Arc::new(AtomicBool::new(true)));

    let allow = Allowlist::from_args(&["allowed.example".to_string()]).unwrap();
    let config = ProxyConfig::new(vec![], false, 0);
    let gate = AcceptGate::new(64, 1000);
    let mut proxy = HttpProxy::new(
        Arc::new(allow),
        audit,
        Arc::new(AtomicU64::new(0)),
        false,
        config,
        gate,
    );
    proxy.allow_private_upstream = true;
    let proxy = Arc::new(proxy);

    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let addr = listener.local_addr().unwrap();
    let (tx, rx) = tokio::sync::watch::channel(false);
    let px = Arc::clone(&proxy);
    let h = tokio::spawn(async move { px.serve(listener, rx).await });

    let mut c = TcpStream::connect(addr).await.unwrap();
    c.write_all(b"CONNECT allowed.example:443 HTTP/1.1\r\nHost: allowed.example:443\r\n\r\n")
        .await
        .unwrap();
    let mut buf = [0u8; 64];
    let r = tokio::time::timeout(Duration::from_millis(500), c.read(&mut buf)).await;
    let n = r.unwrap_or(Ok(0)).unwrap_or(0);
    assert_eq!(n, 0, "poisoned audit must drop connection, got {n} bytes");

    let _ = tx.send(true);
    drop(h);
    let _ = std::fs::remove_file(&tmp);
}
