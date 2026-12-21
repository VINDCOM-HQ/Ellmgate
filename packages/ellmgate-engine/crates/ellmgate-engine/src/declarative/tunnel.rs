use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use base64::Engine;
use bytes::Bytes;
use http_body_util::{BodyExt, Full};
use hyper_util::rt::TokioIo;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::TcpStream;

use crate::network_proxy::ManagedProxy;

const MAX_PROXY_HEAD: usize = 8 * 1024;

trait Io: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Io for T {}

pub(super) struct Hop<'a> {
    pub method: &'a str,
    pub url: &'a reqwest::Url,
    pub headers: &'a [(String, String)],
    pub body: Option<&'a [u8]>,
    pub addresses: &'a [SocketAddr],
    pub timeout: Duration,
    pub max_body: usize,
}

pub(super) struct Reply {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

fn decode(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        let decoded = (bytes[index] == b'%')
            .then(|| raw.get(index + 1..index + 3))
            .flatten()
            .and_then(|hex| u8::from_str_radix(hex, 16).ok());
        match decoded {
            Some(byte) => {
                out.push(byte);
                index += 3;
            }
            None => {
                out.push(bytes[index]);
                index += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn authority(address: SocketAddr) -> String {
    match address {
        SocketAddr::V4(v4) => format!("{}:{}", v4.ip(), v4.port()),
        SocketAddr::V6(v6) => format!("[{}]:{}", v6.ip(), v6.port()),
    }
}

fn connect_request(via: &reqwest::Url, target: &str) -> String {
    let credentials = (!via.username().is_empty()).then(|| {
        let pair = format!(
            "{}:{}",
            decode(via.username()),
            decode(via.password().unwrap_or_default())
        );
        format!(
            "Proxy-Authorization: Basic {}\r\n",
            base64::engine::general_purpose::STANDARD.encode(pair)
        )
    });
    format!(
        "CONNECT {target} HTTP/1.1\r\nHost: {target}\r\n{}\r\n",
        credentials.unwrap_or_default()
    )
}

async fn read_head(stream: &mut Box<dyn Io>) -> Result<Vec<u8>, String> {
    let mut head = Vec::with_capacity(256);
    let mut byte = [0u8; 1];
    while !head.ends_with(b"\r\n\r\n") {
        if head.len() >= MAX_PROXY_HEAD {
            return Err(String::from("the proxy sent an oversized reply"));
        }
        match stream.read(&mut byte).await {
            Ok(1) => head.push(byte[0]),
            _ => return Err(String::from("the proxy closed the connection")),
        }
    }
    Ok(head)
}

fn tunnel_opened(head: &[u8]) -> bool {
    let line = head.split(|b| *b == b'\r').next().unwrap_or_default();
    let mut parts = line.split(|b| *b == b' ');
    parts
        .next()
        .is_some_and(|version| version.starts_with(b"HTTP/1."))
        && parts.next().is_some_and(|code| {
            code.len() == 3 && code[0] == b'2' && code.iter().all(u8::is_ascii_digit)
        })
}

fn server_name(host: &str) -> Result<rustls::pki_types::ServerName<'static>, String> {
    rustls::pki_types::ServerName::try_from(host.trim_matches(['[', ']']).to_string())
        .map_err(|_| String::from("the host name is not valid for TLS"))
}

async fn tls(
    stream: Box<dyn Io>,
    host: &str,
    trust: &Arc<rustls::ClientConfig>,
) -> Result<Box<dyn Io>, String> {
    let name = server_name(host)?;
    let connector = tokio_rustls::TlsConnector::from(trust.clone());
    let stream = connector
        .connect(name, stream)
        .await
        .map_err(|error| format!("TLS with {host} failed: {error}"))?;
    Ok(Box::new(stream))
}

async fn open(
    proxy: &ManagedProxy,
    address: SocketAddr,
    trust: &Arc<rustls::ClientConfig>,
) -> Result<Box<dyn Io>, String> {
    let via = proxy.via();
    let host = via
        .host_str()
        .ok_or_else(|| String::from("the proxy has no host"))?
        .trim_matches(['[', ']'])
        .to_string();
    let port = via
        .port_or_known_default()
        .ok_or_else(|| String::from("the proxy has no port"))?;
    let tcp = TcpStream::connect((host.as_str(), port))
        .await
        .map_err(|_| String::from("the proxy could not be reached"))?;
    let mut stream: Box<dyn Io> = Box::new(tcp);
    if via.scheme() == "https" {
        stream = tls(stream, &host, trust).await?;
    }
    stream
        .write_all(connect_request(via, &authority(address)).as_bytes())
        .await
        .map_err(|_| String::from("the proxy closed the connection"))?;
    let head = read_head(&mut stream).await?;
    if !tunnel_opened(&head) {
        return Err(String::from("the proxy refused the tunnel"));
    }
    Ok(stream)
}

async fn open_any(
    proxy: &ManagedProxy,
    addresses: &[SocketAddr],
    trust: &Arc<rustls::ClientConfig>,
) -> Result<Box<dyn Io>, String> {
    let mut last = String::from("host resolution failed");
    for address in addresses {
        match open(proxy, *address, trust).await {
            Ok(stream) => return Ok(stream),
            Err(error) => last = error,
        }
    }
    Err(last)
}

fn host_header(url: &reqwest::Url) -> Result<String, String> {
    let host = url
        .host_str()
        .ok_or_else(|| String::from("url has no host"))?;
    Ok(match url.port() {
        Some(port) => format!("{host}:{port}"),
        None => host.to_string(),
    })
}

async fn exchange(stream: Box<dyn Io>, hop: &Hop<'_>) -> Result<Reply, String> {
    let (mut sender, connection) = hyper::client::conn::http1::handshake(TokioIo::new(stream))
        .await
        .map_err(|error| format!("HTTP handshake failed: {error}"))?;
    tokio::spawn(connection);
    let path = match hop.url.query() {
        Some(query) => format!("{}?{query}", hop.url.path()),
        None => hop.url.path().to_string(),
    };
    let mut request = http::Request::builder()
        .method(hop.method)
        .uri(path)
        .header(http::header::HOST, host_header(hop.url)?);
    for (name, value) in hop.headers {
        request = request.header(name.as_str(), value.as_str());
    }
    let body = Full::new(Bytes::from(
        hop.body.map(<[u8]>::to_vec).unwrap_or_default(),
    ));
    let request = request
        .body(body)
        .map_err(|error| format!("request is invalid: {error}"))?;
    let response = sender
        .send_request(request)
        .await
        .map_err(|error| error.to_string())?;
    let status = response.status().as_u16();
    let headers = response
        .headers()
        .iter()
        .filter_map(|(name, value)| {
            value
                .to_str()
                .ok()
                .map(|value| (name.as_str().to_string(), value.to_string()))
        })
        .collect();
    let mut body = response.into_body();
    let mut collected = Vec::new();
    while let Some(frame) = body.frame().await {
        let frame = frame.map_err(|error| error.to_string())?;
        if let Some(chunk) = frame.data_ref() {
            if collected.len().saturating_add(chunk.len()) > hop.max_body {
                return Err(String::from(
                    "response exceeds the declarative plugin size limit",
                ));
            }
            collected.extend_from_slice(chunk);
        }
    }
    Ok(Reply {
        status,
        headers,
        body: collected,
    })
}

pub(super) async fn send(
    proxy: &ManagedProxy,
    hop: Hop<'_>,
    trust: Arc<rustls::ClientConfig>,
) -> Result<Reply, String> {
    if !ellmgate_engine_api::launch::development_transport() && hop.url.scheme() != "https" {
        return Err(String::from(
            "declarative requests require HTTPS outside explicit development",
        ));
    }
    let run = async {
        let mut stream = open_any(proxy, hop.addresses, &trust).await?;
        if hop.url.scheme() == "https" {
            let host = hop
                .url
                .host_str()
                .ok_or_else(|| String::from("url has no host"))?
                .to_string();
            stream = tls(stream, &host, &trust).await?;
        }
        exchange(stream, &hop).await
    };
    tokio::time::timeout(hop.timeout, run)
        .await
        .map_err(|_| String::from("request timed out"))?
}

#[cfg(test)]
#[path = "tunnel_tests.rs"]
mod tests;
