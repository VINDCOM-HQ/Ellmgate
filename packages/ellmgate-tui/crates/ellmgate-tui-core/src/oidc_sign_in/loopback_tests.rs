use super::*;

#[test]
fn parses_localhost_callback() {
    assert_eq!(
        parse_loopback("http://localhost:19284/auth/callback"),
        Ok((19284, String::from("/auth/callback")))
    );
}

#[test]
fn rejects_non_loopback() {
    assert!(parse_loopback("http://example.com:8080/cb").is_err());
}

#[test]
fn parses_tls_loopback_and_refuses_other_hosts() {
    assert_eq!(
        parse_loopback("https://localhost:8080/cb"),
        Ok((8080, String::from("/cb")))
    );
    assert!(parse_loopback("https://example.com:8080/cb").is_err());
}

#[test]
fn parses_callback_query() {
    let cb = parse_callback_params("/auth/callback?code=ABC&state=XYZ");
    assert_eq!(cb.code.as_deref(), Some("ABC"));
    assert_eq!(cb.state.as_deref(), Some("XYZ"));
    assert!(cb.error.is_none());
}

#[test]
fn parses_error_callback() {
    let cb = parse_callback_params(
        "/auth/callback?error=access_denied&error_description=User+cancelled",
    );
    assert!(cb.code.is_none());
    assert_eq!(cb.error.as_deref(), Some("access_denied"));
    assert_eq!(cb.error_description.as_deref(), Some("User cancelled"));
}

async fn held_ports(count: usize) -> Vec<TcpListener> {
    let mut held = Vec::new();
    for _ in 0..count {
        if let Ok(listener) = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await {
            held.push(listener);
        }
    }
    held
}

fn port_of(listener: &TcpListener) -> u16 {
    listener
        .local_addr()
        .map(|address| address.port())
        .unwrap_or(0)
}

#[test]
fn the_configured_port_is_tried_first_then_the_rest_of_the_range() {
    assert_eq!(candidate_ports(19284), vec![19284, 19285, 19286]);
    assert_eq!(candidate_ports(19285), vec![19285, 19284, 19286]);
    assert_eq!(candidate_ports(8123), vec![8123]);
}

#[test]
fn the_redirect_uri_uses_the_literal_ipv4_loopback_on_the_bound_port() {
    assert_eq!(
        redirect_on_port("http://localhost:19284/auth/callback", 19286).as_deref(),
        Ok("http://127.0.0.1:19286/auth/callback")
    );
    assert_eq!(
        redirect_on_port("http://127.0.0.1:19284/auth/callback", 19285).as_deref(),
        Ok("http://127.0.0.1:19285/auth/callback")
    );
    assert_eq!(
        redirect_on_port("http://[::1]:19284/auth/callback", 19284).as_deref(),
        Ok("http://127.0.0.1:19284/auth/callback")
    );
}

#[tokio::test]
async fn a_localhost_redirect_binds_and_advertises_127_0_0_1() -> Result<(), String> {
    let spare = {
        let held = held_ports(1).await;
        port_of(&held[0])
    };
    let bound =
        bind_callback_on(&format!("http://localhost:{spare}/auth/callback"), &[spare]).await?;
    assert_eq!(
        bound.redirect_uri,
        format!("http://127.0.0.1:{spare}/auth/callback")
    );
    let v6 = TcpListener::bind((std::net::Ipv6Addr::LOCALHOST, spare)).await;
    if let Err(error) = &v6 {
        assert_ne!(
            error.kind(),
            std::io::ErrorKind::AddrInUse,
            "the IPv6 loopback must not be bound"
        );
    }
    Ok(())
}

#[tokio::test]
async fn binding_moves_to_the_next_free_port_when_the_first_is_busy() -> Result<(), String> {
    let mut held = held_ports(2).await;
    let released = held.pop().ok_or("no spare port")?;
    let spare = port_of(&released);
    drop(released);
    let busy = port_of(&held[0]);
    let bound = bind_callback_on(
        &format!("http://127.0.0.1:{busy}/auth/callback"),
        &[busy, spare],
    )
    .await?;
    assert_eq!(
        bound.redirect_uri,
        format!("http://127.0.0.1:{spare}/auth/callback")
    );
    Ok(())
}

#[tokio::test]
async fn binding_fails_when_every_port_is_busy() {
    let held = held_ports(3).await;
    let ports: Vec<u16> = held.iter().map(port_of).collect();
    let result = bind_callback_on(
        &format!("http://127.0.0.1:{}/auth/callback", ports[0]),
        &ports,
    )
    .await;
    assert_eq!(result.err(), Some(String::from(PORTS_BUSY)));
    drop(held);
}

#[tokio::test]
async fn a_bound_listener_receives_the_callback() -> Result<(), String> {
    let bound = bind_callback_on("http://127.0.0.1:0/auth/callback", &[0]).await?;
    let (port, _path) = parse_loopback(&bound.redirect_uri)?;
    let waiting = tokio::spawn(wait_for_callback(bound));
    let mut stream = tokio::net::TcpStream::connect((Ipv4Addr::LOCALHOST, port))
        .await
        .map_err(|e| e.to_string())?;
    stream
        .write_all(b"GET /auth/callback?code=C&state=S HTTP/1.1\r\nHost: x\r\n\r\n")
        .await
        .map_err(|e| e.to_string())?;
    let callback = waiting.await.map_err(|e| e.to_string())??;
    assert_eq!(callback.code.as_deref(), Some("C"));
    assert_eq!(callback.state.as_deref(), Some("S"));
    Ok(())
}
