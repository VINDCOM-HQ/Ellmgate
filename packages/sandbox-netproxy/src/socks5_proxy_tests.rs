use super::*;
use std::sync::atomic::AtomicU64;

async fn mk(hosts: &[&str]) -> Arc<Socks5Proxy> {
    mk_with(hosts, false).await
}

async fn mk_with(hosts: &[&str], allow_ip_literals: bool) -> Arc<Socks5Proxy> {
    let allow =
        Allowlist::from_args(&hosts.iter().map(|s| s.to_string()).collect::<Vec<_>>()).unwrap();
    let config = ProxyConfig::new(vec![], allow_ip_literals, 0);
    let gate = AcceptGate::new(64, 1000);
    let mut proxy = Socks5Proxy::new(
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
async fn reject_wrong_version_on_method_negotiation() {
    let proxy = mk(&["allowed.example"]).await;
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let addr = listener.local_addr().unwrap();
    let (tx, rx) = tokio::sync::watch::channel(false);
    let px = Arc::clone(&proxy);
    tokio::spawn(async move { px.serve(listener, rx).await });

    let mut c = TcpStream::connect(addr).await.unwrap();
    c.write_all(&[0x04, 0x01, METHOD_NO_AUTH]).await.unwrap();
    let mut r = [0u8; 2];
    c.read_exact(&mut r).await.unwrap();
    assert_eq!(r, [SOCKS5_VER, METHOD_NONE_ACCEPTABLE]);

    let _ = tx.send(true);
}

#[tokio::test]
async fn rejected_client_sees_reply_then_clean_eof_despite_unread_request_bytes() {
    let proxy = mk(&["allowed.example"]).await;
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let addr = listener.local_addr().unwrap();
    let (tx, rx) = tokio::sync::watch::channel(false);
    let px = Arc::clone(&proxy);
    tokio::spawn(async move { px.serve(listener, rx).await });

    let mut c = TcpStream::connect(addr).await.unwrap();
    c.write_all(&[0x04, 0x01, METHOD_NO_AUTH, 0xAA, 0xBB, 0xCC])
        .await
        .unwrap();
    let mut r = [0u8; 2];
    c.read_exact(&mut r).await.unwrap();
    assert_eq!(r, [SOCKS5_VER, METHOD_NONE_ACCEPTABLE]);
    let mut rest = Vec::new();
    let read = c.read_to_end(&mut rest).await;
    assert!(
        matches!(read, Ok(0)),
        "a rejected client must get an orderly FIN, not a reset: {read:?}"
    );

    let _ = tx.send(true);
}

#[tokio::test]
async fn reject_cmd_bind() {
    let proxy = mk(&["allowed.example"]).await;
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let addr = listener.local_addr().unwrap();
    let (tx, rx) = tokio::sync::watch::channel(false);
    let px = Arc::clone(&proxy);
    tokio::spawn(async move { px.serve(listener, rx).await });

    let mut c = TcpStream::connect(addr).await.unwrap();
    c.write_all(&[SOCKS5_VER, 1, METHOD_NO_AUTH]).await.unwrap();
    let mut m = [0u8; 2];
    c.read_exact(&mut m).await.unwrap();
    c.write_all(&[SOCKS5_VER, 0x02, RESERVED, ATYP_DOMAIN])
        .await
        .unwrap();
    c.write_all(&[b"allowed.example".len() as u8])
        .await
        .unwrap();
    c.write_all(b"allowed.example").await.unwrap();
    c.write_all(&443u16.to_be_bytes()).await.unwrap();

    let mut reply = [0u8; 10];
    c.read_exact(&mut reply).await.unwrap();
    assert_eq!(reply[0], SOCKS5_VER);
    assert_eq!(reply[1], REP_CMD_UNSUPPORTED);

    let _ = tx.send(true);
}

#[tokio::test]
async fn deny_domain_not_in_allowlist() {
    let proxy = mk(&["allowed.example"]).await;
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let addr = listener.local_addr().unwrap();
    let (tx, rx) = tokio::sync::watch::channel(false);
    let px = Arc::clone(&proxy);
    tokio::spawn(async move { px.serve(listener, rx).await });

    let mut c = TcpStream::connect(addr).await.unwrap();
    c.write_all(&[SOCKS5_VER, 1, METHOD_NO_AUTH]).await.unwrap();
    let mut m = [0u8; 2];
    c.read_exact(&mut m).await.unwrap();

    c.write_all(&[SOCKS5_VER, CMD_CONNECT, RESERVED, ATYP_DOMAIN])
        .await
        .unwrap();
    c.write_all(&[b"denied.example".len() as u8]).await.unwrap();
    c.write_all(b"denied.example").await.unwrap();
    c.write_all(&443u16.to_be_bytes()).await.unwrap();

    let mut reply = [0u8; 10];
    c.read_exact(&mut reply).await.unwrap();
    assert_eq!(reply[1], REP_DENIED);

    let _ = tx.send(true);
}

#[tokio::test]
async fn deny_ipv4_literal_default() {
    let proxy = mk(&["allowed.example"]).await;
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let addr = listener.local_addr().unwrap();
    let (tx, rx) = tokio::sync::watch::channel(false);
    let px = Arc::clone(&proxy);
    tokio::spawn(async move { px.serve(listener, rx).await });

    let mut c = TcpStream::connect(addr).await.unwrap();
    c.write_all(&[SOCKS5_VER, 1, METHOD_NO_AUTH]).await.unwrap();
    let mut m = [0u8; 2];
    c.read_exact(&mut m).await.unwrap();

    c.write_all(&[SOCKS5_VER, CMD_CONNECT, RESERVED, ATYP_IPV4])
        .await
        .unwrap();
    c.write_all(&[1, 2, 3, 4]).await.unwrap();
    c.write_all(&443u16.to_be_bytes()).await.unwrap();

    let mut reply = [0u8; 10];
    c.read_exact(&mut reply).await.unwrap();
    assert_eq!(reply[1], REP_DENIED, "ATYP_IPV4 must be denied by default");

    let _ = tx.send(true);
}

#[tokio::test]
async fn deny_ipv6_literal_default() {
    let proxy = mk(&["allowed.example"]).await;
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let addr = listener.local_addr().unwrap();
    let (tx, rx) = tokio::sync::watch::channel(false);
    let px = Arc::clone(&proxy);
    tokio::spawn(async move { px.serve(listener, rx).await });

    let mut c = TcpStream::connect(addr).await.unwrap();
    c.write_all(&[SOCKS5_VER, 1, METHOD_NO_AUTH]).await.unwrap();
    let mut m = [0u8; 2];
    c.read_exact(&mut m).await.unwrap();

    c.write_all(&[SOCKS5_VER, CMD_CONNECT, RESERVED, ATYP_IPV6])
        .await
        .unwrap();
    c.write_all(&[0u8; 16]).await.unwrap();
    c.write_all(&443u16.to_be_bytes()).await.unwrap();

    let mut reply = [0u8; 10];
    c.read_exact(&mut reply).await.unwrap();
    assert_eq!(reply[1], REP_DENIED);

    let _ = tx.send(true);
}

#[tokio::test]
async fn deny_domain_with_null_byte() {
    let proxy = mk(&["allowed.example"]).await;
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let addr = listener.local_addr().unwrap();
    let (tx, rx) = tokio::sync::watch::channel(false);
    let px = Arc::clone(&proxy);
    tokio::spawn(async move { px.serve(listener, rx).await });

    let mut c = TcpStream::connect(addr).await.unwrap();
    c.write_all(&[SOCKS5_VER, 1, METHOD_NO_AUTH]).await.unwrap();
    let mut m = [0u8; 2];
    c.read_exact(&mut m).await.unwrap();

    let bad = b"allowed\0example";
    c.write_all(&[SOCKS5_VER, CMD_CONNECT, RESERVED, ATYP_DOMAIN])
        .await
        .unwrap();
    c.write_all(&[bad.len() as u8]).await.unwrap();
    c.write_all(bad).await.unwrap();
    c.write_all(&443u16.to_be_bytes()).await.unwrap();

    let mut reply = [0u8; 10];
    c.read_exact(&mut reply).await.unwrap();
    assert_eq!(reply[1], REP_DENIED);

    let _ = tx.send(true);
}

#[tokio::test]
async fn accept_case_insensitive_domain() {
    let upstream = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let up_port = upstream.local_addr().unwrap().port();
    tokio::spawn(async move {
        let _ = upstream.accept().await;
    });

    let proxy = mk(&["localhost"]).await;
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let addr = listener.local_addr().unwrap();
    let (tx, rx) = tokio::sync::watch::channel(false);
    let px = Arc::clone(&proxy);
    tokio::spawn(async move { px.serve(listener, rx).await });

    let mut c = TcpStream::connect(addr).await.unwrap();
    c.write_all(&[SOCKS5_VER, 1, METHOD_NO_AUTH]).await.unwrap();
    let mut m = [0u8; 2];
    c.read_exact(&mut m).await.unwrap();

    let upper = b"LocalHOST";
    c.write_all(&[SOCKS5_VER, CMD_CONNECT, RESERVED, ATYP_DOMAIN])
        .await
        .unwrap();
    c.write_all(&[upper.len() as u8]).await.unwrap();
    c.write_all(upper).await.unwrap();
    c.write_all(&up_port.to_be_bytes()).await.unwrap();

    let mut reply = [0u8; 10];
    c.read_exact(&mut reply).await.unwrap();
    assert_eq!(
        reply[1], REP_SUCCESS,
        "case-insensitive match failed: {:?}",
        reply
    );

    let _ = tx.send(true);
}

#[tokio::test]
async fn allow_domain_tunnel() {
    let upstream = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let up_port = upstream.local_addr().unwrap().port();
    tokio::spawn(async move {
        let (mut s, _) = upstream.accept().await.unwrap();
        let mut b = [0u8; 1];
        if s.read(&mut b).await.unwrap_or(0) == 1 {
            let _ = s.write_all(&b).await;
        }
    });

    let proxy = mk(&["localhost"]).await;
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let addr = listener.local_addr().unwrap();
    let (tx, rx) = tokio::sync::watch::channel(false);
    let px = Arc::clone(&proxy);
    tokio::spawn(async move { px.serve(listener, rx).await });

    let mut c = TcpStream::connect(addr).await.unwrap();
    c.write_all(&[SOCKS5_VER, 1, METHOD_NO_AUTH]).await.unwrap();
    let mut m = [0u8; 2];
    c.read_exact(&mut m).await.unwrap();

    c.write_all(&[SOCKS5_VER, CMD_CONNECT, RESERVED, ATYP_DOMAIN])
        .await
        .unwrap();
    c.write_all(&[b"localhost".len() as u8]).await.unwrap();
    c.write_all(b"localhost").await.unwrap();
    c.write_all(&up_port.to_be_bytes()).await.unwrap();

    let mut reply = [0u8; 10];
    c.read_exact(&mut reply).await.unwrap();
    assert_eq!(reply[1], REP_SUCCESS, "full reply: {:?}", reply);

    c.write_all(b"X").await.unwrap();
    let mut b = [0u8; 1];
    let n = c.read(&mut b).await.unwrap();
    assert_eq!(n, 1);
    assert_eq!(b[0], b'X');

    let _ = tx.send(true);
}

#[tokio::test]
async fn ip_literal_with_flag_does_not_instant_deny() {
    let proxy = mk_with(&["allowed.example"], true).await;
    let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let addr = listener.local_addr().unwrap();
    let (tx, rx) = tokio::sync::watch::channel(false);
    let px = Arc::clone(&proxy);
    tokio::spawn(async move { px.serve(listener, rx).await });

    let mut c = TcpStream::connect(addr).await.unwrap();
    c.write_all(&[SOCKS5_VER, 1, METHOD_NO_AUTH]).await.unwrap();
    let mut m = [0u8; 2];
    c.read_exact(&mut m).await.unwrap();

    c.write_all(&[SOCKS5_VER, CMD_CONNECT, RESERVED, ATYP_IPV4])
        .await
        .unwrap();
    c.write_all(&[1, 1, 1, 1]).await.unwrap();
    c.write_all(&443u16.to_be_bytes()).await.unwrap();

    let mut reply = [0u8; 10];
    let r = tokio::time::timeout(Duration::from_secs(15), c.read_exact(&mut reply)).await;
    if let Ok(Ok(_)) = r {
        assert_ne!(
            reply[1], REP_DENIED,
            "with --allow-ip-literals the literal should not be C2-denied; got {:?}",
            reply
        );
    }

    let _ = tx.send(true);
}
