use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use axum::http::{HeaderValue, Request, Uri, header};
use base64::Engine;
use bytes::Bytes;
use http_body_util::{BodyExt, Full};
use hyper_util::rt::TokioIo;
use rustls::pki_types::{CertificateDer, ServerName};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::TcpStream;

use super::{OutboundNetwork, ProxyTarget};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const HEAD_LIMIT: usize = 16 * 1024;

#[derive(Debug, thiserror::Error)]
pub enum PinnedError {
    #[error("no outbound proxy is configured for a pinned request")]
    NoProxy,
    #[error("no checked address to connect to")]
    NoAddress,
    #[error("the request URL cannot be sent through the proxy")]
    Url,
    #[error("the request body cannot be replayed through the proxy")]
    Body,
    #[error("the proxy could not be reached")]
    ProxyUnreachable,
    #[error("the proxy refused the tunnel")]
    Refused,
    #[error("the destination TLS handshake failed")]
    Tls,
    #[error("the destination did not answer")]
    Transport,
    #[error("the request did not finish before its deadline")]
    Timeout,
}

trait Stream: AsyncRead + AsyncWrite + Unpin + Send {}

impl<T: AsyncRead + AsyncWrite + Unpin + Send> Stream for T {}

fn tls_config(network: &OutboundNetwork) -> Result<Arc<rustls::ClientConfig>, PinnedError> {
    let mut roots = rustls::RootCertStore {
        roots: webpki_roots::TLS_SERVER_ROOTS.to_vec(),
    };
    for der in network.inner.roots.ders() {
        let _ = roots.add(CertificateDer::from(der.clone()));
    }
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let builder = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|_| PinnedError::Tls)?;
    Ok(Arc::new(
        builder.with_root_certificates(roots).with_no_client_auth(),
    ))
}

fn server_name(host: &str) -> Result<ServerName<'static>, PinnedError> {
    ServerName::try_from(
        host.trim_start_matches('[')
            .trim_end_matches(']')
            .to_string(),
    )
    .map_err(|_| PinnedError::Url)
}

fn authority(address: SocketAddr) -> String {
    match address {
        SocketAddr::V4(v4) => format!("{}:{}", v4.ip(), v4.port()),
        SocketAddr::V6(v6) => format!("[{}]:{}", v6.ip(), v6.port()),
    }
}

fn proxy_authorization(proxy: &ProxyTarget) -> Option<String> {
    proxy.credentials().map(|(username, password)| {
        format!(
            "Basic {}",
            base64::engine::general_purpose::STANDARD.encode(format!("{username}:{password}"))
        )
    })
}

async fn proxy_stream(
    proxy: &ProxyTarget,
    tls: &Arc<rustls::ClientConfig>,
) -> Result<Box<dyn Stream>, PinnedError> {
    let host = proxy.url.host_str().ok_or(PinnedError::ProxyUnreachable)?;
    let port = proxy
        .url
        .port_or_known_default()
        .ok_or(PinnedError::ProxyUnreachable)?;
    let bare = host.trim_start_matches('[').trim_end_matches(']');
    let tcp = tokio::time::timeout(CONNECT_TIMEOUT, TcpStream::connect((bare, port)))
        .await
        .map_err(|_| PinnedError::ProxyUnreachable)?
        .map_err(|_| PinnedError::ProxyUnreachable)?;
    if proxy.url.scheme() != "https" {
        return Ok(Box::new(tcp));
    }
    let secured = tokio::time::timeout(
        CONNECT_TIMEOUT,
        tokio_rustls::TlsConnector::from(Arc::clone(tls)).connect(server_name(host)?, tcp),
    )
    .await
    .map_err(|_| PinnedError::ProxyUnreachable)?
    .map_err(|_| PinnedError::ProxyUnreachable)?;
    Ok(Box::new(secured))
}

async fn read_head(stream: &mut Box<dyn Stream>) -> Result<String, PinnedError> {
    let mut head: Vec<u8> = Vec::with_capacity(256);
    let mut byte = [0_u8; 1];
    while !head.ends_with(b"\r\n\r\n") {
        if head.len() >= HEAD_LIMIT {
            return Err(PinnedError::Refused);
        }
        let read = stream
            .read(&mut byte)
            .await
            .map_err(|_| PinnedError::Refused)?;
        if read == 0 {
            return Err(PinnedError::Refused);
        }
        head.push(byte[0]);
    }
    Ok(String::from_utf8_lossy(&head).into_owned())
}

async fn tunnel(
    proxy: &ProxyTarget,
    tls: &Arc<rustls::ClientConfig>,
    target: &str,
) -> Result<Box<dyn Stream>, PinnedError> {
    let mut stream = proxy_stream(proxy, tls).await?;
    let credentials = proxy_authorization(proxy)
        .map(|value| format!("Proxy-Authorization: {value}\r\n"))
        .unwrap_or_default();
    let request = format!("CONNECT {target} HTTP/1.1\r\nHost: {target}\r\n{credentials}\r\n");
    stream
        .write_all(request.as_bytes())
        .await
        .map_err(|_| PinnedError::ProxyUnreachable)?;
    let head = tokio::time::timeout(CONNECT_TIMEOUT, read_head(&mut stream))
        .await
        .map_err(|_| PinnedError::Refused)??;
    let mut status = head.lines().next().unwrap_or_default().split_whitespace();
    let version_ok = status
        .next()
        .is_some_and(|version| version.starts_with("HTTP/1."));
    if version_ok && status.next() == Some("200") {
        Ok(stream)
    } else {
        Err(PinnedError::Refused)
    }
}

fn host_header(url: &reqwest::Url) -> Result<HeaderValue, PinnedError> {
    let host = url.host_str().ok_or(PinnedError::Url)?;
    let value = match url.port() {
        Some(port) => format!("{host}:{port}"),
        None => host.to_string(),
    };
    HeaderValue::from_str(&value).map_err(|_| PinnedError::Url)
}

fn origin_form(url: &reqwest::Url) -> String {
    match url.query() {
        Some(query) => format!("{}?{query}", url.path()),
        None => url.path().to_string(),
    }
}

fn wire_request(
    request: &reqwest::Request,
    target: String,
) -> Result<Request<Full<Bytes>>, PinnedError> {
    let body = match request.body() {
        None => Bytes::new(),
        Some(body) => Bytes::copy_from_slice(body.as_bytes().ok_or(PinnedError::Body)?),
    };
    let uri: Uri = target.parse().map_err(|_| PinnedError::Url)?;
    let mut wire = Request::builder()
        .method(request.method().clone())
        .uri(uri)
        .body(Full::new(body))
        .map_err(|_| PinnedError::Url)?;
    for (name, value) in request.headers() {
        if name != header::HOST {
            wire.headers_mut().append(name.clone(), value.clone());
        }
    }
    wire.headers_mut()
        .insert(header::HOST, host_header(request.url())?);
    Ok(wire)
}

type BoxError = Box<dyn std::error::Error + Send + Sync>;

fn deadline_body(body: hyper::body::Incoming, at: tokio::time::Instant) -> reqwest::Body {
    use futures::StreamExt;
    let stream = futures::stream::unfold(
        (
            Some(body.into_data_stream()),
            Box::pin(tokio::time::sleep_until(at)),
        ),
        |(stream, mut sleep)| async move {
            let mut stream = stream?;
            tokio::select! {
                item = stream.next() => item.map(|item| {
                    (item.map_err(|error| Box::new(error) as BoxError), (Some(stream), sleep))
                }),
                () = &mut sleep => Some((Err(Box::new(PinnedError::Timeout) as BoxError), (None, sleep))),
            }
        },
    );
    reqwest::Body::wrap_stream(stream)
}

async fn exchange(
    stream: Box<dyn Stream>,
    wire: Request<Full<Bytes>>,
    at: tokio::time::Instant,
) -> Result<reqwest::Response, PinnedError> {
    let (mut sender, connection) = hyper::client::conn::http1::handshake(TokioIo::new(stream))
        .await
        .map_err(|_| PinnedError::Transport)?;
    tokio::spawn(connection);
    let response = sender
        .send_request(wire)
        .await
        .map_err(|_| PinnedError::Transport)?;
    let (parts, body) = response.into_parts();
    let body = deadline_body(body, at);
    Ok(reqwest::Response::from(axum::http::Response::from_parts(
        parts, body,
    )))
}

async fn send_once(
    proxy: &ProxyTarget,
    tls: &Arc<rustls::ClientConfig>,
    request: &reqwest::Request,
    target: &str,
    at: tokio::time::Instant,
) -> Result<reqwest::Response, PinnedError> {
    let url = request.url();
    validate_schemes(
        &proxy.url,
        url,
        gateway_core::transport_policy::development(),
    )?;
    match url.scheme() {
        "https" => {
            let stream = tunnel(proxy, tls, target).await?;
            let host = url.host_str().ok_or(PinnedError::Url)?;
            let secured = tokio::time::timeout(
                CONNECT_TIMEOUT,
                tokio_rustls::TlsConnector::from(Arc::clone(tls))
                    .connect(server_name(host)?, stream),
            )
            .await
            .map_err(|_| PinnedError::Tls)?
            .map_err(|_| PinnedError::Tls)?;
            exchange(
                Box::new(secured),
                wire_request(request, origin_form(url))?,
                at,
            )
            .await
        }
        "http" => {
            let absolute = format!("http://{target}{}", origin_form(url));
            let mut wire = wire_request(request, absolute)?;
            if let Some(value) =
                proxy_authorization(proxy).and_then(|value| HeaderValue::from_str(&value).ok())
            {
                wire.headers_mut()
                    .insert(header::PROXY_AUTHORIZATION, value);
            }
            exchange(proxy_stream(proxy, tls).await?, wire, at).await
        }
        _ => Err(PinnedError::Url),
    }
}

pub async fn send_pinned(
    network: &OutboundNetwork,
    request: reqwest::Request,
    addresses: &[SocketAddr],
    deadline: Duration,
) -> Result<reqwest::Response, PinnedError> {
    let proxy = network.inner.proxy.as_ref().ok_or(PinnedError::NoProxy)?;
    if addresses.is_empty() {
        return Err(PinnedError::NoAddress);
    }
    let tls = tls_config(network)?;
    let at = tokio::time::Instant::now() + deadline;
    let attempts = async {
        let mut last = PinnedError::NoAddress;
        for address in addresses {
            match send_once(proxy, &tls, &request, &authority(*address), at).await {
                Ok(response) => return Ok(response),
                Err(PinnedError::Refused | PinnedError::ProxyUnreachable)
                    if addresses.len() > 1 =>
                {
                    last = PinnedError::Refused;
                }
                Err(error) => return Err(error),
            }
        }
        Err(last)
    };
    tokio::time::timeout_at(at, attempts)
        .await
        .map_err(|_| PinnedError::Timeout)?
}

pub async fn send_by_name(
    network: &OutboundNetwork,
    request: reqwest::Request,
    deadline: Duration,
) -> Result<reqwest::Response, PinnedError> {
    let proxy = network.inner.proxy.as_ref().ok_or(PinnedError::NoProxy)?;
    let url = request.url();
    let host = url.host_str().ok_or(PinnedError::Url)?;
    let port = url.port_or_known_default().ok_or(PinnedError::Url)?;
    let target = format!("{host}:{port}");
    let tls = tls_config(network)?;
    let at = tokio::time::Instant::now() + deadline;
    tokio::time::timeout_at(at, send_once(proxy, &tls, &request, &target, at))
        .await
        .map_err(|_| PinnedError::Timeout)?
}

fn validate_schemes(
    proxy: &reqwest::Url,
    target: &reqwest::Url,
    development: bool,
) -> Result<(), PinnedError> {
    if !development && (proxy.scheme() != "https" || target.scheme() != "https") {
        return Err(PinnedError::Url);
    }
    Ok(())
}

#[cfg(test)]
mod transport_policy_tests {
    use super::*;

    #[test]
    fn production_pinned_hops_require_both_connections_to_use_tls() {
        let secure = reqwest::Url::parse("https://fixture.example").unwrap();
        let plain = reqwest::Url::parse("http://127.0.0.1:9").unwrap();
        assert!(validate_schemes(&secure, &secure, false).is_ok());
        assert!(validate_schemes(&plain, &secure, false).is_err());
        assert!(validate_schemes(&secure, &plain, false).is_err());
        assert!(validate_schemes(&plain, &plain, false).is_err());
        assert!(validate_schemes(&plain, &plain, true).is_ok());
    }
}
