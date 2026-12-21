use std::io;
use std::net::{IpAddr, SocketAddr};
use std::time::Duration;
use tokio::net::TcpStream;

use crate::config::ProxyConfig;
use crate::ip_filter::filter_public;
use crate::upstream_proxy::{open_tunnel, ProxyEndpoint, UpstreamProxies};
use crate::upstream_tls::UpstreamStream;

#[derive(Debug, PartialEq, Eq)]
pub enum ConnectError {
    ResolveFailed,
    AllPrivate,
    TcpFailed,
    Loopback,
    UpstreamProxyRefused,
}

impl ConnectError {
    pub fn reason_code(&self) -> &'static str {
        match self {
            ConnectError::ResolveFailed => "resolve_failed",
            ConnectError::AllPrivate => "private_ip",
            ConnectError::TcpFailed => "upstream_unreachable",
            ConnectError::Loopback => "loopback_not_permitted",
            ConnectError::UpstreamProxyRefused => "upstream_proxy_refused",
        }
    }

    pub fn is_policy_denial(&self) -> bool {
        matches!(self, ConnectError::AllPrivate | ConnectError::Loopback)
    }
}

fn is_this_machine(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_loopback() || v4.is_unspecified(),
        IpAddr::V6(v6) => {
            v6.is_loopback()
                || v6.is_unspecified()
                || v6
                    .to_ipv4_mapped()
                    .is_some_and(|v4| v4.is_loopback() || v4.is_unspecified())
        }
    }
}

pub fn names_this_machine(host: &str) -> bool {
    let lowered = host.trim().to_ascii_lowercase();
    let bare = lowered
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim_end_matches('.');
    bare == "localhost"
        || bare.ends_with(".localhost")
        || bare.parse::<IpAddr>().is_ok_and(is_this_machine)
}

pub async fn resolve_and_connect(
    host: &str,
    port: u16,
    connect_timeout: Duration,
) -> Result<TcpStream, ConnectError> {
    let addrs: Vec<IpAddr> = match tokio::net::lookup_host((host, port)).await {
        Ok(it) => it.map(|sa: SocketAddr| sa.ip()).collect(),
        Err(_) => return Err(ConnectError::ResolveFailed),
    };
    if addrs.is_empty() {
        return Err(ConnectError::ResolveFailed);
    }

    let public = filter_public(addrs);
    if public.is_empty() {
        return Err(ConnectError::AllPrivate);
    }

    let mut last_err: Option<io::Error> = None;
    for ip in public {
        let sa = SocketAddr::new(ip, port);
        match tokio::time::timeout(connect_timeout, TcpStream::connect(sa)).await {
            Ok(Ok(s)) => return Ok(s),
            Ok(Err(e)) => last_err = Some(e),
            Err(_) => last_err = Some(io::Error::new(io::ErrorKind::TimedOut, "connect_timeout")),
        }
    }
    let _ = last_err;
    Err(ConnectError::TcpFailed)
}

pub async fn connect_any(
    host: &str,
    port: u16,
    connect_timeout: Duration,
    refuse_this_machine: bool,
) -> Result<TcpStream, ConnectError> {
    if refuse_this_machine && names_this_machine(host) {
        return Err(ConnectError::Loopback);
    }
    let addrs: Vec<SocketAddr> = match tokio::net::lookup_host((host, port)).await {
        Ok(it) => it.collect(),
        Err(_) => return Err(ConnectError::ResolveFailed),
    };
    if addrs.is_empty() {
        return Err(ConnectError::ResolveFailed);
    }
    let reachable: Vec<SocketAddr> = addrs
        .into_iter()
        .filter(|address| !refuse_this_machine || !is_this_machine(address.ip()))
        .collect();
    if reachable.is_empty() {
        return Err(ConnectError::Loopback);
    }
    for address in reachable {
        if let Ok(Ok(stream)) =
            tokio::time::timeout(connect_timeout, TcpStream::connect(address)).await
        {
            return Ok(stream);
        }
    }
    Err(ConnectError::TcpFailed)
}

pub async fn connect_open_egress(
    config: &ProxyConfig,
    host: &str,
    port: u16,
    connect_timeout: Duration,
) -> Result<UpstreamStream, ConnectError> {
    if let Some(origin) = config.preview_loopback {
        let addresses = origin.addresses(host, port).ok_or(ConnectError::Loopback)?;
        for address in addresses {
            if let Ok(Ok(stream)) =
                tokio::time::timeout(connect_timeout, TcpStream::connect(address)).await
            {
                return Ok(UpstreamStream::Plain(stream));
            }
        }
        return Err(ConnectError::TcpFailed);
    }
    if (config.deny_loopback || config.internet_only) && names_this_machine(host) {
        return Err(ConnectError::Loopback);
    }
    if config.internet_only {
        return connect_filtered(config, host, port, connect_timeout).await;
    }
    if let Some(endpoint) = config.upstream.as_ref().and_then(|u| u.tunnel_for(host)) {
        return open_tunnel(endpoint, host, port, connect_timeout).await;
    }
    connect_any(host, port, connect_timeout, config.deny_loopback)
        .await
        .map(UpstreamStream::Plain)
}

pub fn is_private_literal(host: &str) -> bool {
    host.trim_matches(['[', ']'])
        .parse::<IpAddr>()
        .is_ok_and(|address| filter_public(vec![address]).is_empty())
}

pub fn tunnel_target(
    host: &str,
    answers: Result<Vec<IpAddr>, ()>,
    upstream_resolves_names: bool,
) -> Result<Vec<String>, ConnectError> {
    let addresses = match answers {
        Ok(addresses) if !addresses.is_empty() => addresses,
        _ if upstream_resolves_names => return Ok(vec![host.to_string()]),
        _ => return Err(ConnectError::ResolveFailed),
    };
    if filter_public(addresses.clone()).len() != addresses.len() {
        return Err(ConnectError::AllPrivate);
    }
    Ok(addresses.iter().map(IpAddr::to_string).collect())
}

pub async fn open_first_tunnel(
    endpoint: &ProxyEndpoint,
    targets: &[String],
    port: u16,
    connect_timeout: Duration,
) -> Result<UpstreamStream, ConnectError> {
    let mut last = ConnectError::ResolveFailed;
    for target in targets {
        match open_tunnel(endpoint, target, port, connect_timeout).await {
            Ok(stream) => return Ok(stream),
            Err(error) => last = error,
        }
    }
    Err(last)
}

pub async fn checked_upstream_target(
    proxies: &UpstreamProxies,
    host: &str,
    port: u16,
    resolve_timeout: Duration,
) -> Result<Vec<String>, ConnectError> {
    if is_private_literal(host) {
        return Err(ConnectError::AllPrivate);
    }
    let answers =
        match tokio::time::timeout(resolve_timeout, tokio::net::lookup_host((host, port))).await {
            Ok(Ok(found)) => Ok(found.map(|address| address.ip()).collect()),
            _ => Err(()),
        };
    tunnel_target(host, answers, proxies.resolves_names())
}

pub async fn connect_filtered(
    config: &ProxyConfig,
    host: &str,
    port: u16,
    connect_timeout: Duration,
) -> Result<UpstreamStream, ConnectError> {
    let chained = config
        .upstream
        .as_ref()
        .and_then(|proxies| proxies.tunnel_for(host).map(|endpoint| (proxies, endpoint)));
    if let Some((proxies, endpoint)) = chained {
        let targets = checked_upstream_target(proxies, host, port, connect_timeout).await?;
        return open_first_tunnel(endpoint, &targets, port, connect_timeout).await;
    }
    resolve_and_connect(host, port, connect_timeout)
        .await
        .map(UpstreamStream::Plain)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    #[test]
    fn a_tunnel_is_pinned_to_a_checked_public_answer() {
        let public: std::net::IpAddr = "151.101.1.69".parse().unwrap();
        for resolves_names in [false, true] {
            assert_eq!(
                tunnel_target("docs.rs", Ok(vec![public]), resolves_names),
                Ok(vec![String::from("151.101.1.69")])
            );
            let v6: std::net::IpAddr = "2a04:4e42::1".parse().unwrap();
            assert_eq!(
                tunnel_target("docs.rs", Ok(vec![v6, public]), resolves_names),
                Ok(vec![
                    String::from("2a04:4e42::1"),
                    String::from("151.101.1.69")
                ])
            );
        }
    }

    #[tokio::test]
    async fn a_refused_checked_address_moves_on_to_the_next_one() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let (sender, receiver) = tokio::sync::oneshot::channel();
        tokio::spawn(async move {
            let mut seen = Vec::new();
            for reply in [
                &b"HTTP/1.1 502 Bad Gateway\r\n\r\n"[..],
                &b"HTTP/1.1 200 OK\r\n\r\n"[..],
            ] {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                let mut head = Vec::new();
                let mut byte = [0u8; 1];
                while !head.ends_with(b"\r\n\r\n") && stream.read(&mut byte).await.unwrap_or(0) == 1
                {
                    head.push(byte[0]);
                }
                seen.push(String::from_utf8_lossy(&head).to_string());
                let _ = stream.write_all(reply).await;
                if reply.starts_with(b"HTTP/1.1 200") {
                    let _ = stream.read(&mut byte).await;
                }
            }
            let _ = sender.send(seen);
        });
        let endpoint =
            crate::upstream_proxy::ProxyEndpoint::parse(&format!("http://{address}")).unwrap();
        let targets = vec![String::from("151.101.1.69"), String::from("2a04:4e42::1")];
        let opened = open_first_tunnel(&endpoint, &targets, 443, Duration::from_secs(5)).await;
        assert!(opened.is_ok());
        drop(opened);
        let seen = receiver.await.unwrap();
        assert!(
            seen[0].starts_with("CONNECT 151.101.1.69:443 HTTP/1.1\r\n"),
            "{seen:?}"
        );
        assert!(
            seen[1].starts_with("CONNECT [2a04:4e42::1]:443 HTTP/1.1\r\n"),
            "{seen:?}"
        );
    }

    #[test]
    fn a_tunnel_with_any_internal_answer_is_refused() {
        for answers in [
            vec!["10.0.0.5"],
            vec!["151.101.1.69", "192.168.1.9"],
            vec!["fd00::1"],
            vec!["169.254.169.254"],
        ] {
            let parsed: Vec<std::net::IpAddr> =
                answers.iter().map(|a| a.parse().unwrap()).collect();
            for resolves_names in [false, true] {
                assert!(
                    matches!(
                        tunnel_target("docs.rs", Ok(parsed.clone()), resolves_names),
                        Err(ConnectError::AllPrivate)
                    ),
                    "{answers:?}"
                );
            }
        }
    }

    #[test]
    fn an_unresolvable_tunnel_is_refused_unless_the_upstream_may_resolve_names() {
        assert_eq!(
            tunnel_target("docs.invalid", Err(()), false),
            Err(ConnectError::ResolveFailed)
        );
        assert_eq!(
            tunnel_target("docs.invalid", Ok(Vec::new()), false),
            Err(ConnectError::ResolveFailed)
        );
    }

    #[test]
    fn an_unresolvable_tunnel_lets_the_upstream_resolve_the_name_when_allowed() {
        assert_eq!(
            tunnel_target("docs.invalid", Err(()), true),
            Ok(vec![String::from("docs.invalid")])
        );
        assert_eq!(
            tunnel_target("docs.invalid", Ok(Vec::new()), true),
            Ok(vec![String::from("docs.invalid")])
        );
    }

    #[tokio::test]
    async fn localhost_is_all_private() {
        let err = resolve_and_connect("localhost", 1, Duration::from_millis(200))
            .await
            .expect_err("must be denied as private");
        assert!(matches!(err, ConnectError::AllPrivate));
    }

    #[tokio::test]
    async fn invalid_tld_is_resolve_failed() {
        let err = resolve_and_connect(
            "definitely-does-not-exist.invalid",
            1,
            Duration::from_millis(200),
        )
        .await
        .expect_err("must fail resolve");
        assert!(matches!(
            err,
            ConnectError::ResolveFailed | ConnectError::TcpFailed
        ));
    }

    #[tokio::test]
    async fn loopback_literal_is_all_private() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let err = resolve_and_connect("127.0.0.1", port, Duration::from_millis(200))
            .await
            .expect_err("127.0.0.1 literal must be filtered out");
        assert!(matches!(err, ConnectError::AllPrivate));
    }
}
