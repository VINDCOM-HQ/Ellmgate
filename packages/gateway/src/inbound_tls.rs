use std::ffi::OsString;
use std::io;
use std::net::SocketAddr;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context as TaskContext, Poll};
use std::time::Duration;

use anyhow::{Context, Result, ensure};
use axum::serve::{Listener, ListenerExt};
use futures::future::BoxFuture;
use futures::stream::{FuturesUnordered, StreamExt};
use rustls::pki_types::{CertificateDer, PrivateKeyDer, pem::PemObject};
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};
use tokio_rustls::{TlsAcceptor, server::TlsStream};

pub(crate) const CERT_FILE: &str = "GATEWAY_TLS_CERT_FILE";
const KEY_FILE: &str = "GATEWAY_TLS_KEY_FILE";
pub(crate) const HEALTH_SERVER_NAME: &str = "GATEWAY_TLS_HEALTH_SERVER_NAME";
pub(crate) const HEALTH_CA_FILE: &str = "GATEWAY_TLS_HEALTH_CA_FILE";
const MAX_HANDSHAKES: usize = 64;
const MAX_CONNECTIONS: usize = 1024;
const HANDSHAKE_DEADLINE: Duration = Duration::from_secs(10);

#[derive(Clone, Copy)]
pub(crate) struct DirectTls;

pub(crate) fn listener_files_from_env() -> Result<(Option<OsString>, Option<OsString>)> {
    let cert = std::env::var_os(CERT_FILE);
    let key = std::env::var_os(KEY_FILE);
    let health_uses_tls = [HEALTH_SERVER_NAME, HEALTH_CA_FILE]
        .into_iter()
        .any(|name| std::env::var_os(name).is_some_and(|value| !value.is_empty()));
    listener_files(
        cert,
        key,
        health_uses_tls,
        gateway_core::transport_policy::development(),
    )
}

fn listener_files(
    cert: Option<OsString>,
    key: Option<OsString>,
    health_uses_tls: bool,
    development: bool,
) -> Result<(Option<OsString>, Option<OsString>)> {
    ensure!(
        (cert.is_some() && key.is_some()) || (cert.is_none() && key.is_none() && !health_uses_tls),
        "set both {CERT_FILE} and {KEY_FILE} for inbound TLS"
    );
    ensure!(
        cert.is_some() || development,
        "Gateway listener requires TLS outside explicit development"
    );
    Ok((cert, key))
}

pub(crate) fn configured(
    cert: Option<OsString>,
    key: Option<OsString>,
) -> Result<Option<TlsAcceptor>> {
    let (cert, key) = match (cert, key) {
        (None, None) => return Ok(None),
        (Some(cert), Some(key)) => (cert, key),
        _ => anyhow::bail!("set both {CERT_FILE} and {KEY_FILE} for inbound TLS"),
    };
    let chain = CertificateDer::pem_file_iter(cert)
        .context("open Gateway TLS certificate chain")?
        .collect::<Result<Vec<_>, _>>()
        .context("read Gateway TLS certificate chain")?;
    ensure!(!chain.is_empty(), "empty Gateway TLS certificate chain");
    for certificate in &chain {
        let (rest, _) = x509_parser::parse_x509_certificate(certificate.as_ref())
            .map_err(|_| anyhow::anyhow!("invalid Gateway TLS certificate"))?;
        ensure!(
            rest.is_empty(),
            "invalid trailing Gateway TLS certificate data"
        );
    }
    let mut keys = PrivateKeyDer::pem_file_iter(key).context("open Gateway TLS private key")?;
    let key = keys
        .next()
        .context("empty Gateway TLS private key")?
        .context("read Gateway TLS private key")?;
    ensure!(
        keys.next().is_none(),
        "expected one Gateway TLS private key"
    );
    let mut tls = rustls::ServerConfig::builder_with_provider(Arc::new(
        rustls::crypto::ring::default_provider(),
    ))
    .with_protocol_versions(&[&rustls::version::TLS13, &rustls::version::TLS12])?
    .with_no_client_auth()
    .with_single_cert(chain, key)
    .context("configure Gateway TLS certificate and private key")?;
    tls.alpn_protocols = vec![b"h2".to_vec(), b"http/1.1".to_vec()];
    Ok(Some(TlsAcceptor::from(Arc::new(tls))))
}

struct TlsConnection {
    stream: TlsStream<TcpStream>,
    _permit: OwnedSemaphorePermit,
}

impl AsyncRead for TlsConnection {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut TaskContext<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        Pin::new(&mut self.stream).poll_read(cx, buf)
    }
}

impl AsyncWrite for TlsConnection {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut TaskContext<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.stream).poll_write(cx, buf)
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut TaskContext<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.stream).poll_flush(cx)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut TaskContext<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.stream).poll_shutdown(cx)
    }
}

type Accepted = (TlsConnection, SocketAddr);

async fn accept_with_capacity(
    tcp: &mut TcpListener,
    capacity: Arc<Semaphore>,
) -> (TcpStream, SocketAddr, OwnedSemaphorePermit) {
    let Ok(permit) = capacity.acquire_owned().await else {
        return std::future::pending().await;
    };
    let (socket, peer) = Listener::accept(tcp).await;
    (socket, peer, permit)
}

struct TlsListener {
    tcp: TcpListener,
    tls: TlsAcceptor,
    pending: FuturesUnordered<BoxFuture<'static, Option<Accepted>>>,
    capacity: Arc<Semaphore>,
}

impl TlsListener {
    fn new(tcp: TcpListener, tls: TlsAcceptor) -> Self {
        Self {
            tcp,
            tls,
            pending: FuturesUnordered::new(),
            capacity: Arc::new(Semaphore::new(MAX_CONNECTIONS)),
        }
    }
}

impl Listener for TlsListener {
    type Io = TlsConnection;
    type Addr = SocketAddr;

    async fn accept(&mut self) -> Accepted {
        loop {
            tokio::select! {
                Some(result) = self.pending.next(), if !self.pending.is_empty() => {
                    if let Some(accepted) = result { return accepted; }
                }
                (socket, peer, permit) = accept_with_capacity(&mut self.tcp, self.capacity.clone()), if self.pending.len() < MAX_HANDSHAKES => {
                    let _ = socket.set_nodelay(true);
                    let handshake = self.tls.accept(socket);
                    self.pending.push(Box::pin(async move {
                        let stream = tokio::time::timeout(HANDSHAKE_DEADLINE, handshake).await.ok()?.ok()?;
                        Some((TlsConnection { stream, _permit: permit }, peer))
                    }));
                }
            }
        }
    }

    fn local_addr(&self) -> std::io::Result<SocketAddr> {
        self.tcp.local_addr()
    }
}

pub(crate) async fn serve(
    tcp: TcpListener,
    tls: TlsAcceptor,
    app: axum::Router,
    shutdown: impl Future<Output = ()> + Send + 'static,
) -> io::Result<()> {
    let listener = TlsListener::new(tcp, tls).tap_io(|_| {});
    let service = app
        .layer(axum::Extension(DirectTls))
        .into_make_service_with_connect_info::<SocketAddr>();
    axum::serve(listener, service)
        .with_graceful_shutdown(shutdown)
        .await
}

#[cfg(test)]
mod tests;
